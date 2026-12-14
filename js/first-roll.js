let firstRollPlayers = [];
let firstRollCallback = null;
let firstRollWinnerId = null;
let frResults = [];
let frMyIdx = 0;
let frMyRolled = false;
let frAutoStartTimer = null;
let frCurrentTurnListener = null;
let frBroadcasted = false;
let frClosing = false;
const FR_AUTO_START_DELAY = 3000;

// Build the avatar bubble HTML for a roll-off player. Uses the shared
// YumAvatars system (Google photo / chosen die avatar) when available, and
// falls back to an initials bubble for bots or players without an avatar.
function frAvatarMarkup(p) {
  try {
    if (window.YumAvatars) {
      if (p.isMe) return window.YumAvatars.markupForProfile();
      if (p.avatar) return window.YumAvatars.markup(p.avatar, p.name);
    }
  } catch(e) {}
  const s = String(p.name || 'P').trim();
  const parts = s.split(/\s+/);
  const initials = ((parts[0] || 'P')[0] + (parts[1] ? parts[1][0] : '')).toUpperCase();
  return `<span class="ya-initials">${initials}</span>`;
}

function showFirstRoll(players, onDone) {
  firstRollPlayers = players;
  firstRollCallback = onDone;
  firstRollWinnerId = null;
  frResults = players.map(() => null);
  frMyIdx = players.findIndex(p => p.isMe);
  frMyRolled = false;
  frBroadcasted = false;
  frClosing = false;
  if(frAutoStartTimer) { clearTimeout(frAutoStartTimer); frAutoStartTimer = null; }

  const container = document.getElementById('frPlayers');
  container.innerHTML = '';
  players.forEach((p, i) => {
    const col = document.createElement('div');
    col.className = 'fro-player';
    col.innerHTML = `
      <div class="fro-head">
        <div class="fro-avatar">${frAvatarMarkup(p)}</div>
        <div class="fro-name">${(window.escapeHtml||(s=>s))(p.name)}${p.isMe?' (you)':''}</div>
      </div>
      <div class="fro-die" id="frDie${i}">–</div>
      <div class="fro-score" id="frScore${i}"></div>`;
    if(i < players.length - 1) {
      const vs = document.createElement('div');
      vs.className = 'fro-vs'; vs.textContent = 'VS';
      container.appendChild(col);
      container.appendChild(vs);
    } else {
      container.appendChild(col);
    }
  });

  document.getElementById('frStatus').textContent = '';
  document.getElementById('frSub').textContent = 'Tap your dice to roll!';
  document.getElementById('frBtn').style.display = 'none';

  // Make player's die tappable
  const myDie = document.getElementById('frDie' + frMyIdx);
  if(myDie) {
    myDie.style.cursor = 'pointer';
    myDie.style.border = '3px solid var(--green)';
    myDie.classList.add('tap-me');
    myDie.onclick = () => frPlayerRoll();
  }

  // In MP mode, listen for opponent rolls via Firebase
  if(mpMode && roomRef) {
    roomRef.child('firstRoll').on('value', snap => {
      const data = snap.val() || {};
      firstRollPlayers.forEach((p, i) => {
        if(data[p.id] !== undefined && frResults[i] === null) {
          if(p.isMe) {
            // Our own roll already exists in the room — we rejoined mid
            // roll-off after rolling. Restore it instead of letting the
            // player roll a second time. (In the normal flow frResults is
            // set before the Firebase write, so this never fires for self.)
            frMyRolled = true;
            const myDie = document.getElementById('frDie' + i);
            if(myDie) {
              myDie.style.cursor = 'default';
              myDie.style.border = '';
              myDie.classList.remove('tap-me');
              myDie.onclick = null;
            }
          }
          frResults[i] = data[p.id];
          frRevealDie(i, data[p.id]);
        }
      });
      frCheckAllRolled();
    });

    // Watch for another client starting the game (LET'S GO press or auto-start).
    // Skip the first event so we don't react to a stale currentTurn from the
    // previous game; only act on changes that happen while the overlay is open.
    let initialSeen = false;
    let initialCt = null;
    frCurrentTurnListener = snap => {
      const ct = snap.val();
      if(!initialSeen) { initialCt = ct; initialSeen = true; return; }
      if(!ct || ct === initialCt) return;
      const ov = document.getElementById('firstRollOverlay');
      if(ov && ov.style.display !== 'none') closeFirstRoll();
    };
    roomRef.child('currentTurn').on('value', frCurrentTurnListener);
  }

  const ov = document.getElementById('firstRollOverlay');
  ov.style.display = 'flex';
  requestAnimationFrame(() => ov.classList.add('open'));

  // BOT mode: the bot waits for the player. Its roll is decided the moment
  // the player rolls (see frPlayerRoll) and revealed together with theirs.
  // MULTIPLAYER: every player taps their own die — results sync via Firebase.
  frBotPending = {};
}

