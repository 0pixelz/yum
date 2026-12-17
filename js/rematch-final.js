// ─── FINAL MULTIPLAYER REMATCH CONTROLLER ────────────────────────────
// One source of truth for multiplayer rematch. Loaded last so it overrides
// the older rematch implementations from app.js / first-roll.js / helper files.

(function() {
  let voteRef = null;
  let commandRef = null;
  let handledCommandId = null;
  let localVote = null;
  let originalRematch = null;
  let cancelling = false;
  let voteTimer = null;
  let countdownInterval = null;
  const VOTE_SECONDS = 30;
  let voteCountdown = VOTE_SECONDS;
  // True once a vote has been seen during the current window, so an empty
  // votes node afterwards means "request withdrawn", not "nothing yet".
  let sawVotes = false;
  // Everyone accepted and the host's reset is awaited. Kept so whoever is host
  // (including a player who takes over as host) can issue or re-issue it.
  let pendingResetSince = 0;
  let lastResetWriteAt = 0;
  // The room the vote/command listeners are currently bound to. When the room
  // changes (a new Find Match with the same opponent gives a brand-new room),
  // we must detach and rebind — otherwise the old `if (!voteRef)` guard left the
  // listeners stuck on the previous room and a fresh accept never resolved.
  let attachedRoomKey = null;

  function hasRoom() {
    try { return !!(mpMode && roomRef && playerId); } catch(e) { return false; }
  }

  function playersObj() {
    try { return allPlayers || {}; } catch(e) { return {}; }
  }

  function ids() {
    return Object.keys(playersObj());
  }

  function playerName(id) {
    const p = playersObj()[id] || {};
    return p.name || 'Player';
  }

  function sortedPlayersForFirstRoll() {
    return Object.entries(playersObj())
      .sort((a, b) => (a[1].joined || 0) - (b[1].joined || 0))
      .map(([id, p]) => ({ id, name: p.name || 'Player', isMe: id === playerId, avatar: p.avatar || null }));
  }

  function clearVoteTimer() {
    if (voteTimer) { clearTimeout(voteTimer); voteTimer = null; }
    if (countdownInterval) { clearInterval(countdownInterval); countdownInterval = null; }
    sawVotes = false;
  }

  // Nobody answered in time (or the other player's request expired): withdraw
  // my vote and go back to the game-over screen, where Rematch and Quit are
  // still available. Only an explicit NO sends players to the lobby.
  function expireVote(msg) {
    clearVoteTimer();
    localVote = null;
    pendingResetSince = 0;
    try { if (hasRoom()) roomRef.child('rematch2/votes/' + playerId).remove(); } catch (e) {}
    hideBar();
    const overlay = document.getElementById('gameOverlay');
    if (overlay) { overlay.style.display = ''; overlay.classList.add('open'); }
    if (msg !== '' && typeof showToast === 'function') showToast(msg || 'No answer. Rematch request expired');
  }

  function paintCountdown() {
    const t = document.getElementById('rmTime'), b = document.getElementById('rmBar');
    if (t) t.textContent = Math.max(0, voteCountdown) + 's';
    if (b) b.style.width = Math.max(0, Math.min(100, voteCountdown / VOTE_SECONDS * 100)) + '%';
    const bar = document.getElementById('rematchVoteBar');
    if (bar) bar.classList.toggle('rm-low', voteCountdown <= 10);
  }

  // Starts the acceptance window. When it expires the request is withdrawn and
  // this player returns to the game-over screen (see expireVote).
  function startVoteTimer() {
    if (voteTimer) return;
    voteCountdown = VOTE_SECONDS;
    countdownInterval = setInterval(() => {
      voteCountdown--;
      paintCountdown();
    }, 1000);
    paintCountdown();
    voteTimer = setTimeout(() => {
      if (!cancelling) expireVote();
      else clearVoteTimer();
    }, VOTE_SECONDS * 1000);
  }

  function showBar() {
    const overlay = document.getElementById('gameOverlay');
    if (overlay) overlay.classList.remove('open');

    const bar = document.getElementById('rematchVoteBar');
    if (bar) {
      bar.style.display = 'flex';
      // Once I have answered YES the two answer buttons give way to Cancel.
      bar.classList.toggle('rm-voted', localVote === true);
      bar.classList.remove('rm-done');
    }

    document.querySelectorAll('.rvb-btn').forEach(btn => {
      btn.disabled = localVote !== null;
      btn.style.opacity = '';
      btn.style.display = '';
    });
  }

  function hideBar() {
    const bar = document.getElementById('rematchVoteBar');
    if (bar) { bar.style.display = 'none'; bar.classList.remove('rm-voted', 'rm-done', 'rm-low'); }
    document.querySelectorAll('.rvb-btn').forEach(btn => {
      btn.disabled = false;
      btn.style.opacity = '';
      btn.style.display = '';
    });
  }

  function avatarOf(id) {
    try {
      if (window.YumAvatars) {
        if (id === playerId) return window.YumAvatars.markupForProfile();
        const p = playersObj()[id] || {};
        return window.YumAvatars.markup(p.avatar || null, p.name || 'Player');
      }
    } catch (e) {}
    return '<span class="ya-initials">' + String(playerName(id) || 'P').charAt(0).toUpperCase() + '</span>';
  }

  // One seat per player with their answer, and a line saying what is awaited.
  function renderVotes(votes, message) {
    const box = document.getElementById('rvbPlayers');
    if (!box) return;
    const esc = (window.escapeHtml || function(s){ return String(s == null ? '' : s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;'); });
    const list = ids();
    votes = votes || {};
    const seats = list.map(id => {
      const vote = votes[id];
      const cls = vote === true ? 'rm-yes' : vote === false ? 'rm-no' : 'rm-wait';
      const label = vote === true ? '<i class="icn icn-check"></i> Ready'
                  : vote === false ? '<i class="icn icn-close"></i> Declined'
                  : '<span class="rm-dots"><i></i><i></i><i></i></span> Deciding';
      return '<div class="rm-seat ' + cls + '">' +
        '<div class="rm-av">' + avatarOf(id) + '</div>' +
        '<div class="rm-name">' + esc(playerName(id)) + (id === playerId ? ' <small>you</small>' : '') + '</div>' +
        '<div class="rm-state">' + label + '</div></div>';
    });
    box.className = 'rm-seats' + (list.length === 2 ? ' rm-duo' : '');
    box.innerHTML = list.length === 2 ? seats[0] + '<div class="rm-vs">VS</div>' + seats[1] : seats.join('');

    // Who is still to answer, in plain words.
    const others = list.filter(id => id !== playerId);
    const waitingOn = others.filter(id => votes[id] === undefined).map(playerName);
    const asked = others.filter(id => votes[id] === true).map(playerName);
    let sub = message;
    if (!sub) {
      if (localVote === true) sub = waitingOn.length ? 'Waiting for ' + esc(waitingOn.join(', ')) + ' to accept' : 'Starting…';
      else sub = asked.length ? esc(asked.join(', ')) + (asked.length > 1 ? ' want' : ' wants') + ' to play again' : 'Play again?';
    }
    const subEl = document.getElementById('rmSub');
    if (subEl) subEl.innerHTML = sub;
    paintCountdown();
  }

  function resetLocalBoard() {
    try { mpGameOverShown = false; } catch(e) {}
    try {
      scores = {};
      prevOpponentScores = {};
      dice = [0, 0, 0, 0, 0];
      held = [false, false, false, false, false];
      rolled = false;
      rollsLeft = 3;
      activeModal = null;
      selectedScore = null;
    } catch(e) {}

    const overlay = document.getElementById('gameOverlay');
    if (overlay) {
      overlay.classList.remove('open');
      // Never hide it with an inline display:none — nothing clears that, and
      // it outranks the .open class, so the NEXT game's game-over screen (and
      // its Rematch button) would stay invisible for the rest of the session.
      overlay.style.display = '';
    }
    hideBar();

    if (typeof closeModalEl === 'function') {
      try { closeModalEl(); } catch(e) {}
    }
    if (typeof renderDice === 'function') {
      try { renderDice(false); } catch(e) {}
    }
    if (typeof renderScores === 'function') {
      try { renderScores(); } catch(e) {}
    }

    const rollCount = document.getElementById('rollCount');
    if (rollCount) rollCount.textContent = 'Rolls: 0 / 3';
  }

  function hostWriteResetCommand() {
    if (!hasRoom()) return;
    const commandId = 'rm_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8);
    const newRoundId = Date.now();
    const updates = {
      gameOver: null,
      firstRoll: null,
      firstRollDone: null,
      currentTurn: null,
      status: 'playing',
      roundId: newRoundId,
      'rematch2/command': {
        id: commandId,
        createdBy: playerId,
        createdAt: Date.now()
      },
      'rematch2/votes': null,
      rematch: null,
      rematchVotes: null,
      rematchCommand: null
    };

    ids().forEach(id => {
      updates['players/' + id + '/liveDice'] = null;
      updates['players/' + id + '/ready'] = true;
      // Clear scores in the SAME atomic update as the new roundId/command so a
      // room snapshot can never expose the new round alongside the previous
      // round's full 13/13 card. That transient state used to trip a spurious
      // game-over in the listenRoom detector, which flipped mpGameOverShown
      // true and then suppressed the next game's real game-over. Post-migration
      // only the admin submitScore Cloud Function writes scores, so there's no
      // late client write left to guard against with a per-slot transaction.
      updates['players/' + id + '/scores'] = null;
      updates['players/' + id + '/megaYamBonus'] = null;
    });

    roomRef.update(updates);
  }

  // The reset command stays in the room after a rematch. Remember which one
  // this tab already ran (per room) so a reload or a listener re-attach in the
  // middle of the next game does not run it a second time.
  function handledKey() {
    try { return 'yum_rm_handled_' + roomRef.key; } catch (e) { return null; }
  }
  function wasHandled(id) {
    try { const k = handledKey(); return !!k && sessionStorage.getItem(k) === id; } catch (e) { return false; }
  }
  function markHandled(id) {
    try { const k = handledKey(); if (k) sessionStorage.setItem(k, id); } catch (e) {}
  }

  function executeCommand(command) {
    if (!command || !command.id || handledCommandId === command.id) return;
    handledCommandId = command.id;
    markHandled(command.id);
    localVote = null;
    cancelling = false;
    pendingResetSince = 0;
    clearVoteTimer();

    resetLocalBoard();
    // Wipe carried-over power-ups so a rematch is a genuinely fresh game, not a
    // continuation. Runs on every client as the new round starts; each clears
    // its own inventory + livePowerups node and re-arms the starter picker.
    try {
      if (typeof window.__pupResetForRematch === 'function') window.__pupResetForRematch();
    } catch(e) {}
    if (typeof showToast === 'function') showToast('Rematch started! Rolling for first turn…');

    const players = sortedPlayersForFirstRoll();
    setTimeout(() => {
      if (!hasRoom() || !players.length || typeof showFirstRoll !== 'function') return;
      showFirstRoll(players, function(winnerId) {
        try {
          if (isHost && roomRef && winnerId) {
            roomRef.update({ currentTurn: winnerId, status: 'playing' });
          }
        } catch(e) {}
      });
    }, 350);
  }

  function cancelRematch(cancelledBy, votes) {
    if (cancelling) return;
    cancelling = true;
    localVote = null;
    pendingResetSince = 0;
    clearVoteTimer();

    const esc = (window.escapeHtml || function(s){ return String(s == null ? '' : s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;'); });
    const name = cancelledBy ? playerName(cancelledBy) : 'A player';
    const votesMsg = '<i class="icn icn-close icn-red"></i> ' + esc(name) + ' declined. Returning to lobby…';
    showBar();
    renderVotes(Object.assign({}, votes || {}, cancelledBy ? { [cancelledBy]: false } : {}), votesMsg);
    { const bar = document.getElementById('rematchVoteBar'); if (bar) bar.classList.add('rm-done'); }
    document.querySelectorAll('.rvb-btn').forEach(btn => {
      btn.disabled = true;
    });

    try {
      if (isHost && roomRef) roomRef.child('rematch2').remove();
    } catch(e) {}


    setTimeout(() => {
      hideBar();
      try { if (typeof leaveGame === 'function') leaveGame(); } catch(e) {}
    }, 2200);
  }

  // Detach the rematch listeners and forget the room they were bound to, so the
  // next match rebinds cleanly. Also clears per-match vote state.
  function detachRematchListeners() {
    try { if (voteRef) voteRef.off(); } catch (e) {}
    try { if (commandRef) commandRef.off(); } catch (e) {}
    voteRef = null;
    commandRef = null;
    handledCommandId = null;
    localVote = null;
    cancelling = false;
    pendingResetSince = 0;
    attachedRoomKey = null;
  }

  function setupListener() {
    if (!hasRoom()) {
      // Left the room / back in the lobby — drop stale listeners so the next
      // Find Match binds to its own room instead of the previous one.
      if (attachedRoomKey !== null) detachRematchListeners();
      return;
    }

    const key = roomRef.key;
    // Already bound to THIS room: nothing to do.
    if (attachedRoomKey === key && voteRef && commandRef) return;
    // First attach, or the room changed since last time — rebind to the current
    // room's rematch node.
    detachRematchListeners();
    attachedRoomKey = key;

    {
      voteRef = roomRef.child('rematch2/votes');
      voteRef.on('value', snap => {
        const votes = snap.val() || {};
        const list = ids();
        if (!list.length || cancelling) return;

        const hasAnyVote = Object.keys(votes).length > 0;
        if (hasAnyVote) {
          showBar();
          startVoteTimer();
          sawVotes = true;
        } else if (sawVotes && voteTimer) {
          // The votes were there and are gone before anyone resolved the
          // request: the other player's window expired or they took the
          // request back. Close mine too.
          expireVote(localVote === null ? 'Rematch request cancelled' : undefined);
          return;
        }
        renderVotes(votes);

        const noId = list.find(id => votes[id] === false);
        if (noId) {
          cancelRematch(noId, votes);
          return;
        }

        const allYes = hasAnyVote && list.length >= 2 && list.every(id => votes[id] === true);
        if (allYes) {
          clearVoteTimer();
          renderVotes(votes, '<i class="icn icn-check icn-green"></i> Everyone is in. Starting rematch…');
          { const bar = document.getElementById('rematchVoteBar'); if (bar) bar.classList.add('rm-done'); }
          document.querySelectorAll('.rvb-btn').forEach(btn => {
            btn.disabled = true;
            
          });
          setTimeout(() => hideBar(), 600);
          pendingResetSince = Date.now();
          if (isHost) { lastResetWriteAt = Date.now(); hostWriteResetCommand(); }
        }
      });
    }

    {
      commandRef = roomRef.child('rematch2/command');
      // The first snapshot after (re)attaching shows whatever command is
      // already in the room. If this tab already ran it, or it is clearly old,
      // it belongs to a rematch that already happened: executing it again
      // would wipe the board and reopen who-goes-first in the middle of a
      // game. Only a command that arrives while we are listening, or one that
      // was written moments ago, starts a rematch.
      let firstSnapshot = true;
      commandRef.on('value', snap => {
        const command = snap.val();
        const isFirst = firstSnapshot;
        firstSnapshot = false;
        if (isFirst && command && command.id) {
          const age = Date.now() - (Number(command.createdAt) || 0);
          if (wasHandled(command.id) || age > 30000) {
            handledCommandId = command.id;
            return;
          }
        }
        executeCommand(command);
      });
    }
  }

  function startVote() {
    if (!hasRoom()) return;
    setupListener();
    localVote = true;
    showBar();
    startVoteTimer();
    renderVotes({ [playerId]: true });
    document.querySelectorAll('.rvb-btn').forEach(btn => { btn.disabled = true; });
    roomRef.child('rematch2/votes/' + playerId).set(true);
  }

  // Take my own request (or my YES) back and return to the game-over screen.
  window.cancelRematchRequest = function cancelRematchRequest() {
    if (!hasRoom() || cancelling || pendingResetSince) return;
    expireVote('');
  };

  window.startRematchVote = function startRematchVoteFinal() {
    if (hasRoom()) return startVote();
  };

  window.voteRematch = function voteRematchFinal(yes) {
    if (!hasRoom()) return;
    setupListener();
    localVote = !!yes;
    showBar();
    document.querySelectorAll('.rvb-btn').forEach(btn => {
      btn.disabled = true;
    });
    roomRef.child('rematch2/votes/' + playerId).set(!!yes);
  };

  window.doMpRematch = function doMpRematchFinal() {
    if (!hasRoom()) return;
    startVote();
  };

  function patchRematchButton() {
    if (!originalRematch && typeof window.rematch === 'function') originalRematch = window.rematch;

    window.rematch = function rematchFinal() {
      if (hasRoom()) {
        startVote();
        return;
      }
      if (typeof originalRematch === 'function') return originalRematch.apply(this, arguments);
    };
  }

  function init() {
    patchRematchButton();
    setupListener();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();

  setInterval(() => {
    patchRematchButton();
    setupListener();
    // Everyone accepted but no reset has arrived: if I am the host now (the
    // write failed, or I took over as host after the original one dropped),
    // issue it. Retried every few seconds until the command runs.
    try {
      if (pendingResetSince && hasRoom() && isHost && Date.now() - lastResetWriteAt > 4000) {
        lastResetWriteAt = Date.now();
        hostWriteResetCommand();
      }
    } catch (e) {}
  }, 1000);
})();
