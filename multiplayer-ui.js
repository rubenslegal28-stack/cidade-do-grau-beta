(function () {
  'use strict';
  function boot() {
    var NET = window.CDG_NET;
    if (!NET || !NET.sock || !document.body) return false;
    if (window.CDG_MP_UI_STARTED) return true;
    window.CDG_MP_UI_STARTED = true;

    var css = document.createElement('style');
    css.textContent =
      '#mpToggle{position:fixed;z-index:2147483000;right:12px;top:calc(12px + env(safe-area-inset-top,0px));background:#7a4ae0;color:#fff;border:2px solid #fff;border-radius:24px;padding:11px 16px;font:bold 14px Arial;box-shadow:0 3px 14px #0008}' +
      '#mpPanel{position:fixed;z-index:2147483001;inset:0;background:#171126;color:#fff;display:none;flex-direction:column;box-sizing:border-box;padding:calc(10px + env(safe-area-inset-top,0px)) 12px calc(10px + env(safe-area-inset-bottom,0px));font:15px Arial}' +
      '#mpPanel.open{display:flex}#mpHead{display:flex;align-items:center;gap:8px;padding:8px 0}#mpHead strong{flex:1;color:#ffd34d;font-size:18px}' +
      '#mpClose{background:#a83248;color:white;border:0;border-radius:10px;padding:10px;font-weight:bold}#mpTabs{display:flex;gap:8px;margin:8px 0}' +
      '#mpTabs button{flex:1;padding:11px;border:0;border-radius:10px;background:#35284d;color:#fff;font-weight:bold}#mpTabs button.active{background:#7145c7}' +
      '#mpMsgs{flex:1;min-height:80px;overflow:auto;background:#090711;border-radius:12px;padding:10px;margin:4px 0}' +
      '#mpMsgs p{margin:7px 0;overflow-wrap:anywhere}#mpForm{display:flex;gap:6px;margin-top:8px}' +
      '#mpInput{flex:1;min-width:0;padding:12px;border-radius:10px;border:0;font-size:16px}#mpSend,#mpPlayers button{padding:10px;border:0;border-radius:9px;background:#7145c7;color:white;font-weight:bold}' +
      '#mpPlayers{flex:1;min-height:80px;overflow:auto;padding:8px 0}#mpPlayers button{display:block;width:100%;text-align:left;margin:5px 0;padding:13px}' +
      '#mpStatus{font-size:12px;color:#bdb3d5}#mpHint{color:#c9bddc;font-size:12px;margin:5px 0}';
    document.head.appendChild(css);

    var toggle = document.createElement('button');
    toggle.id = 'mpToggle';
    toggle.type = 'button';
    toggle.textContent = 'CHAT / CORRIDAS';
    var panel = document.createElement('section');
    panel.id = 'mpPanel';
    panel.innerHTML =
      '<div id="mpHead"><strong>Cidade do Grau — Online</strong><span id="mpStatus">Conectando...</span><button id="mpClose" type="button">FECHAR ✕</button></div>' +
      '<div id="mpTabs"><button id="mpChatTab" class="active" type="button">💬 CHAT</button><button id="mpRaceTab" type="button">🏁 CORRIDAS</button></div>' +
      '<div id="mpHint">Mensagens públicas para todos os jogadores online.</div>' +
      '<div id="mpMsgs" aria-live="polite"></div><form id="mpForm"><input id="mpInput" maxlength="240" placeholder="Digite uma mensagem..." autocomplete="off"><button id="mpSend">ENVIAR</button></form>' +
      '<div id="mpPlayers" hidden></div>';
    document.body.appendChild(toggle);
    document.body.appendChild(panel);

    var msgs = panel.querySelector('#mpMsgs');
    var input = panel.querySelector('#mpInput');
    var form = panel.querySelector('#mpForm');
    var players = panel.querySelector('#mpPlayers');
    var hint = panel.querySelector('#mpHint');
    var chatTab = panel.querySelector('#mpChatTab');
    var raceTab = panel.querySelector('#mpRaceTab');

    function add(who, message) {
      var p = document.createElement('p');
      var b = document.createElement('b');
      b.textContent = who + ': ';
      p.appendChild(b);
      p.appendChild(document.createTextNode(message));
      msgs.appendChild(p);
      msgs.scrollTop = msgs.scrollHeight;
    }
    function showChat() {
      msgs.hidden = false; form.hidden = false; players.hidden = true;
      hint.textContent = 'Mensagens públicas para todos os jogadores online.';
      chatTab.classList.add('active'); raceTab.classList.remove('active');
    }
    function showRaces() {
      msgs.hidden = true; form.hidden = true; players.hidden = false;
      hint.textContent = 'Escolha um jogador online para enviar um desafio de corrida.';
      raceTab.classList.add('active'); chatTab.classList.remove('active');
    }
    toggle.onclick = function () { panel.classList.add('open'); };
    panel.querySelector('#mpClose').onclick = function () { panel.classList.remove('open'); };
    chatTab.onclick = showChat;
    raceTab.onclick = showRaces;

    form.onsubmit = function (e) {
      e.preventDefault();
      var value = input.value.trim();
      if (!value || !NET.sock || !NET.joined) {
        if (!NET.joined) add('SISTEMA', 'Entre no modo online do jogo para conversar.');
        return;
      }
      NET.sock.emit('chat:send', value);
      input.value = '';
    };

    NET.sock.on('chat:message', function (m) {
      if (m && typeof m.name === 'string' && typeof m.text === 'string') add(m.name, m.text);
    });
    NET.sock.on('race:invite', function (m) {
      if (!m || !NET.sock) return;
      var accept = window.confirm(m.name + ' te desafiou para uma corrida. Aceitar?');
      NET.sock.emit('race:reply', { to: m.id, accept: accept });
      add('CORRIDA', accept ? 'Você aceitou o desafio de ' + m.name + '.' : 'Você recusou o desafio de ' + m.name + '.');
    });
    NET.sock.on('race:reply', function (m) {
      if (m) add('CORRIDA', m.name + (m.accept ? ' aceitou o desafio!' : ' recusou o desafio.'));
    });
    NET.sock.on('roster', function (list) {
      players.textContent = '';
      var count = 0;
      (list || []).forEach(function (p) {
        if (!p || p.i === NET.id) return;
        count++;
        var button = document.createElement('button');
        button.type = 'button';
        button.textContent = '🏁 ' + p.n + ' — DESAFIAR';
        button.onclick = function () {
          if (!NET.joined) { add('SISTEMA', 'Entre no modo online antes de desafiar.'); return; }
          NET.sock.emit('race:challenge', p.i);
          add('CORRIDA', 'Desafio enviado para ' + p.n + '.');
        };
        players.appendChild(button);
      });
      if (!count) players.textContent = 'Nenhum outro jogador online no momento.';
    });

    function status() {
      panel.querySelector('#mpStatus').textContent = NET.joined ?
        'Online: ' + NET.online : (NET.status === 'reconnecting' ? 'Reconectando...' : 'Entre no modo online');
    }
    window.addEventListener('resize', status);
    setInterval(status, 1000);
    status();
    return true;
  }
  var tries = 0;
  var timer = setInterval(function () {
    if (boot() || ++tries > 240) clearInterval(timer);
  }, 250);
})();