// Bot rolls decided when the player rolls, held back until the player's own
// die has landed so both results appear together. { playerIndex: value }
let frBotPending = {};

function frPlayerRoll() {
  if(frMyRolled) return;
  frMyRolled = true;
  const myDie = document.getElementById('frDie' + frMyIdx);
  if(myDie) {
    myDie.style.cursor = 'default';
    myDie.style.border = '';
    myDie.classList.remove('tap-me');
    myDie.onclick = null;
    myDie.classList.add('rolling');
  }
  document.getElementById('frSub').textContent = 'Rolling…';

  // The bot rolls with the player, not before: pick its value now so its die
  // can be thrown on the 3D tray at the same moment as the player's.
  frBotPending = {};
  if(!mpMode) {
    firstRollPlayers.forEach((p, i) => {
      if(!p.isMe && frResults[i] === null) {
        frBotPending[i] = Math.floor(Math.random()*6)+1;
        const bd = document.getElementById('frDie' + i);
        if(bd) bd.classList.add('rolling');
      }
    });
  }

  // Seed the 3D overlay strip with any opponent rolls that already arrived,
  // and keep pushing as new ones land (handled inside frRevealDie).
  frSyncOppRollsToOverlay();

  const rollPromise = (typeof window.throw3DDie === 'function')
    ? window.throw3DDie()
    : new Promise(r => setTimeout(() => r(Math.floor(Math.random()*6)+1), 500));

  rollPromise.then(val => {
    frResults[frMyIdx] = val;
    // Push to Firebase for MP
    if(mpMode && roomRef) {
      roomRef.child('firstRoll/' + firstRollPlayers[frMyIdx].id).set(val);
    }
    frRevealDie(frMyIdx, val);
    // Reveal the bot rolls that were made alongside ours.
    Object.keys(frBotPending).forEach(k => {
      const i = +k;
      if(frResults[i] === null) { frResults[i] = frBotPending[i]; frRevealDie(i, frBotPending[i]); }
    });
    frBotPending = {};
    frCheckAllRolled();
  });
}

function frRevealDie(i, val) {
  const die = document.getElementById('frDie' + i);
  const sc  = document.getElementById('frScore' + i);
  if(!die) return;
  die.classList.remove('rolling');
  die.textContent = FACES[val - 1];
  if(sc) sc.textContent = val;
  frSyncOppRollsToOverlay();
}

// Mirror the current opponent rolls into the 3D throw overlay so the player
// can see them while their own die is in the air. The bridge no-ops when the
// overlay isn't open.
function frSyncOppRollsToOverlay() {
  if(!window.dice3DBridge || typeof window.dice3DBridge.setOpponentRolls !== 'function') return;
  const arr = [];
  firstRollPlayers.forEach((p, i) => {
    if(!p.isMe && frResults[i] !== null) {
      arr.push({ name: p.name, val: frResults[i] });
    }
  });
  window.dice3DBridge.setOpponentRolls(arr);
  // Also hand over every opponent (rolled or not) so their dice share the
  // 3D tray and are thrown alongside ours.
  if(typeof window.dice3DBridge.setFirstRollOpponents === 'function') {
    window.dice3DBridge.setFirstRollOpponents(
      firstRollPlayers.map((p, i) => ({ name: p.name, val: frResults[i] !== null ? frResults[i] : (frBotPending[i] || null), isMe: p.isMe }))
        .filter(o => !o.isMe)
    );
  }
}

