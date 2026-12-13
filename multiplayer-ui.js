(function () {
  'use strict';
  function boot() {
    var NET = window.CDG_NET;
    if (!NET || !NET.sock) return false;
    if (window.CDG_MP_UI_STARTED) return true;
    window.CDG_MP_UI_STARTED = true;
    var css = document.createElement('style');
    css.textContent = '#mpToggle{position:fixed;z-index:99990;right:12px;top:12px;background:#7a4ae0;color:#fff;border:2px solid #fff;border-radius:24px;padding:10px 15px;font:bold 14px Arial}#mpPanel{position:fixed;z-index:99999;inset:0;background:#171126;color:#fff;display:none;flex-direction:column;padding:env(safe-area-inset-top) 12px env(safe-area-inset-bottom);font:15px Arial}#mpPanel.open{display:flex}#mpHead{display:flex;align-items:center;gap:8px;padding:12px 0}#mpHead strong{flex:1;color:#ffd34d;font-size:19px}#mpClose{background:#a83248;color:white;border:0;border-radius:10px;padding:10px}#mpMsgs{flex:1;min-height:0;overflow:auto;background:#090711;border-radius:12px;padding:10px;margin:8px 0}#mpMsgs p{margin:5px 0;overflow-wrap:anywhere}#mpForm{display:flex;gap:6px}#mpInput{flex:1;min-width:0;padding:12px;border-radius:10px;border:0;font-size:16px}#mpSend,#mpPlayers button{padding:10px;border:0;border-radius:9px;background:#7145c7;color:white}#mpPlayers{max-height:25vh;overflow:auto;padding:8px 0}#mpPlayers button{margin:3px}#mpStatus{font-size:12px;color:#bdb3d5}';
    document.head.appendChild(css);
    var toggle=document.createElement('button'); toggle.id='mpToggle'; toggle.textContent='CHAT / CORRIDA';
    var panel=document.createElement('section'); panel.id='mpPanel';
    panel.innerHTML='<div id="mpHead"><strong>Cidade do Grau — Online</strong><span id="mpStatus">Conectando...</span><button id="mpClose">FECHAR ✕</button></div><div id="mpPlayers"></div><div id="mpMsgs" aria-live="polite"></div><form id="mpForm"><input id="mpInput" maxlength="240" placeholder="Digite uma mensagem..." autocomplete="off"><button id="mpSend">ENVIAR</button></form>';
    document.body.appendChild(toggle); document.body.appendChild(panel);
    var msgs=panel.querySelector('#mpMsgs'), input=panel.querySelector('#mpInput');
    function add(who,msg){var p=document.createElement('p'),b=document.createElement('b');b.textContent=who+': ';p.appendChild(b);p.appendChild(document.createTextNode(msg));msgs.appendChild(p);msgs.scrollTop=msgs.scrollHeight;}
    toggle.onclick=function(){panel.classList.add('open');};
    panel.querySelector('#mpClose').onclick=function(){panel.classList.remove('open');};
    panel.querySelector('#mpForm').onsubmit=function(e){e.preventDefault();var t=input.value.trim();if(!t||!NET.sock||!NET.joined)return;NET.sock.emit('chat:send',t);input.value='';};
    NET.sock.on('chat:message',function(m){if(m&&typeof m.name==='string'&&typeof m.text==='string')add(m.name,m.text);});
    NET.sock.on('race:invite',function(m){if(!m)return;var yes=window.confirm(m.name+' te desafiou para uma corrida. Aceitar?');NET.sock.emit('race:reply',{to:m.id,accept:yes});});
    NET.sock.on('race:reply',function(m){if(m)add('CORRIDA',m.name+(m.accept?' aceitou o desafio!':' recusou o desafio.'));});
    NET.sock.on('roster',function(list){
      var box=panel.querySelector('#mpPlayers');box.textContent='';
      (list||[]).forEach(function(p){if(!p||p.i===NET.id)return;var b=document.createElement('button');b.textContent='🏁 '+p.n+' — desafiar';b.onclick=function(){NET.sock.emit('race:challenge',p.i);add('CORRIDA','Desafio enviado para '+p.n+'.');};box.appendChild(b);});
      if(!box.childNodes.length)box.textContent='Nenhum outro jogador online para desafiar.';
    });
    function status(){panel.querySelector('#mpStatus').textContent=NET.joined?'Online: '+NET.online+' jogador(es)':(NET.status==='reconnecting'?'Reconectando...':'Entre no jogo para conectar');}
    setInterval(status,1000);status();
    return true;
  }
  var tries=0,t=setInterval(function(){if(boot()||++tries>120)clearInterval(t);},250);
})();
