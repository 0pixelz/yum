// Quick Match stand-in: the social side.
// When no live opponent turns up, the game is played against a stand-in that
// is presented as a player. Real opponents can be sent a reaction, send some
// back, and take a moment to answer a rematch. This gives the stand-in the
// same: a reaction button on its card, an occasional reaction of its own, and
// a short, uneven wait before it accepts (or, now and then, leaves) a rematch.
// Everything here is local: nothing is written to the server.
(function () {
  'use strict';
  function qm() { try { return !!window.__yumQuickMatch && !!botMode; } catch (e) { return false; } }
  function rnd(a, b) { return a + Math.random() * (b - a); }
  function pick(list) { return list[Math.floor(Math.random() * list.length)]; }
  function byLabel(label) { try { return REACTIONS.find(function (r) { return r.label === label; }); } catch (e) { return null; } }

  var sentThisGame = 0, lastSentAt = 0, gameKey = '';

  function bubble(fromMe, r) {
    if (!r || typeof showReactionBubble !== 'function') return;
    try {
      showReactionBubble({
        from: fromMe ? playerId : 'bot', fromName: fromMe ? playerName : botName,
        to: fromMe ? 'bot' : playerId, toName: fromMe ? botName : playerName,
        emoji: r.emoji, label: r.label
      });
    } catch (e) {}
  }

  // The stand-in reacts: at most three times a game, never back to back.
  function oppReact(labels, chance, delayMin, delayMax) {
    if (!qm() || Math.random() > chance) return;
    if (sentThisGame >= 3 || Date.now() - lastSentAt < 9000) return;
    var r = byLabel(pick(labels));
    if (!r) return;
    sentThisGame++; lastSentAt = Date.now();
    var key = gameKey;
    setTimeout(function () { if (qm() && key === gameKey) bubble(false, r); }, rnd(delayMin || 900, delayMax || 2600));
  }

  function install() {
    // Reaction button on the stand-in's card, like any other player's.
    if (typeof renderBotLeaderboard === 'function' && !renderBotLeaderboard.__qmSocial) {
      var render = renderBotLeaderboard;
      renderBotLeaderboard = function () {
        var out = render.apply(this, arguments);
        try {
          if (qm()) {
            var row = document.querySelector('#lbRows .lb-row:not(.me)');
            if (row && !row.querySelector('.lb-react-btn')) {
              var b = document.createElement('button');
              b.className = 'lb-react-btn';
              b.title = 'Send reaction';
              b.setAttribute('aria-label', 'Send reaction to ' + botName);
              b.innerHTML = '<i class="icn icn-react"></i>';
              b.onclick = function (e) { e.stopPropagation(); openReactionPicker('bot'); };
              var score = row.querySelector('.lb-score');
              row.insertBefore(b, score || null);
            }
          }
        } catch (e) {}
        return out;
      };
      renderBotLeaderboard.__qmSocial = true;
      // Keep the markers of the wrappers underneath, so the scripts that
      // re-check on a timer see their own and do not wrap again.
      Object.keys(render).forEach(function (k) { if (k.indexOf('__') === 0 && !(k in renderBotLeaderboard)) renderBotLeaderboard[k] = render[k]; });
    }

    // Sending a reaction in a quick match shows it locally; sometimes it is answered.
    if (typeof sendReaction === 'function' && !sendReaction.__qmSocial) {
      var send = sendReaction;
      sendReaction = function (idx) {
        if (!qm()) return send.apply(this, arguments);
        var r = REACTIONS[idx];
        try { closeReactionPicker(); } catch (e) {}
        bubble(true, r);
        var friendly = ['Nice one!', 'Good job!', 'Good luck!', 'Champion!', 'Strong!', "Let's go!"];
        if (r && friendly.indexOf(r.label) >= 0) oppReact(['Good luck!', 'Good job!', "Let's go!"], 0.45, 1400, 3800);
        else oppReact(['Ha!', "Let's go!", 'Roll it!'], 0.3, 1400, 3800);
      };
      sendReaction.__qmSocial = true;
    }

    // React to what the player just scored.
    if (typeof confirmScore === 'function' && !confirmScore.__qmSocial) {
      var confirm = confirmScore;
      confirmScore = function () {
        var before = null;
        try { if (qm()) before = Object.assign({}, scores); } catch (e) {}
        var out = confirm.apply(this, arguments);
        try {
          if (before) {
            var id = Object.keys(scores).find(function (k) { return before[k] === undefined; });
            if (id) {
              var v = Number(scores[id]) || 0;
              if (id === 'yum' && v > 0) oppReact(['Nice one!', 'Champion!', 'Strong!'], 0.7);
              else if (v === 0) oppReact(['Yikes…', 'Ha!'], 0.18);
              else if (v >= 25) oppReact(['Nice one!', 'Good job!', 'Strong!'], 0.2);
            }
          }
        } catch (e) {}
        return out;
      };
      confirmScore.__qmSocial = true;
      // Keep the markers of the wrappers underneath, so the scripts that
      // re-check on a timer see their own and do not wrap again.
      Object.keys(confirm).forEach(function (k) { if (k.indexOf('__') === 0 && !(k in confirmScore)) confirmScore[k] = confirm[k]; });
    }

    // A new quick match: reset the counters and maybe wish good luck.
    if (typeof window.startQuickMatchGame === 'function' && !window.startQuickMatchGame.__qmSocial) {
      var start = window.startQuickMatchGame;
      window.startQuickMatchGame = function () {
        var out = start.apply(this, arguments);
        sentThisGame = 0; lastSentAt = 0; gameKey = String(Date.now());
        window.__qmGone = false;
        oppReact(['Good luck!', "Let's go!"], 0.3, 3500, 7000);
        return out;
      };
      window.startQuickMatchGame.__qmSocial = true;
      // Keep the markers of the wrappers underneath, so the scripts that
      // re-check on a timer see their own and do not wrap again.
      Object.keys(start).forEach(function (k) { if (k.indexOf('__') === 0 && !(k in window.startQuickMatchGame)) window.startQuickMatchGame[k] = start[k]; });
    }
  }

  function init() { install(); setInterval(install, 1500); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