function frCheckAllRolled() {
  if(frResults.some(r => r === null)) {
    // Update sub text
    const waiting = firstRollPlayers.filter((p,i) => frResults[i] === null);
    const waitingNames = waiting.filter(p=>!p.isMe).map(p=>p.name);
    if(!frMyRolled) {
      document.getElementById('frSub').textContent = mpMode
        ? 'Tap your dice to roll!'
        : 'Tap your dice to roll!';
    } else {
      document.getElementById('frSub').textContent = waitingNames.length
        ? 'Waiting for ' + waitingNames.join(', ') + ' to roll…'
        : 'All rolled!';
    }
    return;
  }

  // All rolled — find winner
  const max = Math.max(...frResults);
  const winners = frResults.reduce((acc,v,i) => v===max?[...acc,i]:acc, []);

  if(winners.length > 1) {
    // Show tie with dice values still visible
    document.getElementById('frStatus').innerHTML = '<i class="icn icn-handshake icn-gold"></i> TIE!';
    document.getElementById('frSub').textContent = 'Tap your dice to re-roll!';

    // Wait 2s so players can see the tied values, then reset
    setTimeout(() => {
      frResults = firstRollPlayers.map(() => null);
      frMyRolled = false;
      if(mpMode && roomRef) roomRef.child('firstRoll').remove();
      firstRollPlayers.forEach((p,i) => {
        const die = document.getElementById('frDie'+i);
        if(die) { die.classList.remove('winner','loser','rolling'); die.textContent='–'; }
        const sc = document.getElementById('frScore'+i);
        if(sc) sc.textContent='';
      });
      document.getElementById('frStatus').innerHTML = '<i class="icn icn-dice icn-gold"></i> ROLL AGAIN!';
      // Re-enable player die
      const myDie = document.getElementById('frDie' + frMyIdx);
      if(myDie) {
        myDie.style.cursor = 'pointer';
        myDie.style.border = '3px solid var(--green)';
        myDie.classList.add('tap-me');
        myDie.onclick = () => frPlayerRoll();
      }
      // Bots re-roll together with the player on their next tap.
    }, 2000);
    return;
  }

  // Winner!
  const winIdx = winners[0];
  firstRollPlayers.forEach((p,i) => {
    const die = document.getElementById('frDie'+i);
    if(die) die.classList.add(i===winIdx?'winner':'loser');
  });
  const winner = firstRollPlayers[winIdx];
  firstRollWinnerId = winner.id;
  document.getElementById('frStatus').innerHTML =
    winner.isMe
      ? '<i class="icn icn-trophy icn-gold"></i> YOU GO FIRST!'
      : `<i class="icn icn-dice icn-gold"></i> ${(window.escapeHtml||(s=>s))(winner.name)} GOES FIRST!`;
  document.getElementById('frSub').textContent = '';
  const btn = document.getElementById('frBtn');
  btn.style.display = 'block';
  if(mpMode && roomRef) roomRef.child('firstRoll').remove();

  // Auto-start the game after a short delay so everyone can see the result.
  // The LET'S GO! button stays visible as a way to skip the wait.
  if(frAutoStartTimer) clearTimeout(frAutoStartTimer);
  frAutoStartTimer = setTimeout(() => {
    frAutoStartTimer = null;
    const ov = document.getElementById('firstRollOverlay');
    if(ov && ov.style.display !== 'none') closeFirstRoll();
  }, FR_AUTO_START_DELAY);
}

