// More achievements: the newer modes, bot levels, online play, skill moments
// and long-term tiers. They join the ACHIEVEMENTS list from achievements.js
// and unlock through its checkAchievements(). Their extra counters live in
// their own storage key so the shared stats object keeps its shape.
(function () {
  'use strict';
  if (typeof ACHIEVEMENTS === 'undefined' || !Array.isArray(ACHIEVEMENTS)) return;

  var KEY = 'yamio_ach_more';
  var LOWER = ['threeKind', 'fourKind', 'fullHouse', 'smStraight', 'lgStraight', 'yum', 'chance'];
  var PUPS = (typeof POWERUPS !== 'undefined' && Array.isArray(POWERUPS)) ? POWERUPS.map(function (p) { return p.id; }) : [];

  function num(v) { v = Number(v); return isFinite(v) ? v : 0; }
  function more() { try { return JSON.parse(localStorage.getItem(KEY) || '{}') || {}; } catch (e) { return {}; } }
  function saveMore(m) { try { localStorage.setItem(KEY, JSON.stringify(m)); } catch (e) {} }
  function base() { try { return (typeof loadAchStats === 'function' ? loadAchStats() : {}) || {}; } catch (e) { return {}; } }
  function botWins(level) { try { return getBotLevelStats()[level].w | 0; } catch (e) { return 0; } }
  function pupsUsed() { var u = more().pupUsed || {}; return PUPS.filter(function (id) { return u[id]; }).length; }
  function check() { try { if (typeof checkAchievements === 'function') checkAchievements(); } catch (e) {} }

  // val() gives the current count, target the count that unlocks it. The
  // achievements screen uses both for the progress bar.
  var LIST = [
    // Modes
    { id: 'pup_win',     icon: 'icn-bolt',       name: 'Powered Up',     desc: 'Win a Power-Up game',                          target: 1,  label: 'wins',      val: function () { return num(more().pupWins); } },
    { id: 'pup_win5',    icon: 'icn-bolt',       name: 'Power Player',   desc: 'Win 5 Power-Up games',                         target: 5,  label: 'wins',      val: function () { return num(more().pupWins); } },
    { id: 'pup_all',     icon: 'icn-orb',        name: 'Full Toolkit',   desc: 'Use every power-up at least once',             target: Math.max(1, PUPS.length), label: 'power-ups', val: pupsUsed },
    { id: 'mega_win',    icon: 'icn-dice-stack', name: 'Mega Winner',    desc: 'Win a Mega Yam game',                          target: 1,  label: 'wins',      val: function () { return num(more().megaWins); } },
    { id: 'mega_win5',   icon: 'icn-dice-stack', name: 'Mega Master',    desc: 'Win 5 Mega Yam games',                         target: 5,  label: 'wins',      val: function () { return num(more().megaWins); } },
    // Bot levels
    { id: 'bot_easy',    icon: 'icn-bot',        name: 'Warm Up',        desc: 'Beat the Easy bot',                            target: 1,  label: 'wins',      val: function () { return botWins('easy'); } },
    { id: 'bot_normal',  icon: 'icn-bot',        name: 'Fair Fight',     desc: 'Beat the Normal bot',                          target: 1,  label: 'wins',      val: function () { return botWins('normal'); } },
    { id: 'bot_hard',    icon: 'icn-bot',        name: 'Giant Killer',   desc: 'Beat the Hard bot',                            target: 1,  label: 'wins',      val: function () { return botWins('hard'); } },
    { id: 'bot_hard5',   icon: 'icn-skull',      name: 'Bot Breaker',    desc: 'Beat the Hard bot 5 times',                    target: 5,  label: 'wins',      val: function () { return botWins('hard'); } },
    { id: 'bot_hard_s3', icon: 'icn-flame',      name: 'Untouchable',    desc: 'Beat the Hard bot 3 times in a row',           target: 3,  label: 'in a row',  val: function () { return num(more().hardStreakBest); } },
    // Online
    { id: 'online_win',  icon: 'icn-players',    name: 'Table Winner',   desc: 'Win an online match',                          target: 1,  label: 'wins',      val: function () { return num(more().onlineWins); } },
    { id: 'online_win10',icon: 'icn-players',    name: 'Regular',        desc: 'Win 10 online matches',                        target: 10, label: 'wins',      val: function () { return num(more().onlineWins); } },
    { id: 'online_win25',icon: 'icn-trophy',     name: 'Table Boss',     desc: 'Win 25 online matches',                        target: 25, label: 'wins',      val: function () { return num(more().onlineWins); } },
    { id: 'react_1',     icon: 'icn-react',      name: 'Say Hi',         desc: 'Send a reaction',                              target: 1,  label: 'sent',      val: function () { return num(more().reactions); } },
    { id: 'react_25',    icon: 'icn-react',      name: 'Chatterbox',     desc: 'Send 25 reactions',                            target: 25, label: 'sent',      val: function () { return num(more().reactions); } },
    // Skill moments
    { id: 'yum_first',   icon: 'icn-sparkle',    name: 'One Shot',       desc: 'Score a YAM on the first roll of a turn',      target: 1,  label: 'times',     val: function () { return num(more().firstRollYums); } },
    { id: 'full_set',    icon: 'icn-clipboard',  name: 'Full Set',       desc: 'Score a Full House and both straights in one game', target: 1, label: 'games', val: function () { return num(more().fullSets); } },
    { id: 'lower_all',   icon: 'icn-check',      name: 'Lower Master',   desc: 'Score points in all 7 lower categories in one game', target: 1, label: 'games', val: function () { return num(more().lowerAll); } },
    { id: 'comeback',    icon: 'icn-arrow-up',   name: 'Comeback',       desc: 'Win after trailing by 40 points or more',      target: 1,  label: 'wins',      val: function () { return num(more().comebacks); } },
    { id: 'blowout',     icon: 'icn-volcano',    name: 'Landslide',      desc: 'Win a game by 100 points or more',             target: 1,  label: 'wins',      val: function () { return num(more().blowouts); } },
    { id: 'score_350',   icon: 'icn-gem',        name: 'Sky High',       desc: 'Score 350+ points in a game',                  target: 350, label: 'best pts', val: function () { return num(base().highScore); } },
    { id: 'win_streak3', icon: 'icn-flame',      name: 'Hot Hand',       desc: 'Win 3 games in a row',                         target: 3,  label: 'in a row',  val: function () { return num(more().winStreakBest); } },
    { id: 'win_streak5', icon: 'icn-flame',      name: 'On a Tear',      desc: 'Win 5 games in a row',                         target: 5,  label: 'in a row',  val: function () { return num(more().winStreakBest); } },
    // Long-term
    { id: 'yum_x25',     icon: 'icn-star',       name: 'YAM Collector',  desc: 'Score YAM! 25 times',                          target: 25, label: 'YAMs',      val: function () { return num(base().yumCount); } },
    { id: 'yum_x50',     icon: 'icn-star',       name: 'YAM Legend',     desc: 'Score YAM! 50 times',                          target: 50, label: 'YAMs',      val: function () { return num(base().yumCount); } },
    { id: 'wins_10',     icon: 'icn-medal',      name: 'Winner',         desc: 'Win 10 games',                                 target: 10, label: 'wins',      val: function () { return num(base().gamesWon); } },
    { id: 'wins_25',     icon: 'icn-medal',      name: 'Champion',       desc: 'Win 25 games',                                 target: 25, label: 'wins',      val: function () { return num(base().gamesWon); } },
    { id: 'games_50',    icon: 'icn-flag',       name: 'Regular Roller', desc: 'Play 50 games',                                target: 50, label: 'games',     val: function () { return num(base().gamesPlayed); } },
    { id: 'games_100',   icon: 'icn-flag',       name: 'Centurion',      desc: 'Play 100 games',                               target: 100, label: 'games',    val: function () { return num(base().gamesPlayed); } },
    { id: 'games_250',   icon: 'icn-flag',       name: 'Lifer',          desc: 'Play 250 games',                               target: 250, label: 'games',    val: function () { return num(base().gamesPlayed); } },
    { id: 'days_3',      icon: 'icn-gift',       name: 'Back Again',     desc: 'Play 3 days in a row',                         target: 3,  label: 'days',      val: function () { return num(more().dayStreakBest); } },
    { id: 'days_7',      icon: 'icn-gift',       name: 'Full Week',      desc: 'Play 7 days in a row',                         target: 7,  label: 'days',      val: function () { return num(more().dayStreakBest); } },
    { id: 'days_30',     icon: 'icn-key',        name: 'Daily Habit',    desc: 'Play 30 days in a row',                        target: 30, label: 'days',      val: function () { return num(more().dayStreakBest); } }
  ];
  LIST.forEach(function (a) {
    a.check = function () { return a.val() >= a.target; };
    if (!ACHIEVEMENTS.some(function (x) { return x.id === a.id; })) ACHIEVEMENTS.push(a);
  });

  // ── tracking ────────────────────────────────────────────────────────
  var maxDeficit = 0;        // biggest gap behind the leader this game
  var lastPlayers = null;    // final standings handed to the game over screen

  function dayNumber(d) { return Math.floor((d.getTime() - d.getTimezoneOffset() * 60000) / 86400000); }

  function oppBest() {
    try {
      if (typeof botMode !== 'undefined' && botMode) return calcTotal(botScores || {});
      if (typeof mpMode !== 'undefined' && mpMode && typeof allPlayers === 'object' && allPlayers) {
        var best = 0;
        Object.keys(allPlayers).forEach(function (id) {
          if (id === playerId) return;
          best = Math.max(best, calcTotal((allPlayers[id] && allPlayers[id].scores) || {}));
        });
        return best;
      }
    } catch (e) {}
    return 0;
  }

  // Each score: a first-roll YAM, and how far behind the player has been.
  if (typeof confirmScore === 'function') {
    var origConfirm = confirmScore;
    confirmScore = function () {
      var catId = (typeof activeModal !== 'undefined') ? activeModal : null;
      var had = catId ? scores.hasOwnProperty(catId) : true;
      var rolls = (typeof rollsLeft !== 'undefined') ? rollsLeft : -1;
      var plain = !(typeof powerupMode !== 'undefined' && powerupMode);
      var r = origConfirm.apply(this, arguments);
      // Online the score lands when the server answers, so wait for it.
      var tries = 0;
      (function look() {
        try {
          if (!catId || had) return;
          if (!scores.hasOwnProperty(catId)) { if (++tries <= 40) setTimeout(look, 250); return; }
          if (Object.keys(scores).length <= 1) maxDeficit = 0;
          maxDeficit = Math.max(maxDeficit, oppBest() - calcTotal(scores));
          // A YAM is worth 30 in Classic and 50 in Mega Yam: any YAM counts.
          if (catId === 'yum' && scores.yum > 0 && rolls === 2 && plain) {
            var m = more(); m.firstRollYums = num(m.firstRollYums) + 1; saveMore(m); check();
          }
        } catch (e) {}
      })();
      return r;
    };
  }

  if (typeof showGameOver === 'function') {
    var origOver = showGameOver;
    showGameOver = function (players) {
      lastPlayers = Array.isArray(players) ? players : null;
      return origOver.apply(this, arguments);
    };
  }

  // End of a game: update the counters, then let the original tally and check.
  if (typeof achOnGameEnd === 'function') {
    var origEnd = achOnGameEnd;
    achOnGameEnd = function (myScores, iWon, isBotGame) {
      try {
        var m = more(), s = myScores || {};
        var quick = !!window.__yumQuickMatch;
        var online = (typeof mpMode !== 'undefined' && mpMode) || (isBotGame && quick);

        if (iWon) {
          if (typeof powerupMode !== 'undefined' && powerupMode) m.pupWins = num(m.pupWins) + 1;
          if (window.megaYamMode) m.megaWins = num(m.megaWins) + 1;
          if (online) m.onlineWins = num(m.onlineWins) + 1;
          if (maxDeficit >= 40) m.comebacks = num(m.comebacks) + 1;
          var me = lastPlayers && lastPlayers.filter(function (p) { return p.isMe; })[0];
          var others = lastPlayers ? lastPlayers.filter(function (p) { return !p.isMe; }) : [];
          if (me && others.length) {
            var top = Math.max.apply(null, others.map(function (p) { return num(p.score); }));
            if (num(me.score) - top >= 100) m.blowouts = num(m.blowouts) + 1;
          }
        }
        m.winStreak = iWon ? num(m.winStreak) + 1 : 0;
        m.winStreakBest = Math.max(num(m.winStreakBest), m.winStreak);

        if (isBotGame && !quick && typeof botLevelNow === 'function' && botLevelNow() === 'hard') {
          m.hardStreak = iWon ? num(m.hardStreak) + 1 : 0;
          m.hardStreakBest = Math.max(num(m.hardStreakBest), m.hardStreak);
        }

        if (s.fullHouse > 0 && s.smStraight > 0 && s.lgStraight > 0) m.fullSets = num(m.fullSets) + 1;
        if (LOWER.every(function (id) { return s[id] > 0; })) m.lowerAll = num(m.lowerAll) + 1;

        var today = dayNumber(new Date());
        if (m.lastDay !== today) {
          m.dayStreak = (m.lastDay === today - 1) ? num(m.dayStreak) + 1 : 1;
          m.lastDay = today;
        }
        m.dayStreakBest = Math.max(num(m.dayStreakBest), num(m.dayStreak));

        saveMore(m);
      } catch (e) {}
      maxDeficit = 0;
      return origEnd.apply(this, arguments);
    };
  }

  // A power-up the player spent.
  if (typeof consumePowerup === 'function') {
    var origConsume = consumePowerup;
    consumePowerup = function (id) {
      try {
        if (PUPS.indexOf(id) >= 0) {
          var m = more(); m.pupUsed = m.pupUsed || {};
          if (!m.pupUsed[id]) { m.pupUsed[id] = 1; saveMore(m); setTimeout(check, 0); }
        }
      } catch (e) {}
      return origConsume.apply(this, arguments);
    };
  }

  // A reaction sent in an online or quick match.
  if (typeof sendReaction === 'function') {
    var origSend = sendReaction;
    var wrapped = function () {
      try {
        var live = (typeof roomRef !== 'undefined' && roomRef) ||
                   (typeof botMode !== 'undefined' && botMode && window.__yumQuickMatch);
        if (live) { var m = more(); m.reactions = num(m.reactions) + 1; saveMore(m); setTimeout(check, 0); }
      } catch (e) {}
      return origSend.apply(this, arguments);
    };
    if (origSend.__qmSocial) wrapped.__qmSocial = true;
    sendReaction = wrapped;
  }

  // Players who already have the counts get their badges on the next load.
  window.addEventListener('load', function () { setTimeout(check, 3500); });
})();
