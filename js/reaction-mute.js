// Mute opponents' reactions. A Mute button on a player's scorecard sheet
// hides every reaction other players (or the Quick Match opponent) send, on
// this device, until it is turned back on. Your own reactions still show.
(function () {
  'use strict';

  var KEY = 'yamio_mute_reactions';
  function muted() { try { return localStorage.getItem(KEY) === '1'; } catch (e) { return false; } }
  function setMuted(on) { try { localStorage.setItem(KEY, on ? '1' : '0'); } catch (e) {} }
  function byId(id) { return document.getElementById(id); }
  function myId() { try { return typeof playerId !== 'undefined' ? playerId : null; } catch (e) { return null; } }

  // Drop incoming reactions while muted.
  if (typeof showReactionBubble === 'function') {
    var origBubble = showReactionBubble;
    showReactionBubble = function (r) {
      try { if (muted() && r && r.from !== myId()) return; } catch (e) {}
      return origBubble.apply(this, arguments);
    };
  }

  function paintButton() {
    var btn = byId('rxMuteBtn');
    if (!btn) return;
    var on = muted();
    btn.classList.toggle('rx-muted', on);
    btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    btn.innerHTML = '<span class="rx-mute-ico"><i class="icn icn-react"></i></span>' + (on ? 'Reactions muted' : 'Mute reactions');
  }

  function ensureButton() {
    var bar = byId('oppModBar');
    if (!bar) return null;
    var btn = byId('rxMuteBtn');
    if (!btn) {
      btn = document.createElement('button');
      btn.id = 'rxMuteBtn';
      btn.type = 'button';
      btn.className = 'opp-mod-btn rx-mute-btn';
      btn.addEventListener('click', function () {
        var on = !muted();
        setMuted(on);
        paintButton();
        if (on) {
          // Clear anything already on screen.
          var c = byId('reactionBubbleContainer');
          if (c) c.innerHTML = '';
        }
        if (typeof showToast === 'function') showToast(on ? "Reactions muted. You won't see opponents' reactions" : 'Reactions are back on');
      });
      bar.appendChild(btn);
    }
    return btn;
  }

  // Show the button whenever the sheet is for an opponent in an online game.
  function syncSheet() {
    var bar = byId('oppModBar'), btn = ensureButton();
    if (!bar || !btn) return;
    var cur = window._currentOppViewer || {};
    var canReact = false;
    try { canReact = typeof _canReact === 'function' && _canReact(); } catch (e) {}
    var show = !!cur.id && cur.id !== 'me' && canReact;
    btn.style.display = show ? '' : 'none';
    // The Quick Match opponent has no report / block row: show the bar for Mute alone.
    var alone = show && cur.id === 'bot';
    bar.classList.toggle('rx-mute-only', alone);
    if (alone) bar.style.display = 'flex';
    paintButton();
  }

  var open = window.openOppViewer || (typeof openOppViewer === 'function' ? openOppViewer : null);
  if (open) {
    var wrapped = function () {
      var r = open.apply(this, arguments);
      try { syncSheet(); } catch (e) {}
      return r;
    };
    try { openOppViewer = wrapped; } catch (e) {}
    window.openOppViewer = wrapped;
  }

  window.YumReactionMute = { isMuted: muted, set: function (on) { setMuted(!!on); paintButton(); } };
})();