function closeFirstRoll() {
  if(frAutoStartTimer) { clearTimeout(frAutoStartTimer); frAutoStartTimer = null; }
  const ov = document.getElementById('firstRollOverlay');
  if(!ov || ov.style.display === 'none' || frClosing) return;
  frClosing = true;
  const winnerIsMe = firstRollPlayers.some(p => p.id === firstRollWinnerId && p.isMe);

  // In MP: any client closing the overlay broadcasts the winner so every
  // client starts together. Without this, only the host's press/auto-fire
  // set currentTurn — a non-host press did nothing and players got stuck.
  if(mpMode && roomRef && firstRollWinnerId && !frBroadcasted) {
    frBroadcasted = true;
    try { roomRef.update({ currentTurn: firstRollWinnerId }); } catch(e) {}
    // firstRollDone lets a client that rejoins mid-match know the roll-off
    // already happened (listenRoom re-shows the overlay while it's unset).
    // Written separately: the currentTurn update is rejected by the DB rules
    // for non-host clients, and a batched write would take the flag down with it.
    try { roomRef.child('firstRollDone').set(true).catch(function(){}); } catch(e) {}
  }

  ov.classList.add('closing');
  ov.classList.remove('open');

  if(mpMode && roomRef) {
    roomRef.child('firstRoll').off();
    if(frCurrentTurnListener) {
      roomRef.child('currentTurn').off('value', frCurrentTurnListener);
      frCurrentTurnListener = null;
    }
  }

  // Smoothly bring the player back to the dice roller before the turn starts.
  setTimeout(() => {
    smoothFocusDiceRoller();
  }, 250);

  setTimeout(() => {
    ov.style.display = 'none';
    ov.classList.remove('closing');
    frClosing = false;

    if(firstRollCallback) firstRollCallback(firstRollWinnerId);

    // Roll-off reward hook (Power-Up mode grants the winner a free Extra Roll).
    // Fire synchronously, before the bot's turn is scheduled by the callback
    // above, so a bot win can arm its bonus roll in time.
    if (typeof window.onFirstRollWinner === 'function') {
      const wp = firstRollPlayers.find(p => p.id === firstRollWinnerId);
      const winnerName = wp ? wp.name : '';
      try { window.onFirstRollWinner(firstRollWinnerId, winnerIsMe, winnerName); } catch(e) {}
    }

    // If the player won the opening roll, make the transition feel like a real turn start.
    if(winnerIsMe && typeof showYourTurnPop === 'function') {
      setTimeout(() => showYourTurnPop('ROLL THE DICE'), 350);
    }
  }, 900);
}

// Tear the roll-off overlay down WITHOUT broadcasting a winner or starting the
// game. Used when the match is cancelled out from under it (an opponent
// disconnected during who-goes-first) or when the player taps Leave. Plain
// closeFirstRoll() can't be reused here: it would broadcast currentTurn and
// kick off the game even though there's no valid opponent left.
function frForceHide() {
  if(frAutoStartTimer) { clearTimeout(frAutoStartTimer); frAutoStartTimer = null; }
  if(mpMode && roomRef) {
    try { roomRef.child('firstRoll').off(); } catch(e) {}
    if(frCurrentTurnListener) {
      try { roomRef.child('currentTurn').off('value', frCurrentTurnListener); } catch(e) {}
      frCurrentTurnListener = null;
    }
  }
  const ov = document.getElementById('firstRollOverlay');
  if(ov) {
    ov.classList.remove('open', 'closing');
    ov.style.display = 'none';
  }
  frClosing = false;
}
window.frForceHide = frForceHide;

// Manual escape from the roll-off. The disconnect sweep has a grace window, so
// without this a player could sit on "Waiting for … to roll…" with no way out.
function frLeaveGame() {
  frForceHide();
  if(typeof leaveGame === 'function') leaveGame();
}
window.frLeaveGame = frLeaveGame;

function smoothFocusDiceRoller() {
  const diceSection = document.querySelector('.dice-section');
  if(!diceSection) return;

  diceSection.scrollIntoView({ behavior: 'smooth', block: 'center' });
  diceSection.classList.remove('focus-transition');
  void diceSection.offsetWidth; // restart animation if needed
  diceSection.classList.add('focus-transition');

  setTimeout(() => {
    diceSection.classList.remove('focus-transition');
  }, 1600);
}

// ─── MULTIPLAYER REMATCH VOTING ──────────────────────────────────────
let rematchVoteRef = null;
let myRematchVote = null;

function startRematchVote() {
  // Push my vote request to Firebase
  if(!roomRef) return;
  myRematchVote = null;
  rematchVoteRef = roomRef.child('rematchVotes');
  // Clear old votes first
  rematchVoteRef.set({});
  // Listen for all votes
  rematchVoteRef.on('value', snap => {
    const votes = snap.val() || {};
    const playerCount = Object.keys(allPlayers).length;
    const yesVotes = Object.values(votes).filter(v=>v===true).length;
    const noVotes  = Object.values(votes).filter(v=>v===false).length;

    // Update vote bar UI
    const bar = document.getElementById('rematchVoteBar');
    bar.style.display = 'block';
    const rvbPlayers = document.getElementById('rvbPlayers');
    rvbPlayers.innerHTML = Object.entries(allPlayers).map(([id,p]) => {
      const vote = votes[id];
      const label = vote === true ? '<i class="icn icn-check"></i>' : vote === false ? '<i class="icn icn-close"></i>' : '…';
      const voted = vote !== undefined;
      return `<div class="rvb-player ${voted?'voted':''}">${p.name} ${label}</div>`;
    }).join('');

    // All voted yes → start rematch
    if(yesVotes === playerCount) {
      rematchVoteRef.off();
      rematchVoteRef.set({});
      bar.style.display = 'none';
      doMpRematch();
      return;
    }
    // Someone voted no → cancel
    if(noVotes > 0) {
      rematchVoteRef.off();
      rematchVoteRef.set({});
      bar.style.display = 'none';
      showToast('Rematch cancelled — returning to lobby');
      setTimeout(leaveGame, 1500);
    }
  });
}

