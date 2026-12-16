// Bot games: nobody loses a turn at the end.
// The game used to end the moment the bot filled its last row. When the bot
// went first (or a power-up filled an extra row) the player still had a row
// open and never got to play it. Now the game only ends when BOTH scorecards
// are full: whoever is done waits while the other finishes.
(function () {
  'use strict';

  function total() { try { return categories.length; } catch (e) { return 13; } }
  function playerFull() { try { return Object.keys(scores).length >= total(); } catch (e) { return true; } }
  function botFull() { try { return Object.keys(botScores).length >= total(); } catch (e) { return true; } }
  function inBotGame() { try { return !!botMode; } catch (e) { return false; } }

  function givePlayerTurn() {
    playerTurn = true;
    try { clearDice(); } catch (e) {}
    try { renderBotLeaderboard(); } catch (e) {}
    var left = total() - Object.keys(scores).length;
    try { showToast(botName + ' is done. You have ' + left + ' turn' + (left === 1 ? '' : 's') + ' left!'); } catch (e) {}
    setTimeout(function () { try { showYourTurnPop(left === 1 ? 'LAST TURN' : 'ROLL THE DICE'); } catch (e) {} }, 1200);
  }

  function install() {
    if (typeof showBotGameOver !== 'function' || typeof botTakeTurn !== 'function') return;

    if (!showBotGameOver.__endgame) {
      var over = showBotGameOver;
      showBotGameOver = function () {
        // The bot finished first: the player still gets their remaining turns.
        if (inBotGame() && !playerFull()) { givePlayerTurn(); return; }
        return over.apply(this, arguments);
      };
      showBotGameOver.__endgame = true;
    }

    if (!botTakeTurn.__endgame) {
      var turn = botTakeTurn;
      botTakeTurn = function () {
        if (inBotGame() && !playerTurn && botFull()) {
          // Nothing left for the bot to play.
          if (playerFull()) { try { clearDice(); } catch (e) {} setTimeout(showBotGameOver, 600); }
          else givePlayerTurn();
          return;
        }
        return turn.apply(this, arguments);
      };
      botTakeTurn.__endgame = true;
    }
  }

  // The other way round: the player is done but the bot is not. The turn comes
  // back to the player with nothing to do, so hand it straight back.
  var idleSince = 0;
  function watch() {
    install();
    if (!inBotGame() || !playerTurn || !playerFull() || botFull()) { idleSince = 0; return; }
    var go = document.getElementById('gameOverlay');
    if (go && (go.classList.contains('open') || go.classList.contains('show') || (go.style.display && go.style.display !== 'none'))) { idleSince = 0; return; }
    if (!idleSince) { idleSince = Date.now(); return; }
    if (Date.now() - idleSince < 2600) return;
    idleSince = 0;
    playerTurn = false;
    try { clearDice(); renderBotLeaderboard(); } catch (e) {}
    botTakeTurn();
  }

  function init() { install(); setInterval(watch, 500); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
