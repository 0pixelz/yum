// Main-menu layout (see css/menu-layout.css).
// Rebuilds the lobby as: account strip → hero "play online" card → mode cards →
// friends-room strip → shortcuts. Presentation only: every action calls the
// same global function the old buttons call, and the existing inputs
// (#playerName, #joinCode) and sign-in bar (#profileLoginBar) are moved, not
// replaced, so the scripts that look them up by id keep working. The old
// buttons stay in the DOM, hidden.
(function () {
  if (window.__mnInit) return;
  window.__mnInit = true;

  var IC = {
    friends: '<svg viewBox="0 0 24 24"><circle cx="9" cy="8" r="3.5"/><path d="M2 20c0-4 3-6 7-6s7 2 7 6z"/><circle cx="17.5" cy="9" r="2.6"/><path d="M17 14c3 0 5 1.6 5 5h-4.5"/></svg>',
    bot: '<svg viewBox="0 0 24 24"><rect x="4" y="8" width="16" height="11" rx="3"/><circle cx="9" cy="13.5" r="1.6" fill="#141a2e"/><circle cx="15" cy="13.5" r="1.6" fill="#141a2e"/><rect x="11" y="3" width="2" height="5"/></svg>',
    planet: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="6"/><ellipse cx="12" cy="12" rx="11" ry="3.4" fill="none" stroke="currentColor" stroke-width="1.6" transform="rotate(-20 12 12)"/></svg>',
    trophy: '<svg viewBox="0 0 24 24"><path d="M7 3h10v5a5 5 0 01-10 0zM4 4h3v3a3 3 0 01-3-3zm16 0h-3v3a3 3 0 003-3zM10 14h4v4h3v2H7v-2h3z"/></svg>',
    bag: '<svg viewBox="0 0 24 24"><path d="M5 8h14l-1 13H6zM9 8V6a3 3 0 016 0v2" fill="none" stroke="currentColor" stroke-width="2"/></svg>',
    help: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="10" fill="none" stroke="currentColor" stroke-width="2"/><path d="M9.2 9.3a2.9 2.9 0 115 2c-.9.9-2.2 1.4-2.2 3" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/><circle cx="12" cy="17.6" r="1.2"/></svg>'
  };
  var PIPS = { 1: [5], 2: [3, 7], 3: [3, 5, 7], 4: [1, 3, 7, 9], 5: [1, 3, 5, 7, 9], 6: [1, 3, 4, 6, 7, 9] };

  function byId(id) { return document.getElementById(id); }
  function el(tag, cls, html) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (html != null) e.innerHTML = html;
    return e;
  }
  function dieHtml(v, rot, lift) {
    var cells = '';
    for (var i = 1; i <= 9; i++) cells += '<i' + (PIPS[v].indexOf(i) !== -1 ? ' class="p"' : '') + '></i>';
    return '<span class="mn-die" style="transform:rotate(' + rot + 'deg) translateY(' + lift + 'px)">' + cells + '</span>';
  }
  // Call a global game function by name (they are attached at different times).
  function call(name) {
    return function () {
      var fn = window[name];
      if (typeof fn !== 'function') { try { fn = (0, eval)(name); } catch (e) { fn = null; } }
      if (typeof fn === 'function') fn();
    };
  }
  function btn(cls, html, handler) {
    var b = el('button', cls, html);
    b.type = 'button';
    b.addEventListener('click', handler);
    return b;
  }

  var account = null, accLabel = null;

  function build() {
    var ov = byId('lobbyOverlay'), name = byId('playerName'), bar = byId('profileLoginBar');
    var legal = ov && ov.querySelector('.lobby-legal');
    if (!ov || !name || !bar || !legal) return false;
    if (byId('mnAccount')) return true;
    var host = legal.parentNode;               // the auto-fit wrapper (or the overlay)
    var codeWrap = ov.querySelector('.room-code-input-wrap');
    var err = byId('lobbyErr');

    // Account strip: name field + one Sign-in button that reveals the sign-in choices.
    account = el('div', 'mn-card mn-account');
    account.id = 'mnAccount';
    var row = el('div', 'mn-acc-row');
    var main = el('div', 'mn-acc-main');
    accLabel = el('div', 'mn-acc-label', 'PLAYING AS GUEST');
    main.appendChild(accLabel);
    main.appendChild(name);
    row.appendChild(main);
    row.appendChild(btn('mn-sign-btn', 'SIGN IN', openSignIn));
    account.appendChild(row);
    account.appendChild(bar);

    // Hero: the main action.
    var hero = el('div', 'mn-hero');
    hero.innerHTML =
      '<div class="mn-tray"><div class="mn-felt">' +
        dieHtml(5, -12, 0) + dieHtml(5, 8, -6) + dieHtml(5, -4, 0) + dieHtml(5, 14, -5) + dieHtml(5, -9, 0) +
      '</div></div>' +
      '<div class="mn-hero-title">PLAY ONLINE</div>' +
      '<div class="mn-hero-sub">Find a 1v1 match in seconds</div>';
    hero.appendChild(btn('mn-cta', 'FIND MATCH', call('openFindMatchModeChoice')));

    // Mode cards.
    var modes = el('div', 'mn-row2');
    modes.appendChild(btn('mn-card mn-mode mn-mode-bot',
      '<span class="mn-ico">' + IC.bot + '</span><span class="mn-t">VS BOT</span><span class="mn-s">Classic · Power-Up · Mega Yam</span>',
      call('openBotModeChoice')));
    modes.appendChild(btn('mn-card mn-mode mn-mode-world',
      '<span class="mn-ico">' + IC.planet + '</span><span class="mn-t">YAM WORLD</span><span class="mn-s">Solo adventure</span>',
      call('openYamWorld')));

    // Friends room: create, or enter a code and join.
    var friends = el('div', 'mn-card mn-friends');
    friends.appendChild(el('div', 'mn-fh', IC.friends + '<span>PLAY WITH FRIENDS</span>'));
    var fr = el('div', 'mn-fr');
    fr.appendChild(btn('mn-fbtn mn-solid', 'CREATE ROOM', call('createGame')));
    if (codeWrap) fr.appendChild(codeWrap);
    fr.appendChild(btn('mn-fbtn', 'JOIN', call('joinGame')));
    friends.appendChild(fr);

    // Shortcuts.
    var tabs = el('div', 'mn-tabs');
    tabs.appendChild(btn('mn-tab', IC.trophy + '<span>Awards</span>', call('openAchievements')));
    tabs.appendChild(btn('mn-tab', IC.bag + '<span>Store</span>', function () {
      var signed = account.classList.contains('mn-signed');
      if (signed && typeof window.openRewardsHub === 'function') window.openRewardsHub();
      else if (typeof window.openSkinStore === 'function') window.openSkinStore();
      else if (typeof window.openRewardsHub === 'function') window.openRewardsHub();
    }));
    tabs.appendChild(btn('mn-tab', IC.help + '<span>How to play</span>', call('openHowToPlay')));

    var frag = document.createDocumentFragment();
    frag.appendChild(account);
    if (err) frag.appendChild(err);
    frag.appendChild(hero);
    frag.appendChild(modes);
    frag.appendChild(friends);
    frag.appendChild(tabs);
    host.insertBefore(frag, legal);
    ov.classList.add('mn-on');
    sync();
    return true;
  }

  // Sign-in choices open as a small popup over the menu, so the menu itself
  // never grows. The real sign-in bar is moved into the popup while it is open.
  var signPop = null, signBox = null;
  function openSignIn() {
    var bar = byId('profileLoginBar');
    if (!bar) return;
    if (!signPop) {
      signPop = el('div', 'mn-sign-pop');
      signPop.id = 'mnSignPop';
      signBox = el('div', 'mn-sign-box');
      signBox.setAttribute('role', 'dialog');
      signBox.setAttribute('aria-label', 'Sign in');
      signBox.appendChild(btn('mn-sign-x', '\u2715', closeSignIn));
      signBox.appendChild(el('div', 'mn-sign-title', 'SIGN IN'));
      signBox.appendChild(el('div', 'mn-sign-sub', 'Save your progress, skins and credits'));
      signPop.appendChild(signBox);
      signPop.addEventListener('click', function (e) {
        if (e.target === signPop) { closeSignIn(); return; }
        // Picking a way to sign in hands over to that flow; get out of its way.
        if (e.target.closest && e.target.closest('#profileLoginBar button')) setTimeout(closeSignIn, 0);
      });
      document.body.appendChild(signPop);
    }
    signBox.appendChild(bar);
    signPop.classList.add('mn-open');
  }
  function closeSignIn() {
    if (!signPop || !signPop.classList.contains('mn-open')) return;
    signPop.classList.remove('mn-open');
    var bar = byId('profileLoginBar');
    if (bar && account) account.appendChild(bar);
  }

  function sync() {
    if (!account) return;
    var bar = byId('profileLoginBar');
    // Another script may re-create the bar next to the name field; keep it in the strip.
    var popOpen = !!(signPop && signPop.classList.contains('mn-open'));
    var home = popOpen ? signBox : account;
    if (bar && bar.parentNode !== home) home.appendChild(bar);
    var signed = !!(bar && bar.querySelector('button[onclick*="signOutProfile"]'));
    account.classList.toggle('mn-signed', signed);
    if (signed && popOpen) closeSignIn();
    var label = 'PLAYING AS GUEST';
    if (signed) {
      // Compact strip: the account name moves up into the label.
      var who = bar.querySelector(':scope > div span');
      who = who ? who.textContent.trim() : '';
      label = 'SIGNED IN' + (who ? ' \u00b7 ' + who : '');
    }
    if (accLabel.textContent !== label) accLabel.textContent = label;
  }

  function init() {
    var tries = 0;
    var iv = setInterval(function () {
      // Wait for the auto-fit wrapper and the sign-in bar; give up quietly after ~10s
      // (the old menu then simply stays as it was).
      var ov = byId('lobbyOverlay');
      var ready = ov && (ov.querySelector('.lobby-fit-wrap') || tries > 10);
      if ((ready && build()) || ++tries > 50) {
        clearInterval(iv);
        if (account) setInterval(sync, 700);
      }
    }, 200);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