function voteRematch(yes) {
  if(!rematchVoteRef || myRematchVote !== null) return;
  myRematchVote = yes;
  rematchVoteRef.child(playerId).set(yes);
  if(!yes) {
    // Immediately hide my buttons
    document.querySelectorAll('.rvb-btn').forEach(b => b.style.display='none');
  }
}

function doMpRematch() {
  const updates = { firstRollDone: null };
  Object.keys(allPlayers).forEach(id => {
    updates['players/' + id + '/scores'] = {};
    updates['players/' + id + '/megaYamBonus'] = null;
    updates['players/' + id + '/liveDice'] = null;
  });
  roomRef.update(updates);
  scores = {};
  rollsLeft = 3; rolled = false;
  dice = [0,0,0,0,0]; held = [false,false,false,false,false];
  renderDice(false);
  renderScores();
  document.getElementById('rollCount').textContent = 'Rolls: 0 / 3';
  showToast('Rematch! Rolling for who goes first…');
  // First roll
  const sortedPlayers = Object.entries(allPlayers)
    .sort((a,b) => a[1].joined - b[1].joined)
    .map(([id, p]) => ({ name: p.name, isMe: id === playerId, id, avatar: p.avatar || null }));
  setTimeout(() => {
    if(isHost) {
      showFirstRoll(sortedPlayers, function(winnerId) {
        roomRef.update({ currentTurn: winnerId });
      });
    } else {
      showFirstRoll(sortedPlayers, function() {});
    }
  }, 500);
}


// ─── PLAYER LEFT DETECTION ───────────────────────────────────────────
let plCountdownTimer = null;

function showPlayerLeftPopup(name, survivingCount) {
  // With ≥2 surviving players the match keeps going — show a non-blocking
  // toast instead of the "match cancelled" overlay. Only fall back to the
  // cancel countdown when we're down to a single player (no game possible).
  if (typeof survivingCount === 'number' && survivingCount >= 2) {
    if (typeof showToast === 'function') {
      showToast('<i class="icn icn-warn icn-gold"></i> ' + name + ' left — game continues');
    }
    return;
  }
  // The match is being cancelled (down to one player). If the who-goes-first
  // roll-off is still up it sits above this popup and keeps "waiting" on the
  // player who already left — tear it down so this cancel UI is visible and
  // actionable.
  frForceHide();
  document.getElementById('plMsg').textContent =
    `${name} has left the game. The match has been cancelled.`;
  document.getElementById('plCountdown').textContent = '10';
  const ov = document.getElementById('playerLeftOverlay');
  ov.style.display = 'flex';
  requestAnimationFrame(() => ov.classList.add('open'));

  let secs = 10;
  if(plCountdownTimer) clearInterval(plCountdownTimer);
  plCountdownTimer = setInterval(() => {
    secs--;
    const el = document.getElementById('plCountdown');
    if(el) el.textContent = secs;
    if(secs <= 0) {
      clearInterval(plCountdownTimer);
      plGoLobby();
    }
  }, 1000);
}

function plGoLobby() {
  clearInterval(plCountdownTimer);
  const ov = document.getElementById('playerLeftOverlay');
  ov.classList.remove('open');
  ov.style.display = 'none';
  leaveGame();
}

function plViewScores() {
  clearInterval(plCountdownTimer);
  const ov = document.getElementById('playerLeftOverlay');
  ov.classList.remove('open');
  ov.style.display = 'none';
  // Build a summary from current allPlayers scores
  const players = Object.entries(allPlayers).map(([id, p]) => {
    const sc = id === playerId ? scores : (p.scores || {});
    return { name: p.name, score: calcTotal(sc), isMe: id === playerId, scores: sc };
  }).sort((a,b) => b.score - a.score);
  saveGameToSession(players);
  sessionTab = 'game' + sessionGames.length;
  openSession();
}

// Init
renderScores();
