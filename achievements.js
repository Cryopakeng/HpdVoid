/* Void Games achievements. Stored in localStorage key "ach_v1", which sync.js saves to the account.
   Every game page gets the playtime achievements automatically; some games add their own with VGAch.unlock(). */
(function () {
  'use strict';
  if (window.VGAch) return;
  var KEY = 'ach_v1';
  var NAMES = {
    'void-adventure': "Void's Adventure", 'void-brawl': 'Void Brawl', 'void-brawl-2': 'Void Brawl 2', 'void-brawl-universe': 'Void Brawl Universe',
    'void-brawl-universe-hd': 'Void Brawl Universe HD', 'void-brawl-tournament': 'Void Brawl Tournament', 'void-city': 'Void City', 'void-front': 'Void Front',
    'void-front-1916': 'Void Front 1916', 'void-front-3': 'Void Front 3', 'void-front-nuclear-war': 'Void Front: Nuclear War', 'void-raider': 'Void Raider',
    'void-soccer': 'Void Soccer', 'void-ops-arena': 'Void Ops Arena', 'voidborn': 'Voidborn', 'gate-rush': 'Gate Rush', 'hide-and-seek': 'Hide & Seek',
    'jujutsu-rpg': 'Jujutsu RPG', 'tokyo-jujutsu-adventure': 'Tokyo Jujutsu Adventure', 'shadow-warden': 'Shadow Warden', 'sonic-run': 'Sonic Run',
    'dodger-2d': 'Dodger 2D', 'battle-front-story-mode': 'Battle Front: Story Mode', 'battle-front-worldwide-warfare': 'Battle Front: Worldwide Warfare'
  };
  var GEN = [
    ['play', 'First Steps', 'Open the game for the first time.', function (s) { return s.s >= 1 }],
    ['sessions5', 'Regular', 'Play 5 separate sessions.', function (s) { return s.s >= 5 }],
    ['time30', 'Getting Hooked', 'Play for 30 minutes in total.', function (s) { return s.t >= 1800 }],
    ['time120', 'Dedicated', 'Play for 2 hours in total.', function (s) { return s.t >= 7200 }],
    ['time600', 'Veteran', 'Play for 10 hours in total.', function (s) { return s.t >= 36000 }]
  ];
  var DEFS = {
    'void-ops-arena': [
      ['first_kill', 'First Blood', 'Get your first kill.'],
      ['kills100', 'Centurion', 'Reach 100 lifetime kills.'],
      ['kills1000', 'Warlord', 'Reach 1,000 lifetime kills.'],
      ['streak5', 'On a Roll', 'Reach a 5 kill streak.'],
      ['streak7', 'Unstoppable', 'Reach a 7 kill streak.'],
      ['knife', 'Up Close', 'Kill someone with the knife.'],
      ['nade', 'Fire in the Hole', 'Kill someone with a grenade.'],
      ['win_tdm', 'Team Player', 'Win a Team Deathmatch.'],
      ['win_ffa', 'Lone Wolf', 'Win a Free For All.'],
      ['win_gg', 'Gun Master', 'Finish the Gun Game ladder.'],
      ['win_sv', 'Last Stand', 'Win a Survival match.'],
      ['win_br', 'Winner Winner', 'Win a Battle Royale.'],
      ['br_top3', 'Podium', 'Finish in the top 3 of a Battle Royale.'],
      ['flawless', 'Flawless', 'Win a match without dying.'],
      ['laptop', 'Hacker', 'Pick up a laptop and send a bomb or sabotage.'],
      ['online_win', 'Online Champion', 'Win an online match.'],
      ['jetpack', 'Sky Rider', 'Ride the jetpack on Air Force.'],
      ['rocket', 'Rocket Man', 'Climb the ladder and take the rocket launcher.'],
      ['air_win', 'Air Supremacy', 'Win on Air Force.'],
      ['fall', 'Gravity Wins', 'Fall off the Air Force helicopter.'],
      ['swim', 'Sea Legs', 'Climb aboard a boat on Navy.'],
      ['dive', 'Deep Diver', 'Dive 10 metres deep on Navy.'],
      ['sub', 'Silent Service', 'Enter a submarine.'],
      ['navy_win', 'Admiral', 'Win on Navy.'],
      ['salute', 'Salute', 'Reach Generale of the Army III.'],
      ['electrified', 'Electrified', 'Get 100 kills with an energy weapon.'],
      ['whitedeath', 'White Death', 'Get 500 kills with sniper weapons.'],
      ['wallshot', 'Random Guess', 'Shoot an enemy through a wall without a wall-piercing weapon.'],
      ['max1', 'Maxed Out', 'Reach MAX rank.'],
      ['max10', 'Beyond Max', 'Reach MAX 10.'],
      ['max50', 'Legend of the Void', 'Reach MAX 50.'],
      ['max100', 'Void Eternal', 'Reach MAX 100.']
    ]
  };
  var game = (location.pathname.match(/\/games\/([^\/]+)\//) || [])[1] || '';
  function load() { try { return JSON.parse(localStorage.getItem(KEY) || '{}') || {} } catch (e) { return {} } }
  function save(o) { try { localStorage.setItem(KEY, JSON.stringify(o)) } catch (e) {} }
  function defs(g) { return GEN.map(function (d) { return [d[0], d[1], d[2]] }).concat(DEFS[g] || []) }
  function toast(t, d) {
    try {
      var el = document.createElement('div');
      el.setAttribute('role', 'status');
      el.style.cssText = 'position:fixed;left:50%;top:14px;transform:translateX(-50%);z-index:2147483000;background:#1b0f33;color:#fff;border:2px solid #ffd84d;border-radius:12px;padding:10px 16px;font:14px system-ui,Arial,sans-serif;box-shadow:0 8px 30px #0008;pointer-events:none;text-align:center;max-width:90vw';
      el.innerHTML = '<b style="color:#ffd84d">&#127942; Achievement unlocked</b><br><b></b> <span style="opacity:.75"></span>';
      el.children[2].textContent = t; el.children[3].textContent = d || '';
      (document.body || document.documentElement).appendChild(el);
      setTimeout(function () { el.remove() }, 4500);
    } catch (e) {}
  }
  function unlock(g, id) {
    var o = load(); o.a = o.a || {}; o.a[g] = o.a[g] || {};
    if (o.a[g][id]) return false;
    var d = defs(g).filter(function (x) { return x[0] === id })[0];
    if (!d) return false;
    o.a[g][id] = Date.now(); save(o); toast(d[1], d[2]);
    return true;
  }
  function track(add) {
    if (!game) return;
    var o = load(); o.p = o.p || {}; var s = o.p[game] = o.p[game] || { s: 0, t: 0 };
    if (add === 'session') s.s++; else s.t += add;
    save(o);
    GEN.forEach(function (d) { if (d[3](s)) unlock(game, d[0]) });
  }
  window.VGAch = {
    names: NAMES, defs: defs, load: load,
    unlock: function (id, g) { return unlock(g || game, id) }
  };
  if (game) {
    track('session');
    setInterval(function () { if (document.visibilityState !== 'hidden') track(30) }, 30000);
  }
})();
