/*
 * Cidade do Grau - servidor multiplayer
 * Node.js + Socket.IO + SQLite (better-sqlite3)
 *
 * O que ele faz:
 *  - serve o jogo (public/index.html) e o Socket.IO na mesma porta;
 *  - mantém todos os jogadores online no mesmo mapa e repassa as posições a ~15 vezes por segundo;
 *  - guarda o ranking global em um banco SQLite, com UMA linha por jogador;
 *  - não cria bots: só aparecem jogadores reais conectados.
 *
 * Variáveis de ambiente (todas opcionais):
 *  PORT         porta HTTP (padrão 3000)
 *  DB_PATH      arquivo do banco (padrão ./data/ranking.db)
 *  MAX_PLAYERS  limite de jogadores ao mesmo tempo (padrão 40)
 *  CORS_ORIGIN  origem permitida para o jogo aberto em outro site (padrão *)
 */
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const { Server } = require('socket.io');
const Database = require('better-sqlite3');

const PORT = parseInt(process.env.PORT, 10) || 3000;
const DB_PATH = process.env.DB_PATH || path.join(__dirname, 'data', 'ranking.db');
const MAX_PLAYERS = parseInt(process.env.MAX_PLAYERS, 10) || 40;
const CORS_ORIGIN = process.env.CORS_ORIGIN || '*';
const TICK_HZ = 15;
const LIMIT = 420; // o mapa vai de -386 a 386
const BIKES = ['cg160', 'biz125', 'fazer250', 'twister', 'xre300', 'mt03', 'ninja400', 's1000rr', 'panigale'];
const COLORS = 8;

/* ------------------------------------------------------------------ banco */
fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');
db.pragma('synchronous = NORMAL');
db.exec(`
  CREATE TABLE IF NOT EXISTS players (
    id         TEXT PRIMARY KEY,
    name       TEXT NOT NULL UNIQUE COLLATE NOCASE,
    best_wd    REAL NOT NULL DEFAULT 0,
    best_mult  INTEGER NOT NULL DEFAULT 1,
    done       INTEGER NOT NULL DEFAULT 0,
    coins      INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_wd ON players(best_wd DESC);
`);
const q = {
  byId: db.prepare('SELECT * FROM players WHERE id = ?'),
  byName: db.prepare('SELECT id FROM players WHERE name = ?'),
  insert: db.prepare('INSERT INTO players (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)'),
  rename: db.prepare('UPDATE players SET name = ?, updated_at = ? WHERE id = ?'),
  stats: db.prepare('UPDATE players SET best_wd = ?, best_mult = ?, done = ?, coins = ?, updated_at = ? WHERE id = ?'),
  touch: db.prepare('UPDATE players SET updated_at = ? WHERE id = ?'),
};
const SORTS = {
  wd: 'best_wd DESC, name ASC',
  mult: 'best_mult DESC, best_wd DESC, name ASC',
  done: 'done DESC, best_wd DESC, name ASC',
  coins: 'coins DESC, best_wd DESC, name ASC',
};
const SORT_COL = { wd: 'best_wd', mult: 'best_mult', done: 'done', coins: 'coins' };

function topRanking(sort, limit) {
  const s = SORTS[sort] ? sort : 'wd';
  return db.prepare('SELECT id, name, best_wd, best_mult, done, coins FROM players ORDER BY ' + SORTS[s] + ' LIMIT ?').all(limit);
}
function positionOf(sort, row) {
  const s = SORTS[sort] ? sort : 'wd';
  const col = SORT_COL[s];
  // posição = quantos jogadores têm valor maior + 1 (empates dividem a mesma posição)
  return db.prepare('SELECT COUNT(*) AS n FROM players WHERE ' + col + ' > ?').get(row[col]).n + 1;
}
const publicRow = (r) => ({ n: r.name, wd: Math.floor(r.best_wd), mult: r.best_mult, done: r.done, coins: r.coins });

/* ------------------------------------------------------------- utilitários */
const NAME_RE = /^[\p{L}\p{N}][\p{L}\p{N} _.\-]{1,13}$/u;
function cleanName(v) {
  if (typeof v !== 'string') return null;
  const s = v.normalize('NFC').replace(/\s+/g, ' ').trim();
  return NAME_RE.test(s) ? s : null;
}
const num = (v, lo, hi, def) => {
  v = +v;
  if (!Number.isFinite(v)) return def;
  return v < lo ? lo : v > hi ? hi : v;
};
const r2 = (v) => Math.round(v * 100) / 100;

