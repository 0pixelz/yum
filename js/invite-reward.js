// ─── INVITE A FRIEND, BOTH GET CREDITS ──────────────────────────────────────
// The friend link (https://yamio.io/?friend=<uid>) doubles as an invite. When
// a NEW player arrives through it (or types the friend code) and signs in,
// the claimInviteReward Cloud Function credits both players. All the rules
// (new account, once per player, cap per inviter) live on the server; this
// file only remembers who invited us and asks at the right moment.
(function () {
  'use strict';

  var REWARD = 25, MAX_REWARDED = 20;
  var K_FROM = 'yamio_invite_from', K_DONE = 'yamio_invite_done', K_NUDGE = 'yamio_invite_nudged';

  function get(k) { try { return localStorage.getItem(k) || ''; } catch (e) { return ''; } }
  function put(k, v) { try { localStorage.setItem(k, v); } catch (e) {} }
  function drop(k) { try { localStorage.removeItem(k); } catch (e) {} }
  function toast(msg) { try { if (typeof window.showToast === 'function') window.showToast(msg); } catch (e) {} }
  function okCode(c) { return typeof c === 'string' && /^[A-Za-z0-9:_-]{6,64}$/.test(c); }

  function user() {
    try { return window.firebase && firebase.auth ? firebase.auth().currentUser : null; } catch (e) { return null; }
  }

  // Remember who invited us. First inviter wins; ignored once a claim settled.
  function setInviter(code) {
    code = String(code || '').trim();
    if (!okCode(code) || get(K_DONE) || get(K_FROM)) return;
    put(K_FROM, code);
    tryClaim();
  }

  var busy = false;
  function tryClaim() {
    var from = get(K_FROM);
    if (busy || !from || get(K_DONE)) return;
    var u = user();
    if (!u) return;
    if (u.uid === from) { drop(K_FROM); return; }
    if (u.isAnonymous) {
      if (!get(K_NUDGE)) {
        put(K_NUDGE, '1');
        setTimeout(function () {
          toast('<i class="icn icn-gift"></i> Sign in to claim ' + REWARD + ' free credits from your friend’s invite');
        }, 1800);
      }
      return;
    }
    if (!window.YumCloud || typeof window.YumCloud.claimInviteReward !== 'function') return;
    busy = true;
    window.YumCloud.claimInviteReward({ inviterUid: from }).then(function (res) {
      put(K_DONE, '1'); drop(K_FROM);
      toast('<i class="icn icn-gift"></i> +' + ((res && res.reward) || REWARD) + ' credits! A welcome gift for joining through your friend’s invite');
      if (typeof window.hydrateYumCreditsFromFirebase === 'function') window.hydrateYumCreditsFromFirebase();
    }).catch(function (err) {
      var code = String((err && err.code) || '');
      // The server said no for good (not new, already claimed, bad code):
      // stop asking. Network or sign-in problems keep the invite for later.
      if (/failed-precondition|invalid-argument/.test(code)) { put(K_DONE, '1'); drop(K_FROM); }
      // A mistyped code: forget it, so a correct one can still be used.
      else if (/not-found/.test(code)) drop(K_FROM);
    }).then(function () { busy = false; });
  }

  // ── Invite card under the friend code in the Friends panel ────────────────────────────
  function card() {
    var body = document.querySelector('#friendsDrawer .fr-body');
    if (!body || document.getElementById('frInviteCard')) return;
    var el = document.createElement('div');
    el.id = 'frInviteCard';
    el.className = 'fr-invite-card';
    el.innerHTML =
      '<div class="fr-ic-coin"><i class="icn icn-gift"></i></div>' +
      '<div class="fr-ic-text"><b>Invite a friend, you both get ' + REWARD + ' credits</b>' +
      '<small id="frInviteCount">They join with your link and sign in</small></div>' +
      '<button class="fr-ic-btn" type="button">INVITE</button>';
    el.querySelector('.fr-ic-btn').onclick = function () {
      if (window.YumFriends && window.YumFriends.shareLink) window.YumFriends.shareLink();
    };
    var box = body.querySelector('.fr-mycode-box');
    if (box && box.nextSibling) body.insertBefore(el, box.nextSibling); else body.appendChild(el);
  }

  function refreshCount() {
    var u = user(), out = document.getElementById('frInviteCount');
    if (!u || !out || !window.db) return;
    window.db.ref('users/' + u.uid + '/referrals/count').once('value').then(function (s) {
      var n = Number(s.val()) || 0;
      if (n > 0) out.textContent = n + ' of ' + MAX_REWARDED + ' invites rewarded';
    }).catch(function () {});
  }

  function init() {
    try {
      var code = new URLSearchParams(window.location.search).get('friend');
      if (code) setInviter(code);
    } catch (e) {}
    card();
    var tries = 0, t = setInterval(function () {
      card();
      if (document.getElementById('frInviteCard') || ++tries > 20) clearInterval(t);
    }, 500);
    document.addEventListener('click', function (e) {
      if (e.target.closest && e.target.closest('#friendsMenuBtn, #friendsHdrBtn')) setTimeout(refreshCount, 300);
    });
    // Claim as soon as a real account is signed in.
    var hooked = false, h = setInterval(function () {
      if (hooked || !(window.firebase && firebase.auth)) return;
      hooked = true; clearInterval(h);
      try { firebase.auth().onAuthStateChanged(function () { setTimeout(tryClaim, 1200); }); } catch (e) {}
    }, 600);
  }

  window.YamioInvite = { setInviter: setInviter, tryClaim: tryClaim, reward: REWARD };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
