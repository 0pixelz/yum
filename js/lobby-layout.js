// Game lobby (the waiting room, "table seats").
// Presentation layer: the room code, QR, mode/timer buttons, Start and Cancel
// keep their ids and handlers; this script adds the header, the tray with the
// code and the seats, and lobby-layout.css hides the parts they replace.
(function () {
  'use strict';

  var MIN_SEATS = 4;

  function byId(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function call(name) {
    var fn = window[name];
    if (typeof fn === 'function') { try { return fn.apply(window, [].slice.call(arguments, 1)); } catch (e) {} }
  }
  // Room state lives in script-scoped globals of app.js.
  function players() { try { return allPlayers || {}; } catch (e) { return {}; } }
  function me() { try { return playerId || ''; } catch (e) { return ''; } }
  function amHost() { try { return !!isHost; } catch (e) { return false; } }

  var view, lastSeats = '', lastCode = '', lastStart = '';

  function build(wait) {
    view = document.createElement('div');
    view.id = 'lbView';
    view.innerHTML =
      '<div class="lb-top"><div class="lb-title">GAME LOBBY</div>' +
        '<button class="lb-x" id="lbClose" aria-label="Leave lobby">✕</button></div>' +
      '<div class="lb-tray"><div class="lb-felt">' +
        '<div class="lb-lab">ROOM CODE</div><div class="lb-code" id="lbCode">----</div>' +
        '<div class="lb-acts">' +
          '<button class="lb-pill" id="lbCopy"><i class="icn icn-clipboard"></i> Copy</button>' +
          '<button class="lb-pill lb-gold" id="lbShare">↗ Share</button>' +
          '<button class="lb-pill" id="lbQr">▦ QR</button>' +
        '</div>' +
      '</div></div>' +
      '<div class="lb-seats" id="lbSeats"></div>';
    wait.insertBefore(view, wait.firstChild);

    byId('lbClose').onclick = function () { call('leaveGame'); };
    byId('lbCopy').onclick = function () { call('copyRoomCodeUpgrade'); };
    byId('lbShare').onclick = function () { call('shareLobby'); };
    byId('lbQr').onclick = function () { wait.classList.toggle('lb-qr'); };
    // The QR sheet closes when you tap it
    var qr = wait.querySelector('.qr-wrap');
    if (qr && qr.parentElement) {
      qr.parentElement.classList.add('lb-qrbox');
      qr.parentElement.addEventListener('click', function () { wait.classList.remove('lb-qr'); });
    }
    byId('lbSeats').addEventListener('click', function (ev) {
      if (ev.target.closest && ev.target.closest('.lb-me')) call('toggleLobbyReady');
    });

    var cancel = wait.querySelector('.lobby-btn-solo');
    if (cancel) { cancel.classList.add('lb-leave'); cancel.textContent = 'Leave lobby'; }
    var start = wait.querySelector('.lobby-btn-create');
    if (start) { start.classList.add('lb-start'); start.id = start.id || 'lbStart'; }
    // Mode / timer hints sit beside their labels
    ['mpModeSelector', 'mpTimerSelector'].forEach(function (id) {
      var box = byId(id);
      if (!box) return;
      var label = box.querySelector('.mp-mode-label'), info = box.querySelector('.mp-mode-info');
      if (!label || !info) return;
      var head = document.createElement('div');
      head.className = 'lb-sethead';
      box.insertBefore(head, label);
      head.appendChild(label); head.appendChild(info);
    });
    wait.classList.add('lb-on');
  }

  function avatarHtml(id, p, isMe) {
    var initial = esc(String(p.name || '?').trim().charAt(0).toUpperCase() || '?');
    try {
      if (window.YumAvatars) {
        if (isMe) return window.YumAvatars.markupForProfile() || initial;
        if (p.avatar) return window.YumAvatars.markup(p.avatar, p.name) || initial;
      }
    } catch (e) {}
    return initial;
  }

  function render() {
    var wait = byId('waitingOverlay');
    if (!wait || wait.style.display === 'none') { if (wait) wait.classList.remove('lb-qr'); return; }
    if (!view) build(wait);

    var codeEl = byId('displayCode');
    var code = codeEl ? codeEl.textContent.trim() : '';
    if (code !== lastCode) { lastCode = code; byId('lbCode').textContent = code || '----'; }

    var list = Object.entries(players()).sort(function (a, b) { return (a[1].joined || 0) - (b[1].joined || 0); });
    var mine = me(), hostId = list[0] ? list[0][0] : '';
    var html = list.map(function (e, i) {
      var id = e[0], p = e[1] || {}, isMe = id === mine, ready = !!p.ready;
      var status = ready ? 'READY ✓' : (isMe ? 'TAP IF READY' : 'NOT READY');
      return '<div class="lb-seat' + (isMe ? ' lb-me' : '') + (ready ? ' lb-ok' : '') + '"' + (isMe ? ' role="button"' : '') + '>' +
        (id === hostId ? '<span class="lb-host">HOST</span>' : '') +
        '<div class="lb-av lb-c' + (i % 4) + '">' + avatarHtml(id, p, isMe) + '</div>' +
        '<div class="lb-name">' + (isMe ? 'You' : esc(p.name || 'Player')) + '</div>' +
        '<div class="lb-st">' + status + '</div></div>';
    }).join('');
    for (var k = list.length; k < MIN_SEATS; k++) {
      html += '<div class="lb-seat lb-empty"><div class="lb-av">+</div><div class="lb-name">Open</div><div class="lb-st">&nbsp;</div></div>';
    }
    if (html !== lastSeats) { lastSeats = html; byId('lbSeats').innerHTML = html; }

    // Only the host can start; guests see who they are waiting for
    var start = wait.querySelector('.lb-start');
    if (start) {
      var host = amHost();
      var label = host ? '▶ START GAME' : 'WAITING FOR HOST…';
      if (label !== lastStart) { lastStart = label; start.textContent = label; }
      if (start.classList.contains('lb-guest') === host) start.classList.toggle('lb-guest', !host);
    }
    if (wait.classList.contains('lb-ishost') !== amHost()) wait.classList.toggle('lb-ishost', amHost());
  }

  function safeRender() { try { render(); } catch (e) {} }
  function init() {
    var wait = byId('waitingOverlay');
    if (!wait) return;
    new MutationObserver(safeRender).observe(wait, { attributes: true, attributeFilter: ['style'] });
    var wp = byId('waitingPlayers');
    if (wp) new MutationObserver(safeRender).observe(wp, { childList: true, subtree: true });
    // Ready flags change without touching the list above
    setInterval(safeRender, 700);
    safeRender();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