/* ------------------------------------------------------------ http + socket */
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.ico': 'image/x-icon' };
// Modo normal: o jogo fica em public/index.html. Modo "plano" (útil para enviar os arquivos pelo celular):
// se não existir a pasta public, o servidor entrega só o index.html que estiver ao lado do server.js.
const FLAT = !fs.existsSync(path.join(__dirname, 'public', 'index.html'));
const PUBLIC = FLAT ? __dirname : path.join(__dirname, 'public');

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  res.setHeader('Access-Control-Allow-Origin', CORS_ORIGIN);
  if (url.pathname === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ ok: true, online: online.size }));
  }
  if (url.pathname === '/api/online') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ online: online.size, players: [...online.values()].map((p) => p.name) }));
  }
  if (url.pathname === '/api/ranking') {
    const sort = url.searchParams.get('sort') || 'wd';
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify(topRanking(sort, 50).map(publicRow)));
  }
  let file = url.pathname === '/' ? '/index.html' : url.pathname;
  file = path.normalize(file).replace(/^(\.\.[/\\])+/, '');
  if (FLAT && file !== path.sep + 'index.html' && file !== path.sep + 'multiplayer-ui.js') { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('Não encontrado'); }
  const full = path.join(PUBLIC, file);
  if (!full.startsWith(PUBLIC)) { res.writeHead(403); return res.end(); }
  fs.readFile(full, (err, data) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('Não encontrado'); }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(full)] || 'application/octet-stream',
      'Cache-Control': (file.endsWith('.html') || file.endsWith('multiplayer-ui.js')) ? 'no-cache' : 'public, max-age=3600',
    });
    res.end(data);
  });
});

const io = new Server(server, {
  cors: { origin: CORS_ORIGIN },
  transports: ['websocket', 'polling'],
  pingInterval: 10000,
  pingTimeout: 12000,
  maxHttpBufferSize: 2e4,
  perMessageDeflate: false,
});

/* ---------------------------------------------------------------- jogadores */
const online = new Map(); // socket.id -> jogador
const byToken = new Map(); // token -> socket.id
let nextId = 1;
let colorCursor = 0;
let rosterTimer = null;

function sendRoster() {
  rosterTimer = null;
  const list = [...online.values()].map((p) => ({ i: p.id, n: p.name, b: p.bike, h: p.helmet ? 1 : 0, c: p.color, f: p.faction || '' }));
  io.emit('roster', list);
}
function queueRoster() {
  if (!rosterTimer) rosterTimer = setTimeout(sendRoster, 60);
}

/* limitador simples: no máximo `rate` eventos por segundo (com rajada de `rate`) */
function limiter(rate) {
  let tokens = rate, last = Date.now();
  return () => {
    const now = Date.now();
    tokens = Math.min(rate, tokens + ((now - last) / 1000) * rate);
    last = now;
    if (tokens < 1) return false;
    tokens -= 1;
    return true;
  };
}

io.on('connection', (socket) => {
  let me = null;
  const okSt = limiter(40);
  const okMisc = limiter(6);

  socket.on('hello', (msg, ack) => {
    if (typeof ack !== 'function') return;
    if (!okMisc()) return ack({ ok: false, error: 'devagar' });
    msg = msg || {};
    const token = typeof msg.token === 'string' && /^[A-Za-z0-9-]{16,64}$/.test(msg.token) ? msg.token : null;
    const name = cleanName(msg.name);
    if (!token) return ack({ ok: false, error: 'token_invalido' });
    if (!name) return ack({ ok: false, error: 'nome_invalido' });

    // quem já entrou só pode trocar de apelido
    if (me) {
      if (token !== me.token) return ack({ ok: false, error: 'token_invalido' });
      if (name !== me.name) {
        try {
          const other = q.byName.get(name);
          if (other && other.id !== me.token) return ack({ ok: false, error: 'nome_em_uso' });
          q.rename.run(name, Date.now(), me.token);
        } catch (e) {
          return ack({ ok: false, error: String(e.code).startsWith('SQLITE_CONSTRAINT') ? 'nome_em_uso' : 'erro_interno' });
        }
        me.name = name;
        queueRoster();
      }
      return ack({ ok: true, id: me.id, name: me.name, color: me.color, online: online.size });
    }

    // mesma conta já conectada (por exemplo, a conexão antiga ainda não caiu): a nova assume
    const oldSid = byToken.get(token);
    if (oldSid && oldSid !== socket.id) {
      const old = io.sockets.sockets.get(oldSid);
      online.delete(oldSid);
      byToken.delete(token);
      if (old) { old.emit('kicked', 'outra_conexao'); old.disconnect(true); }
    }
    if (online.size >= MAX_PLAYERS) return ack({ ok: false, error: 'servidor_cheio' });

    const now = Date.now();
    let row = q.byId.get(token);
    try {
      if (!row) { q.insert.run(token, name, now, now); }
      else if (row.name !== name) {
        const other = q.byName.get(name);
        if (other && other.id !== token) return ack({ ok: false, error: 'nome_em_uso' });
        q.rename.run(name, now, token);
      } else { q.touch.run(now, token); }
    } catch (e) {
      if (String(e.code).startsWith('SQLITE_CONSTRAINT')) return ack({ ok: false, error: 'nome_em_uso' });
      console.error('hello:', e);
      return ack({ ok: false, error: 'erro_interno' });
    }
    row = q.byId.get(token);

    me = {
      id: nextId++, token, name: row.name, socket,
      bike: BIKES.includes(msg.bike) ? msg.bike : 'cg160',
      helmet: msg.helmet !== false,
      faction: ['TDB','EFP','TDN'].includes(msg.faction) ? msg.faction : '',
      color: colorCursor++ % COLORS,
      st: null, dirty: false,
      lastStats: now, hp: 100, lastPvpShot: 0,
    };
    online.set(socket.id, me);
    byToken.set(token, socket.id);
    ack({ ok: true, id: me.id, name: me.name, color: me.color, online: online.size, best: publicRow(row) });
    queueRoster();
    // quem entrou agora recebe a última posição conhecida de todo mundo, mesmo de quem está parado
    const all = [];
    for (const p of online.values()) if (p !== me && p.st) all.push([p.id].concat(p.st));
    if (all.length) socket.emit('snap', all);
    console.log('+ ' + me.name + ' (' + online.size + ' online)');
  });

  socket.on('faction:set', (faction) => {
    if (!me || !okMisc()) return;
    me.faction = ['TDB','EFP','TDN'].includes(faction) ? faction : '';
    queueRoster();
  });

  // Dano de NPC contra jogador: o servidor impede fogo amigo da mesma facção.
  socket.on('npc:shoot', (m) => {
    if (!me || !m || !okSt()) return;
    const target = [...online.values()].find((p) => p.id === Number(m.target));
    const team = ['TDB','EFP','TDN','POLÍCIA'].includes(m.team) ? m.team : '';
    if (!target || !team || target.faction === team || !target.st || target.hp <= 0) return;
    const now = Date.now();
    if (!me.lastNpcShots) me.lastNpcShots = new Map();
    const key = team + ':' + target.id;
    if (now - (me.lastNpcShots.get(key) || 0) < 650) return;
    me.lastNpcShots.set(key, now);
    target.hp = Math.max(0, target.hp - num(m.damage, 1, 25, 10));
    io.emit('pvp:state', { id: target.id, hp: target.hp, damage: num(m.damage, 1, 25, 10), from: 0, dead: target.hp <= 0 });
    if (target.hp <= 0) setTimeout(() => {
      if (online.get(target.socket.id) !== target) return;
      target.hp = 100; target.socket.emit('pvp:respawn', { hp: 100 });
      io.emit('pvp:state', { id: target.id, hp: 100, damage: 0, from: 0, dead: false });
    }, 5000);
  });

  // Combate entre jogadores reais, validado e sincronizado pelo servidor.
  socket.on('pvp:shoot', (m) => {
    if (!me || !m || !okSt()) return;
    const target = [...online.values()].find((p) => p.id === Number(m.target));
    if (!target || target === me || !me.st || !target.st) return;
    const now = Date.now();
    if (now - me.lastPvpShot < 120) return;
    const distance = Math.hypot(me.st[0] - target.st[0], me.st[1] - target.st[1]);
    const range = num(m.range, 5, 100, 40), damage = num(m.damage, 1, 100, 20);
    if (distance > range + 7 || target.hp <= 0) return;
    me.lastPvpShot = now; target.hp = Math.max(0, target.hp - damage);
    io.emit('pvp:state', { id: target.id, hp: target.hp, damage, from: me.id, dead: target.hp <= 0 });
    if (target.hp <= 0) setTimeout(() => {
      if (online.get(target.socket.id) !== target) return;
      target.hp = 100; target.socket.emit('pvp:respawn', { hp: 100 });
      io.emit('pvp:state', { id: target.id, hp: 100, damage: 0, from: 0, dead: false });
    }, 5000);
  });

  // Chat publico: mensagens curtas enviadas somente para jogadores conectados.
  socket.on('chat:send', (value) => {
    if (!me || typeof value !== 'string' || !okMisc()) return;
    const text = value.replace(/[<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, 240);
    if (!text) return;
    io.emit('chat:message', { name: me.name, text, at: Date.now() });
  });

  // Desafios de corrida entre jogadores reais. O jogo recebe o convite e a resposta.
  socket.on('race:challenge', (targetId) => {
    if (!me || !okMisc()) return;
    const target = [...online.values()].find((p) => p.id === Number(targetId));
    if (!target || target === me) return;
    target.socket.emit('race:invite', { id: me.id, name: me.name });
  });
  socket.on('race:reply', (m) => {
    if (!me || !m || !okMisc()) return;
    const target = [...online.values()].find((p) => p.id === Number(m.to));
    if (!target || target === me) return;
    target.socket.emit('race:reply', { id: me.id, name: me.name, accept: m.accept === true });
    socket.emit('race:reply', { id: target.id, name: target.name, accept: m.accept === true });
  });

  /* estado do jogador: [px,pz,ph,py, bx,bz,bh, speed, flags, theta, roll] */
  socket.on('st', (a) => {
    if (!me || !Array.isArray(a) || a.length < 11 || !okSt()) return;
    me.st = [
      r2(num(a[0], -LIMIT, LIMIT, 0)), r2(num(a[1], -LIMIT, LIMIT, 0)), r2(num(a[2], -50, 50, 0)), r2(num(a[3], -1, 30, 0)),
      r2(num(a[4], -LIMIT, LIMIT, 0)), r2(num(a[5], -LIMIT, LIMIT, 0)), r2(num(a[6], -50, 50, 0)),
      r2(num(a[7], 0, 90, 0)), num(a[8], 0, 255, 0) | 0, r2(num(a[9], -5, 100, 0)), r2(num(a[10], -1, 1, 0)),
    ];
    me.dirty = true;
  });

  socket.on('prof', (m) => {
    if (!me || !m || !okMisc()) return;
    let changed = false;
    if (BIKES.includes(m.bike) && m.bike !== me.bike) { me.bike = m.bike; changed = true; }
    if (typeof m.helmet === 'boolean' && m.helmet !== me.helmet) { me.helmet = m.helmet; changed = true; }
    if (changed) queueRoster();
  });

  /* recordes do jogador. O servidor só aceita valores que sobem e que sejam plausíveis. */
  socket.on('stats', (m) => {
    if (!me || !m || !okMisc()) return;
    const row = q.byId.get(me.token);
    if (!row) return;
    const now = Date.now();
    const dt = Math.min(900, Math.max(1, (now - me.lastStats) / 1000));
    const fresh = row.best_wd === 0 && row.done === 0 && row.coins === 0; // primeira importação do save local
    const wd = Math.min(num(m.wd, 0, 1e6, 0), row.best_wd + (fresh ? 30000 : 80 * dt + 400));
    const mult = Math.min(num(m.mult, 1, 5, 1), 5);
    const done = Math.min(Math.floor(num(m.done, 0, 1e5, 0)), row.done + (fresh ? 500 : 3 + dt / 8));
    const coins = Math.min(Math.floor(num(m.coins, 0, 1e7, 0)), row.coins + (fresh ? 100000 : 40 + dt * 4));
    const nw = Math.max(row.best_wd, wd), nm = Math.max(row.best_mult, mult), nd = Math.max(row.done, done), nc = Math.max(row.coins, coins);
    if (nw !== row.best_wd || nm !== row.best_mult || nd !== row.done || nc !== row.coins) {
      q.stats.run(nw, nm, nd, nc, now, me.token);
    }
    me.lastStats = now;
  });

  socket.on('rank', (m, ack) => {
    if (typeof ack !== 'function' || !okMisc()) return;
    const sort = m && SORTS[m.sort] ? m.sort : 'wd';
    const top = topRanking(sort, 50);
    const mine = me ? q.byId.get(me.token) : null;
    ack({
      sort,
      top: top.map((r) => Object.assign(publicRow(r), { me: !!(me && r.id === me.token) })),
      me: mine ? Object.assign(publicRow(mine), { pos: positionOf(sort, mine) }) : null,
      total: db.prepare('SELECT COUNT(*) AS n FROM players').get().n,
    });
  });

  socket.on('ping2', (ack) => { if (typeof ack === 'function') ack(); });

  socket.on('disconnect', () => {
    if (!me) return;
    if (online.get(socket.id) === me) {
      online.delete(socket.id);
      if (byToken.get(me.token) === socket.id) byToken.delete(me.token);
      try { q.touch.run(Date.now(), me.token); } catch (e) { /* ignora */ }
      console.log('- ' + me.name + ' (' + online.size + ' online)');
      queueRoster();
    }
  });
});

/* envia só os jogadores que mudaram desde o último tick; mensagens "voláteis" são descartadas se a rede atrasar */
setInterval(() => {
  const out = [];
  for (const p of online.values()) {
    if (p.dirty && p.st) { out.push([p.id].concat(p.st)); p.dirty = false; }
  }
  if (out.length) io.volatile.emit('snap', out);
}, 1000 / TICK_HZ);

server.listen(PORT, () => {
  console.log('Cidade do Grau no ar: http://localhost:' + PORT + '  (banco: ' + DB_PATH + ')');
});

function shutdown() {
  console.log('Encerrando...');
  io.close(() => { try { db.close(); } catch (e) { /* ok */ } process.exit(0); });
  setTimeout(() => process.exit(0), 3000).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
