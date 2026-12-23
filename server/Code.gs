/**
 * Ойын кеші · Онлайн — «Испорченный телефон» и «Рисовалка» без телевизора.
 * Каждый играет со своего телефона по одной ссылке. Google Apps Script, веб-приложение.
 * Разработчик: Аристанов Саламат.
 *
 * Хранение — CacheService (живёт 6 часов, на один вечер хватает). Телефоны раз в ~1.2 с спрашивают «что нового».
 */

var TTL = 21600;            // 6 часов
var MAX_PLAYERS = 12;
var AWAY_MS = 25000;        // нет ответа 25 с — игрок «отошёл»

/* ---------------- веб-страница ---------------- */
function doGet(e) {
  var t = HtmlService.createTemplateFromFile('Index');
  t.room = (e && e.parameter && e.parameter.room) ? String(e.parameter.room).replace(/\D/g, '').slice(0, 4) : '';
  t.url = ScriptApp.getService().getUrl();
  return t.evaluate()
    .setTitle('Ойын кеші · Онлайн')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no')
    .addMetaTag('mobile-web-app-capable', 'yes')
    .addMetaTag('apple-mobile-web-app-capable', 'yes')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

/* ---------------- API для страницы на GitHub Pages (fetch, JSON) ---------------- */
function apiFns_() { return { apiCreate: apiCreate, apiJoin: apiJoin, apiPoll: apiPoll, apiImg: apiImg, apiLive: apiLive, apiAct: apiAct, apiDraft: apiDraft, apiSig: apiSig, apiReact: apiReact, apiRooms: apiRooms }; }
function doPost(e) {
  var out;
  try {
    var q = JSON.parse(e.postData.contents || '{}');
    var F = apiFns_(); if (!F[q.fn]) throw new Error('bad fn');
    out = { res: F[q.fn].apply(null, q.args || []) };
  } catch (err) { out = { err: String(err && err.message || err) }; }
  return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
}

/* ---------------- хранилище ---------------- */
function C_() { return CacheService.getScriptCache(); }
function rk_(code) { return 'room:' + code; }
function load_(code) { var s = C_().get(rk_(code)); return s ? JSON.parse(s) : null; }
function save_(r) { r.v = (r.v || 0) + 1; C_().put(rk_(r.code), JSON.stringify(r), TTL); try { indexRoom_(r); } catch (e) {} return r; }
function withLock_(fn) {
  var lock = LockService.getScriptLock();
  lock.waitLock(8000);
  try { return fn(); } finally { lock.releaseLock(); }
}
function now_() { return Date.now(); }
function uid_() { return Utilities.getUuid().replace(/-/g, '').slice(0, 10); }
var COLORS = ['#ff6b6b', '#4dabf7', '#51cf66', '#ffd43b', '#cc5de8', '#ff922b', '#20c997', '#f06595', '#748ffc', '#a9e34b', '#e8590c', '#15aabf'];

function seen_(code, pid) { C_().put('seen:' + code + ':' + pid, String(now_()), TTL); }
function seenMap_(r) {
  var keys = r.players.map(function (p) { return 'seen:' + r.code + ':' + p.id; });
  var m = C_().getAll(keys), out = {};
  r.players.forEach(function (p) { out[p.id] = Number(m['seen:' + r.code + ':' + p.id] || 0); });
  return out;
}
function here_(r, seen) { var t = now_(); return r.players.filter(function (p) { return t - (seen[p.id] || 0) < AWAY_MS; }); }
function pl_(r, id) { for (var i = 0; i < r.players.length; i++) if (r.players[i].id === id) return r.players[i]; return null; }
function add_(r, id, n) { var p = pl_(r, id); if (p) p.score = (p.score || 0) + n; }

/* ---------------- комнаты ---------------- */
var AVATARS = ['🐱', '🐶', '🦊', '🐼', '🐨', '🐯', '🦁', '🐸', '🐵', '🐧', '🦉', '🐙', '🦄', '🐲', '🐢', '🐬', '🦈', '🐝', '🦋', '🐞', '🐴', '🐫', '🦅', '🐺',
  '😎', '🤠', '🥸', '🤓', '👽', '🤖', '👻', '🎃', '🍕', '🍔', '🍩', '🌮', '🍉', '🚀', '⚽', '🎸', '🎮', '👑', '🔥', '⭐'];
// аватар-человечек: 'p' + 6 цифр (кожа, причёска, цвет волос, борода, очки, одежда)
function cleanAv_(a) { a = String(a || ''); if (/^p\d{6}$/.test(a)) return a; var r = function (n) { return Math.floor(Math.random() * n); }; return 'p' + r(6) + r(9) + r(7) + '00' + r(8); }
function apiCreate(name, lang, av) {
  return withLock_(function () {
    var code;
    for (var i = 0; i < 40; i++) { code = String(1000 + Math.floor(Math.random() * 9000)); if (!C_().get(rk_(code))) break; }
    var pid = uid_();
    var r = { code: code, v: 0, owner: pid, lang: lang === 'kk' ? 'kk' : 'ru', players: [], game: null, phase: 'lobby', opts: {}, g: null, created: now_(), open: true, ev: {}, evN: 0, evLog: [] };
    r.players.push({ id: pid, name: cleanName_(name), color: COLORS[0], score: 0, av: cleanAv_(av) });
    save_(r); seen_(code, pid);
    return { code: code, pid: pid };
  });
}

function apiJoin(code, name, pid, av, pass) {
  code = String(code || '').replace(/\D/g, '');
  return withLock_(function () {
    var r = load_(code);
    if (!r) return { err: 'noroom' };
    var p = pid ? pl_(r, pid) : null;
    if (name && nameTaken_(r, cleanName_(name), pid)) return { err: 'nametaken' };
    if (p) { if (name) p.name = cleanName_(name); if (av) p.av = cleanAv_(av); p.left = false; save_(r); seen_(code, p.id); return { code: code, pid: p.id }; }
    if (r.pass && String(pass || '').trim() !== r.pass) return { err: pass ? 'badpass' : 'needpass' };
    if (r.open === false) return { err: 'closed' };
    if (r.players.length >= MAX_PLAYERS) return { err: 'full' };
    var id = uid_(), used = r.players.map(function (x) { return x.color; }), col = COLORS.filter(function (c) { return used.indexOf(c) < 0; })[0] || COLORS[r.players.length % COLORS.length];
    r.players.push({ id: id, name: cleanName_(name), color: col, score: 0, av: cleanAv_(av), late: r.phase !== 'lobby' });
    save_(r); seen_(code, id);
    return { code: code, pid: id };
  });
}

function nameTaken_(r, n, exceptId) { var k = String(n).toLowerCase().replace(/\s+/g, ' ').trim(); return r.players.some(function (x) { return x.id !== exceptId && String(x.name).toLowerCase().replace(/\s+/g, ' ').trim() === k; }); }
function cleanName_(n) { n = String(n || '').replace(/[<>]/g, '').trim().slice(0, 16); return n || ('Игрок ' + Math.floor(Math.random() * 90 + 10)); }

/* Список открытых комнат — чтобы несколько компаний играли параллельно и находили свою комнату. */
function indexRoom_(r) {
  var raw = C_().get('rooms'), idx = raw ? JSON.parse(raw) : {}, t = now_(), o = pl_(r, r.owner);
  var e = { n: o ? o.name : '?', a: o ? o.av : '', c: r.players.filter(function (p) { return !p.left; }).length, g: r.game, ph: r.phase, open: r.open !== false, lk: !!r.pass, t: t };
  var old = idx[r.code];
  if (old && old.n === e.n && old.c === e.c && old.g === e.g && old.ph === e.ph && old.open === e.open && old.lk === e.lk && t - old.t < 240000) return;
  idx[r.code] = e;
  for (var k in idx) if (t - idx[k].t > 3 * 3600000) delete idx[k];
  C_().put('rooms', JSON.stringify(idx), TTL);
}
function apiRooms() {
  var raw = C_().get('rooms'), idx = raw ? JSON.parse(raw) : {}, t = now_(), out = [];
  for (var k in idx) { var e = idx[k]; if (e.open && e.c > 0 && t - e.t < 20 * 60000 && C_().get(rk_(k))) out.push({ code: k, n: e.n, a: e.a, c: e.c, g: e.g, ph: e.ph, lk: !!e.lk }); }
  return out.sort(function (a, b) { return b.c - a.c; }).slice(0, 20);
}

/* Реакции поверх экрана: отдельный ключ, без блокировки, забираются при опросе. */
var REACTS = ['😂', '👏', '🔥', '😱', '❤️', '👍', '🤔', '💀', '🤣', '😍'];
function apiReact(code, pid, e) {
  if (REACTS.indexOf(e) < 0) return false;
  var k = 'rx:' + code, raw = C_().get(k), a = raw ? JSON.parse(raw) : [], t = now_();
  a = a.filter(function (x) { return t - x.t < 8000; }); a.push({ id: pid, e: e, t: t }); if (a.length > 25) a = a.slice(-25);
  C_().put(k, JSON.stringify(a), 600); return true;
}

/* Опрос: состояние (если изменилось), кадр рисунка, сигналы звонка, реакции. */
function apiPoll(code, pid, v, liveV, rxT) {
  code = String(code || '');
  seen_(code, pid);
  var r = load_(code);
  if (!r) return { err: 'noroom' };
  var me = pl_(r, pid); if (!me) return { err: 'gone' };
  // таймеры двигаются «лениво» — при опросе
  if (needsTick_(r)) r = withLock_(function () { var x = load_(code); if (x && needsTick_(x)) { tick_(x); save_(x); } return x; });
  // в лобби убираем тех, кто давно не в сети (закрыли сайт)
  if ((r.phase === 'lobby' || r.phase === 'over') && r.players.length > 1) {
    var sm = seenMap_(r), tt = now_();
    if (r.players.some(function (p) { return p.left || tt - (sm[p.id] || 0) > 90000; })) r = withLock_(function () { var x = load_(code); if (x && prune_(x)) save_(x); return x; });
  }
  if (r.owner === pid) { var ix = C_().get('rooms'), ie = ix ? JSON.parse(ix)[code] : null; if (!ie || now_() - ie.t > 300000) withLock_(function () { indexRoom_(r); }); }
  var out = { now: now_() };
  var sg = takeSig_(code, pid); if (sg) out.sig = sg;
  var rx = C_().get('rx:' + code); if (rx) { var ra = JSON.parse(rx).filter(function (x) { return x.t > (rxT || 0); }); if (ra.length) out.rx = ra; }
  if (r.v !== v) out.room = view_(r, pid);
  else out.same = true;
  if (r.game === 'draw' && r.g && r.g.phase === 'draw') {
    var lv = C_().get('live:' + code);
    if (lv) { var L = JSON.parse(lv); if (L.turn === r.g.turn && L.v !== liveV) { out.live = L.d; out.liveV = L.v; } }
  }
  return out;
}
function prune_(r) {
  if (r.phase !== 'lobby' && r.phase !== 'over') return false;
  var sm = seenMap_(r), t = now_(), n0 = r.players.length;
  r.players = r.players.filter(function (p) { return !p.left && (t - (sm[p.id] || 0) <= 90000); });
  if (!r.players.length) return false;
  if (!pl_(r, r.owner)) r.owner = r.players[0].id;
  return r.players.length !== n0;
}

/* Сигналы голосового звонка (WebRTC): у каждого игрока «почтовый ящик», забирается при опросе. */
function apiSig(code, pid, to, msg) {
  if (!to || !msg || String(JSON.stringify(msg)).length > 60000) return false;
  return withLock_(function () {
    var k = 'sig:' + code + ':' + to, box = C_().get(k), a = box ? JSON.parse(box) : [];
    a.push({ from: pid, m: msg }); if (a.length > 30) a = a.slice(-30);
    C_().put(k, JSON.stringify(a), 600); return true;
  });
}
function takeSig_(code, pid) {
  var k = 'sig:' + code + ':' + pid; if (!C_().get(k)) return null;
  return withLock_(function () { var b = C_().get(k); if (!b) return null; C_().remove(k); return JSON.parse(b); });
}

function apiImg(code, id) { return C_().get('img:' + code + ':' + id) || null; }

/* Кадр рисунка от рисующего (JPEG dataURL до ~90 КБ). */
function apiLive(code, pid, turn, d) {
  var r = load_(code);
  if (!r || r.game !== 'draw' || !r.g || r.g.phase !== 'draw' || r.g.drawer !== pid || r.g.turn !== turn) return false;
  if (String(d).length > 95000) return false;
  var old = C_().get('live:' + code), v = 1;
  if (old) { var o = JSON.parse(old); if (o.turn === turn) v = o.v + 1; }
  C_().put('live:' + code, JSON.stringify({ turn: turn, v: v, d: d }), TTL);
  return true;
}

function apiAct(code, pid, type, data) {
  return withLock_(function () {
    var r = load_(code);
    if (!r) return { err: 'noroom' };
    var me = pl_(r, pid); if (!me) return { err: 'gone' };
    data = data || {};
    var res = act_(r, me, type, data);
    if (res !== false) save_(r);
    return res && typeof res === 'object' ? res : { ok: res !== false };
  });
}

function present_(r) { var sm = seenMap_(r), t = now_(); return r.players.filter(function (p) { return !p.left && t - (sm[p.id] || 0) <= AWAY_MS; }); }
function act_(r, me, type, data) {
  var isOwner = r.owner === me.id;
  if (type === 'start' && isOwner && (r.phase === 'lobby' || r.phase === 'over')) {
    prune_(r);
    var ids = present_(r).map(function (p) { return p.id; }); // играют только те, кто в сети
    if (ids.length < 2) return { err: 'few' };
    r.players.forEach(function (p) { p.score = 0; p.late = ids.indexOf(p.id) < 0; p.ready = false; });
    r.opts = data.opts || {};
    if (data.game === 'phone') phoneStart_(r, ids); else if (data.game === 'draw') drawStart_(r, ids); else if (data.game === 'who') whoStart_(r, ids); else if (data.game === 'maze') mazeStart_(r, ids); else return false;
    return true;
  }
  if (type === 'lobby' && isOwner) { r.phase = 'lobby'; r.game = null; r.g = null; r.players.forEach(function (p) { p.ready = false; }); prune_(r); return true; }
  if (type === 'rename') { var nn = cleanName_(data.name); if (nameTaken_(r, nn, me.id)) return { err: 'nametaken' }; me.name = nn; return true; }
  if (type === 'av') { me.av = cleanAv_(data.av); return true; }
  if (type === 'ready' && (r.phase === 'lobby' || r.phase === 'over')) { me.ready = !me.ready; return true; }
  if (type === 'host' && isOwner && pl_(r, data.id)) { r.owner = data.id; return true; }
  if (type === 'pass' && isOwner) { r.pass = String(data.pass || '').replace(/[<>]/g, '').trim().slice(0, 12); return true; }
  if (type === 'open' && isOwner) { r.open = !(r.open !== false); return true; }
  if (type === 'evreset' && isOwner) { r.ev = {}; r.evN = 0; r.evLog = []; return true; }
  if (type === 'leave') {
    me.left = true; me.mic = false; me.ready = false;
    if (r.owner === me.id) { var h = present_(r).filter(function (p) { return p.id !== me.id; }); if (h.length) r.owner = h[0].id; }
    prune_(r); return true;
  }
  if (type === 'voice') { me.mic = !!data.on; me.mute = !!data.muted; return true; }
  if (type === 'kick' && isOwner && data.id !== me.id) { var k = pl_(r, data.id); if (k) k.left = true; prune_(r); return true; }
  if (type === 'skip' && isOwner && r.g) { r.g.deadline = now_() - 1; tick_(r, true); return true; }
  if (r.game === 'phone') return phoneAct_(r, me, type, data, isOwner);
  if (r.game === 'draw') return drawAct_(r, me, type, data, isOwner);
  if (r.game === 'who') return whoAct_(r, me, type, data, isOwner);
  if (r.game === 'maze') return mazeAct_(r, me, type, data, isOwner);
  return false;
}

/* Итоги вечера: после каждой игры очки складываются (с именем — на случай, если человек ушёл). */
function finishGame_(r) {
  if (r.phase === 'over' && r.evDone === r.gameId) return;
  r.phase = 'over'; if (r.g) r.g.deadline = null; r.evDone = r.gameId;
  r.ev = r.ev || {}; r.evLog = r.evLog || [];
  var best = null;
  r.players.forEach(function (p) {
    if (p.late) return;
    var e = r.ev[p.id] || (r.ev[p.id] = { n: p.name, a: p.av, s: 0, w: 0 }); e.n = p.name; e.a = p.av; e.s += p.score || 0;
    if (!best || (p.score || 0) > (best.score || 0)) best = p;
  });
  if (best) { r.ev[best.id].w++; r.evLog.push({ g: r.game, w: best.name }); if (r.evLog.length > 30) r.evLog.shift(); }
  r.evN = (r.evN || 0) + 1;
}

function needsTick_(r) { return r.g && ((r.game === 'maze' && r.phase === 'play' && mazeStuck_(r)) || (r.g.deadline && now_() >= r.g.deadline) || (r.g.hintAt && now_() >= r.g.hintAt)); }
function tick_(r, force) {
  if (r.game === 'phone') phoneTick_(r, force);
  if (r.game === 'draw') drawTick_(r, force);
  if (r.game === 'who') whoTick_(r, force);
  if (r.game === 'maze') mazeTick_(r, force);
  // если хозяин ушёл — передаём комнату первому, кто на месте
  var seen = seenMap_(r);
  if (now_() - (seen[r.owner] || 0) > AWAY_MS * 2) { var h = here_(r, seen).filter(function (p) { return !p.left; }); if (h.length) r.owner = h[0].id; }
}

function view_(r, pid) {
  var seen = seenMap_(r), t = now_();
  var v = {
    v: r.v, code: r.code, me: pid, owner: r.owner, locked: !!r.pass, pass: pid === r.owner ? (r.pass || '') : undefined, lang: r.lang, phase: r.phase, game: r.game, opts: r.opts, open: r.open !== false,
    players: r.players.filter(function (p) { return !p.left; }).map(function (p) { return { id: p.id, name: p.name, color: p.color, av: p.av || '', score: p.score || 0, away: t - (seen[p.id] || 0) > AWAY_MS, mic: !!p.mic, mute: !!p.mute, ready: !!p.ready, late: !!p.late }; }),
    ev: Object.keys(r.ev || {}).map(function (id) { var e = r.ev[id]; return { id: id, n: e.n, a: e.a, s: e.s, w: e.w }; }).sort(function (a, b) { return b.s - a.s; }), evN: r.evN || 0, evLog: (r.evLog || []).slice(-8),
  };
  if (r.game === 'phone') v.g = phoneView_(r, pid);
  if (r.game === 'draw') v.g = drawView_(r, pid);
  if (r.game === 'who') v.g = whoView_(r, pid);
  if (r.game === 'maze') v.g = mazeView_(r, pid);
  return v;
}

/* ================= ИСПОРЧЕННЫЙ ТЕЛЕФОН =================
 * Шаг 0: каждый пишет фразу (или берётся случайная). Дальше по кругу: нарисуй → опиши → нарисуй…
 * Черновики сохраняются каждые ~3 с — если время вышло, уходит то, что успели (без пустот).
 * В конце альбом: хозяин листает или авто-показ; лайки дают очки. */
function clamp_(x, a, b, d) { x = Number(x); if (!isFinite(x)) x = d; return Math.max(a, Math.min(b, x)); }
function phoneStart_(r, ids) {
  r.gameId = (r.gameId || 0) + 1;
  var n = ids.length, o = r.opts;
  var steps = o.steps === 'auto' || !o.steps ? n : clamp_(o.steps, 2, n, n);
  r.game = 'phone'; r.phase = 'play';
  r.g = { order: shuffle_(ids), steps: steps, s: 0, chains: [], done: {}, likes: {}, album: { c: 0, k: 0 },
    tW: clamp_(o.tWrite, 10, 300, 50), tD: clamp_(o.tDraw, 20, 600, 100), tS: clamp_(o.tDesc, 10, 300, 50),
    start: o.start || 'own', theme: o.theme || 'all', likesOn: o.likes !== 'off', auto: o.album === 'auto', flip: clamp_(o.flip, 2, 30, 6), names: o.names !== 'hide' };
  for (var i = 0; i < n; i++) r.g.chains.push([]);
  if (r.g.start === 'random') { // случайные стартовые фразы — сразу к рисованию
    var used = {};
    r.g.chains.forEach(function (ch) { ch[0] = { t: 'text', by: null, text: idea_(r, r.g.theme, used), sys: true }; });
    r.g.s = 1; if (r.g.steps < 2) r.g.steps = 2;
  }
  phoneStep_(r);
}
function phoneKind_(s) { return s === 0 ? 'write' : (s % 2 === 1 ? 'draw' : 'desc'); }
function phoneStep_(r) {
  var g = r.g, k = phoneKind_(g.s), sec = { write: g.tW, draw: g.tD, desc: g.tS }[k];
  g.done = {}; g.deadline = now_() + Math.round(sec * 1000) + 2500; g.total = Math.round(sec);
}
function chainOf_(g, pid) { var i = g.order.indexOf(pid), n = g.order.length; return i < 0 ? -1 : ((i - g.s) % n + n) % n; }
function lastText_(chain, before) { for (var i = before - 1; i >= 0; i--) if (chain[i] && chain[i].t === 'text' && chain[i].text && chain[i].text !== '…') return chain[i].text; return null; }
function putEntry_(r, c, pid, kind, text, img, flags) {
  var g = r.g, e = { t: kind === 'draw' ? 'img' : 'text', by: pid };
  if (kind === 'draw') { if (img && String(img).length < 98000) { C_().put('img:' + r.code + ':' + c + '_' + g.s, img, TTL); e.img = c + '_' + g.s; } else e.miss = true; }
  else e.text = String(text || '').replace(/[<>]/g, '').trim().slice(0, 120);
  for (var k in (flags || {})) e[k] = flags[k];
  g.chains[c][g.s] = e;
}
function phoneAct_(r, me, type, data, isOwner) {
  var g = r.g;
  if (type === 'submit' && r.phase === 'play') {
    var c = chainOf_(g, me.id); if (c < 0 || g.done[me.id]) return false;
    var k = phoneKind_(g.s), txt = String(data.text || '').trim();
    if (k !== 'draw' && !txt) txt = k === 'write' ? idea_(r, g.theme, {}) : (lastText_(g.chains[c], g.s) || '…');
    putEntry_(r, c, me.id, k, txt, data.img, data.auto ? { auto: true } : null);
    g.done[me.id] = true;
    if (g.order.every(function (id) { return g.done[id]; })) phoneNext_(r);
    return true;
  }
  if (type === 'like' && (r.phase === 'album' || r.phase === 'over') && g.likesOn) {
    var key = data.c + '_' + data.s, en = g.chains[data.c] && g.chains[data.c][data.s];
    if (!en || !en.by || en.by === me.id) return false;
    var L = g.likes[key] || (g.likes[key] = []), i = L.indexOf(me.id);
    if (i >= 0) { L.splice(i, 1); add_(r, en.by, -1); } else { L.push(me.id); add_(r, en.by, 1); }
    return true;
  }
  if ((type === 'next' || type === 'prev') && r.phase === 'album' && isOwner) { albumMove_(r, type === 'next' ? 1 : -1); return true; }
  if (type === 'autoplay' && r.phase === 'album' && isOwner) { g.auto = !g.auto; g.deadline = g.auto ? now_() + g.flip * 1000 : null; return true; }
  return false;
}
function albumMove_(r, d) {
  var g = r.g, a = g.album, last = g.steps - 1;
  if (d > 0) { if (a.k < last) a.k++; else if (a.c < g.chains.length - 1) { a.c++; a.k = 0; } else { finishGame_(r); return; } }
  else { if (a.k > 0) a.k--; else if (a.c > 0) { a.c--; a.k = last; } }
  g.deadline = g.auto ? now_() + g.flip * 1000 * (a.k === 0 ? 1.5 : 1) : null;
}
function phoneNext_(r) {
  var g = r.g, k = phoneKind_(g.s);
  // кто не успел — берём черновик; если его нет: фраза — случайная, описание — предыдущая фраза цепочки
  var keys = g.order.map(function (id) { return 'draft:' + r.code + ':' + id + ':' + g.s; }), dr = C_().getAll(keys);
  g.order.forEach(function (id) {
    var c = chainOf_(g, id); if (g.chains[c][g.s]) return;
    var d = dr['draft:' + r.code + ':' + id + ':' + g.s];
    if (k === 'draw') putEntry_(r, c, id, k, null, d || null, { auto: true });
    else { var txt = d && String(d).trim() ? d : (k === 'write' ? idea_(r, g.theme, {}) : (lastText_(g.chains[c], g.s) || '…')); putEntry_(r, c, id, k, txt, null, { auto: true }); }
  });
  g.s++;
  if (g.s >= g.steps) { r.phase = 'album'; g.album = { c: 0, k: 0 }; g.deadline = g.auto ? now_() + g.flip * 1500 : null; return; }
  phoneStep_(r);
}
function phoneTick_(r, force) {
  if (r.phase === 'play' && (force || now_() >= r.g.deadline)) phoneNext_(r);
  else if (r.phase === 'album' && r.g.auto && r.g.deadline && now_() >= r.g.deadline) albumMove_(r, 1);
}
/* черновик: без блокировки и без записи комнаты — отдельный ключ кэша */
function apiDraft(code, pid, s, payload) {
  var d = String(payload || ''); if (d.length > 98000) return false;
  C_().put('draft:' + code + ':' + pid + ':' + s, d, 3600); return true;
}
function phoneView_(r, pid) {
  var g = r.g, v = { steps: g.steps, s: g.s, deadline: g.deadline, total: g.total, kind: phoneKind_(g.s), doneN: Object.keys(g.done).length, n: g.order.length,
    likesOn: g.likesOn, auto: g.auto, flip: g.flip, names: g.names, start: g.start, tDraw: g.tD };
  if (r.phase === 'play') {
    var c = chainOf_(g, pid);
    v.myDone = !!g.done[pid];
    if (c >= 0 && g.s > 0) {
      var prev = g.chains[c][g.s - 1];
      if (prev && prev.t === 'img' && prev.miss) v.prompt = { t: 'text', text: lastText_(g.chains[c], g.s - 1) || '…', fallback: true }; // рисунка нет — показываем фразу
      else v.prompt = prev ? { t: prev.t, text: prev.text || null, img: prev.img || null } : null;
    }
  }
  if (r.phase === 'album' || r.phase === 'over') {
    var a = g.album; v.album = { c: a.c, k: a.k, chains: g.chains.length };
    v.chain = g.chains[a.c].slice(0, r.phase === 'over' ? g.steps : a.k + 1).map(function (e, s) {
      return { s: s, t: e.t, text: e.text || null, img: e.img || null, by: e.by, sys: !!e.sys, auto: !!e.auto, miss: !!e.miss, likes: (g.likes[a.c + '_' + s] || []).length, liked: (g.likes[a.c + '_' + s] || []).indexOf(pid) >= 0 };
    });
    v.owner0 = g.order[a.c] || null;
  }
  return v;
}

/* ================= РИСОВАЛКА =================
 * Рисующий выбирает слово (1–4 варианта) и рисует, остальные видят рисунок и пишут догадки.
 * Настройки: раунды, время, сложность, свои слова, язык слов, число подсказок, система очков, видимость чата. */
function drawStart_(r, ids) {
  r.gameId = (r.gameId || 0) + 1;
  var o = r.opts, rounds = clamp_(o.rounds, 1, 5, 1), order = shuffle_(ids), sched = [];
  for (var k = 0; k < rounds; k++) sched = sched.concat(order);
  var custom = String(o.custom || '').split(/[,;\n]+/).map(function (w) { return w.replace(/[<>]/g, '').trim().slice(0, 30); }).filter(function (w) { return w.length > 1; }).slice(0, 300);
  r.game = 'draw'; r.phase = 'play';
  r.g = { sched: sched, turn: -1, used: {}, chat: [], sec: clamp_(o.sec, 20, 300, 80), diff: o.diff || 'mix', nCh: clamp_(o.choices, 1, 4, 3), H: clamp_(o.hints, 0, 3, 2),
    custom: custom, wmode: custom.length ? (o.wmode || 'both') : 'base', wlang: o.wlang || r.lang, score: o.score || 'speed', chatOn: o.chat !== 'hide', close: o.close !== 'off', tChoose: clamp_(o.tChoose, 5, 60, 15), ownOn: o.own !== 'off', level: clamp_(o.level, 0, 5, 0) };
  drawTurn_(r);
}
function drawTurn_(r) {
  var g = r.g; g.turn++;
  var seen = seenMap_(r);
  while (g.turn < g.sched.length && (now_() - (seen[g.sched[g.turn]] || 0) > AWAY_MS || !pl_(r, g.sched[g.turn]) || pl_(r, g.sched[g.turn]).left)) g.turn++; // отошедших пропускаем
  if (g.turn >= g.sched.length) { g.phase = 'end'; finishGame_(r); return; }
  g.drawer = g.sched[g.turn]; g.phase = 'choose'; g.word = null; g.guessed = {}; g.chat = []; g.order = []; g.likes = {};
  g.choices = drawChoices_(g);
  g.deadline = now_() + g.tChoose * 1000; g.total = g.tChoose;
}
function drawChoices_(g) {
  var out = [], used = g.used, tries = 0;
  while (out.length < g.nCh && tries++ < 60) {
    var src = g.wmode === 'custom' ? 'custom' : g.wmode === 'both' && Math.random() < 0.5 ? 'custom' : 'base', w;
    if (src === 'custom' && g.custom.length) { var f = g.custom.filter(function (x) { return !used[x] && out.indexOf(x) < 0; }); w = f.length ? f[Math.floor(Math.random() * f.length)] : null; }
    else {
      var lang = g.wlang === 'mix' ? (Math.random() < 0.5 ? 'ru' : 'kk') : g.wlang, diff = g.diff === 'mix' ? ['easy', 'mid', 'hard'][out.length % 3] : g.diff === 'em' ? ['easy', 'mid'][out.length % 2] : g.diff === 'mh' ? ['mid', 'hard'][out.length % 2] : g.diff;
      w = pickWords_(lang, diff, 1, used, out)[0];
    }
    if (w && out.indexOf(w) < 0) out.push(w);
  }
  return out.length ? out : ['кот'];
}
function drawBegin_(r, w) {
  var g = r.g; g.word = w; g.used[w] = 1; g.phase = 'draw'; g.start = now_(); g.deadline = now_() + g.sec * 1000; g.total = g.sec;
  g.nh = 0; g.hintAt = g.H ? g.start + g.sec * 500 : null; // подсказки равномерно во второй половине времени
}
function drawEnd_(r) {
  var g = r.g, n = Object.keys(g.guessed).length, need = r.players.filter(function (p) { return p.id !== g.drawer && !p.left && !p.late; }).length;
  if (n && n === need) add_(r, g.drawer, 2); // все угадали — бонус рисующему
  g.phase = 'reveal'; g.hintAt = null; g.deadline = now_() + 7000; g.total = 7;
}
function drawAct_(r, me, type, data, isOwner) {
  var g = r.g;
  if (type === 'likeDraw' && (g.phase === 'draw' || g.phase === 'reveal') && me.id !== g.drawer) { // лайк рисунку: рисующему +1
    g.likes = g.likes || {}; if (g.likes[me.id]) { delete g.likes[me.id]; add_(r, g.drawer, -1); } else { g.likes[me.id] = 1; add_(r, g.drawer, 1); } return true;
  }
  if (type === 'choose' && g.phase === 'choose' && me.id === g.drawer) {
    if (data.own != null) { // своё слово рисующего
      if (!g.ownOn) return false;
      var w = String(data.own).replace(/[<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, 30);
      if (norm_(w).length < 2) return { err: 'badword' };
      drawBegin_(r, w); g.own = true; return true;
    }
    var i = Number(data.i); if (g.choices[i]) { drawBegin_(r, g.choices[i]); g.own = false; } return true;
  }
  if (type === 'guess' && g.phase === 'draw' && me.id !== g.drawer && !g.guessed[me.id]) {
    var txt = String(data.text || '').replace(/[<>]/g, '').trim().slice(0, 40); if (!txt) return false;
    if (norm_(txt) === norm_(g.word)) {
      var left = Math.max(0, g.deadline - now_()) / (g.sec * 1000), pts;
      if (g.score === 'order') pts = Math.max(3, 10 - g.order.length * 2); else if (g.score === 'flat') pts = 5; else pts = Math.max(2, Math.ceil(2 + left * 8));
      g.guessed[me.id] = pts; g.order.push(me.id); add_(r, me.id, pts); add_(r, g.drawer, 2);
      g.chat.push({ id: me.id, ok: true }); trimChat_(g);
      var need = r.players.filter(function (p) { return p.id !== g.drawer && !p.left && !p.late; }).length;
      if (Object.keys(g.guessed).length >= need) drawEnd_(r);
      return { ok: true, right: true, pts: pts };
    }
    g.chat.push({ id: me.id, text: txt }); trimChat_(g);
    return { ok: true, close: g.close && lev_(norm_(txt), norm_(g.word)) === 1 && norm_(g.word).length >= 4 };
  }
  return false;
}
function trimChat_(g) { if (g.chat.length > 40) g.chat = g.chat.slice(-40); }
function drawTick_(r, force) {
  var g = r.g; if (r.phase !== 'play') return;
  if (g.phase === 'choose') return drawBegin_(r, g.choices[0]);
  if (g.phase === 'draw') {
    if (force || now_() >= g.deadline) { g.hintAt = null; return drawEnd_(r); }
    if (g.hintAt && now_() >= g.hintAt) { g.nh++; g.hintAt = g.nh < g.H ? g.start + g.sec * 1000 * (0.5 + 0.5 * g.nh / g.H) : null; }
  }
  if (g.phase === 'reveal') { C_().remove('live:' + r.code); return drawTurn_(r); }
}
function drawView_(r, pid) {
  var g = r.g, v = { phase: g.phase, turn: g.turn, turns: g.sched.length, drawer: g.drawer, deadline: g.deadline, total: g.total, sec: g.sec, chatOn: g.chatOn };
  v.guessedN = Object.keys(g.guessed || {}).length; v.likesN = Object.keys(g.likes || {}).length; v.liked = !!(g.likes && g.likes[pid]);
  v.guessed = g.guessed || {};
  var showAll = g.chatOn || pid === g.drawer || (g.guessed && g.guessed[pid]) || g.phase === 'reveal';
  v.chat = (g.chat || []).filter(function (m) { return m.ok || showAll || m.id === pid; }).map(function (m) { return m.ok ? { id: m.id, ok: true } : { id: m.id, text: m.text }; });
  if (g.phase === 'choose' && pid === g.drawer) { v.choices = g.choices; v.ownOn = g.ownOn; }
  v.level = g.level;
  if (g.phase === 'draw' || g.phase === 'reveal') {
    var w = g.word || '';
    if (pid === g.drawer || g.phase === 'reveal' || g.guessed[pid]) v.word = w;
    var chars = w.split(''), open = {};
    var letters = chars.map(function (ch, i) { return /[\s-]/.test(ch) ? -1 : i; }).filter(function (i) { return i >= 0; });
    var nh = Math.min(g.nh || 0, Math.max(0, letters.length - 2));
    for (var k = 0; k < nh; k++) open[letters[(k * 7 + 3) % letters.length]] = 1;
    v.mask = chars.map(function (ch, i) { return /[\s-]/.test(ch) ? ch : (open[i] ? ch : '_'); }).join('');
    v.len = letters.length;
  }
  return v;
}

/* ================= КТО НАРИСОВАЛ? =================
 * Все рисуют на одну тему одновременно. Потом рисунки показываются по одному без имени — все угадывают автора.
 * Угадал автора: +2. Автору +1 за каждого, кого он запутал. Лайк рисунку: автору +1. Раунды 1–5. */
var WHO_T = {
  ru: ['Ты в 80 лет', 'Твой идеальный выходной', 'Работа твоей мечты', 'Что у тебя в холодильнике', 'Ты утром в понедельник', 'Твоя суперсила', 'Питомец твоей мечты', 'Ты на свадьбе друга', 'Твой дом через 10 лет',
    'Ты на экзамене', 'Твоё любимое блюдо', 'Твоя машина мечты', 'Как ты выглядишь, когда злишься', 'Твой отпуск мечты', 'Ты в виде животного', 'Твой самый страшный сон', 'Ты как супергерой', 'Твой начальник (или препод)',
    'Наша компания через 20 лет', 'Ты на тое', 'Твой телефон изнутри', 'Ты на Медеу', 'Твой стиль одежды', 'Что ты делаешь в 3 часа ночи'],
  kk: ['80 жастағы сен', 'Сенің тамаша демалысың', 'Арман жұмысың', 'Тоңазытқышыңда не бар', 'Дүйсенбі таңертеңгі сен', 'Сенің супер күшің', 'Арман жануарың', 'Досыңның тойындағы сен', '10 жылдан кейінгі үйің',
    'Емтихандағы сен', 'Сүйікті тағамың', 'Арман көлігің', 'Ашуланғандағы сен', 'Арман саяхатың', 'Жануар түріндегі сен', 'Ең қорқынышты түсің', 'Суперқаһарман сен', 'Бастығың (не оқытушың)',
    '20 жылдан кейінгі біздің компания', 'Тойдағы сен', 'Медеудегі сен', 'Сенің киім стилің', 'Түнгі 3-те не істейсің'],
};
function whoStart_(r, ids) {
  r.gameId = (r.gameId || 0) + 1;
  var o = r.opts;
  r.game = 'who'; r.phase = 'play';
  r.g = { order: ids.slice(), rounds: clamp_(o.rounds, 1, 5, 2), round: 0, tD: clamp_(o.tDraw, 20, 600, 90), tV: clamp_(o.tVote, 10, 120, 25), used: {},
    custom: String(o.custom || '').split(/[,;\n]+/).map(function (w) { return w.replace(/[<>]/g, '').trim().slice(0, 60); }).filter(function (w) { return w.length > 2; }), likes: {} };
  whoRound_(r);
}
function whoTopic_(r) {
  var g = r.g, L = WHO_T[r.lang === 'kk' ? 'kk' : 'ru'], pool = g.custom.length ? g.custom : L;
  var f = pool.filter(function (x) { return !g.used[x]; }); if (!f.length) f = pool;
  var w = f[Math.floor(Math.random() * f.length)]; g.used[w] = 1; return w;
}
function whoRound_(r) {
  var g = r.g; g.round++;
  if (g.round > g.rounds) { finishGame_(r); return; }
  g.topic = whoTopic_(r); g.phase = 'draw'; g.done = {}; g.pics = {}; g.items = []; g.i = 0;
  g.deadline = now_() + g.tD * 1000 + 2500; g.total = g.tD;
}
function whoVoteStart_(r) {
  var g = r.g, keys = g.order.map(function (id) { return 'draft:' + r.code + ':' + id + ':w' + g.round; }), dr = C_().getAll(keys);
  g.order.forEach(function (id) { // не нажал «Готово» — берём черновик
    if (g.pics[id]) return; var d = dr['draft:' + r.code + ':' + id + ':w' + g.round];
    if (d && String(d).length < 98000) { C_().put('img:' + r.code + ':w' + g.round + '_' + id, d, TTL); g.pics[id] = 'w' + g.round + '_' + id; }
  });
  g.items = shuffle_(Object.keys(g.pics));
  if (g.items.length < 2) { whoRound_(r); return; }
  g.i = -1; whoNextItem_(r);
}
function whoNextItem_(r) {
  var g = r.g; g.i++;
  if (g.i >= g.items.length) { whoRound_(r); return; }
  g.phase = 'vote'; g.votes = {}; g.deadline = now_() + g.tV * 1000; g.total = g.tV;
}
function whoReveal_(r) {
  var g = r.g, author = g.items[g.i], fooled = 0;
  Object.keys(g.votes).forEach(function (v) { if (g.votes[v] === author) add_(r, v, 2); else fooled++; });
  add_(r, author, fooled);
  g.lastFooled = fooled; g.phase = 'show'; g.deadline = now_() + 6500; g.total = 6;
}
function whoVoters_(r) { var g = r.g, a = g.items[g.i]; return g.order.filter(function (id) { var p = pl_(r, id); return id !== a && p && !p.left; }); }
function whoAct_(r, me, type, data, isOwner) {
  var g = r.g;
  if (type === 'submit' && g.phase === 'draw' && g.order.indexOf(me.id) >= 0 && !g.done[me.id]) {
    var d = String(data.img || '');
    if (d && d.length < 98000) { C_().put('img:' + r.code + ':w' + g.round + '_' + me.id, d, TTL); g.pics[me.id] = 'w' + g.round + '_' + me.id; }
    g.done[me.id] = true;
    if (g.order.every(function (id) { var p = pl_(r, id); return g.done[id] || !p || p.left; })) whoVoteStart_(r);
    return true;
  }
  if (type === 'vote' && g.phase === 'vote' && me.id !== g.items[g.i] && g.order.indexOf(me.id) >= 0 && g.order.indexOf(data.id) >= 0 && data.id !== me.id) {
    g.votes[me.id] = data.id;
    if (whoVoters_(r).every(function (id) { return g.votes[id]; })) whoReveal_(r);
    return true;
  }
  if (type === 'like' && (g.phase === 'vote' || g.phase === 'show')) {
    var a = g.items[g.i], key = g.round + '_' + a; if (a === me.id) return false;
    var L = g.likes[key] || (g.likes[key] = []), i = L.indexOf(me.id);
    if (i >= 0) { L.splice(i, 1); add_(r, a, -1); } else { L.push(me.id); add_(r, a, 1); }
    return true;
  }
  return false;
}
function whoTick_(r, force) {
  var g = r.g; if (r.phase !== 'play') return;
  if (g.phase === 'draw' && (force || now_() >= g.deadline)) return whoVoteStart_(r);
  if (g.phase === 'vote' && (force || now_() >= g.deadline)) return whoReveal_(r);
  if (g.phase === 'show' && (force || now_() >= g.deadline)) return whoNextItem_(r);
}
function whoView_(r, pid) {
  var g = r.g, v = { phase: g.phase, round: g.round, rounds: g.rounds, topic: g.topic, deadline: g.deadline, total: g.total, tDraw: g.tD, order: g.order };
  if (g.phase === 'draw') { v.myDone = !!g.done[pid]; v.doneN = Object.keys(g.done).length; v.n = g.order.length; v.inGame = g.order.indexOf(pid) >= 0; }
  if (g.phase === 'vote' || g.phase === 'show') {
    var a = g.items[g.i], key = g.round + '_' + a;
    v.img = g.pics[a]; v.i = g.i; v.n = g.items.length; v.mine = a === pid; v.myVote = g.votes[pid] || null; v.votedN = Object.keys(g.votes).length; v.need = whoVoters_(r).length;
    v.likes = (g.likes[key] || []).length; v.liked = (g.likes[key] || []).indexOf(pid) >= 0;
    if (g.phase === 'show') { v.author = a; v.votes = g.votes; v.fooled = g.lastFooled; }
  }
  return v;
}

/* ---------------- слова ---------------- */
var WORDS = {
  ru: {
    easy: ['кот', 'дом', 'солнце', 'машина', 'дерево', 'рыба', 'цветок', 'мяч', 'яблоко', 'луна', 'звезда', 'облако', 'зонт', 'очки', 'шапка', 'торт', 'гриб', 'ключ', 'часы', 'книга', 'стул', 'стол', 'лодка', 'самолёт', 'поезд', 'велосипед', 'сердце', 'глаз', 'рука', 'нога', 'улыбка', 'снеговик', 'ёлка', 'змея', 'собака', 'птица', 'бабочка', 'паук', 'черепаха', 'жираф', 'слон', 'зайчик', 'мышь', 'банан', 'арбуз', 'морковь', 'чайник', 'телефон', 'телевизор', 'лампа', 'кровать', 'окно', 'дверь', 'лестница', 'гора', 'река', 'радуга', 'молния', 'огонь', 'корона'],
    mid: ['пылесос', 'холодильник', 'светофор', 'вертолёт', 'ракета', 'робот', 'пират', 'русалка', 'дракон', 'единорог', 'вампир', 'призрак', 'принцесса', 'космонавт', 'пожарный', 'повар', 'врач', 'футбол', 'теннис', 'бокс', 'гитара', 'барабан', 'пианино', 'микрофон', 'фотоаппарат', 'наушники', 'компьютер', 'батарейка', 'магнит', 'компас', 'якорь', 'маяк', 'палатка', 'костёр', 'рюкзак', 'карта', 'сокровище', 'замок', 'мост', 'башня', 'юрта', 'верблюд', 'беркут', 'домбра', 'казан', 'самовар', 'лапша', 'пельмени', 'бургер', 'пицца', 'мороженое', 'попкорн', 'кактус', 'пальма', 'вулкан', 'остров', 'пингвин', 'кенгуру', 'осьминог', 'акула'],
    hard: ['свадьба', 'день рождения', 'экзамен', 'сессия', 'диплом', 'общежитие', 'опоздание', 'пробка', 'зарплата', 'отпуск', 'гравитация', 'эволюция', 'интернет', 'вайфай', 'пароль', 'селфи', 'лайк', 'блогер', 'сон', 'эхо', 'тень', 'время', 'ревность', 'лень', 'удача', 'Wi-Fi роутер', 'чёрная дыра', 'северное сияние', 'землетрясение', 'цунами', 'метро', 'шахматы', 'бешбармак', 'кумыс', 'Медеу', 'Байтерек', 'Шымбулак', 'аул', 'той', 'кокпар', 'асык', 'Наурыз', 'бизнес-план', 'дедлайн', 'собеседование', 'начальник', 'понедельник', 'будильник', 'ипотека', 'кредит'],
  },
  kk: {
    easy: ['мысық', 'үй', 'күн', 'көлік', 'ағаш', 'балық', 'гүл', 'доп', 'алма', 'ай', 'жұлдыз', 'бұлт', 'қолшатыр', 'көзілдірік', 'бөрік', 'торт', 'саңырауқұлақ', 'кілт', 'сағат', 'кітап', 'орындық', 'үстел', 'қайық', 'ұшақ', 'пойыз', 'велосипед', 'жүрек', 'көз', 'қол', 'аяқ', 'күлкі', 'аққала', 'шырша', 'жылан', 'ит', 'құс', 'көбелек', 'өрмекші', 'тасбақа', 'керік', 'піл', 'қоян', 'тышқан', 'банан', 'қарбыз', 'сәбіз', 'шәйнек', 'телефон', 'теледидар', 'шам', 'төсек', 'терезе', 'есік', 'баспалдақ', 'тау', 'өзен', 'кемпірқосақ', 'найзағай', 'от', 'тәж'],
    mid: ['шаңсорғыш', 'тоңазытқыш', 'бағдаршам', 'тікұшақ', 'зымыран', 'робот', 'қарақшы', 'айдаһар', 'ғарышкер', 'өрт сөндіруші', 'аспаз', 'дәрігер', 'футбол', 'гитара', 'барабан', 'микрофон', 'фотоаппарат', 'құлаққап', 'компьютер', 'магнит', 'компас', 'зәкір', 'шатыр', 'алау', 'рюкзак', 'карта', 'қазына', 'қамал', 'көпір', 'мұнара', 'киіз үй', 'түйе', 'бүркіт', 'домбыра', 'қазан', 'самаурын', 'кеспе', 'тұшпара', 'бургер', 'пицца', 'балмұздақ', 'кактус', 'пальма', 'жанартау', 'арал', 'пингвин', 'кенгуру', 'сегізаяқ', 'акула', 'қасқыр'],
    hard: ['үйлену той', 'туған күн', 'емтихан', 'сессия', 'диплом', 'жатақхана', 'кешігу', 'кептеліс', 'жалақы', 'демалыс', 'интернет', 'құпиясөз', 'селфи', 'блогер', 'түс', 'жаңғырық', 'көлеңке', 'уақыт', 'қызғаныш', 'жалқаулық', 'сәттілік', 'жер сілкінісі', 'метро', 'шахмат', 'бешбармақ', 'қымыз', 'Медеу', 'Бәйтерек', 'ауыл', 'көкпар', 'асық', 'Наурыз', 'бизнес-жоспар', 'дедлайн', 'сұхбат', 'бастық', 'дүйсенбі', 'оятқыш', 'несие', 'бесік'],
  },
};
function pickWords_(lang, diff, n, used, not) {
  var W = WORDS[lang === 'kk' ? 'kk' : 'ru'], pool = W[diff] || W.easy;
  var fresh = pool.filter(function (w) { return !used[w] && (!not || not.indexOf(w) < 0); }); if (fresh.length < n) fresh = pool.slice();
  return shuffle_(fresh).slice(0, n);
}
var IDEAS = {
  ru: {
    mix: ['Кот ведёт бизнес-встречу', 'Бабушка на скейтборде', 'Пингвин в пустыне', 'Дракон боится мыши', 'Пицца летит в космос', 'Снеговик в сауне', 'Жираф играет в баскетбол', 'Рыба едет на велосипеде', 'Свадьба у инопланетян', 'Конь пьёт кофе', 'Медведь в маршрутке', 'Призрак ищет Wi-Fi'],
    kz: ['Верблюд в лифте', 'Робот готовит бешбармак', 'Кокпар на Луне', 'Беркут доставляет пиццу', 'Юрта на крыше небоскрёба', 'Домбра играет сама', 'Аже на Шымбулаке', 'Байтерек в виде мороженого', 'Той на 1000 гостей', 'Казан с пельменями убегает'],
    work: ['Начальник танцует на столе', 'Дедлайн догоняет программиста', 'Собеседование с котом', 'Зарплата улетает', 'Совещание под водой', 'Принтер объявил забастовку', 'Отпуск в офисе', 'Кофемашина стала начальником'],
    study: ['Студент спит на экзамене', 'Шпаргалка размером с дом', 'Преподаватель на роликах', 'Сессия как монстр', 'Диплом в мусорке', 'Общежитие на колёсах', 'Конспект улетает в окно', 'Будильник воюет со студентом'],
    fantasy: ['Единорог в пробке', 'Русалка на рыбалке', 'Вампир у стоматолога', 'Волшебник забыл заклинание', 'Рыцарь против пылесоса', 'Пират на верблюде', 'Динозавр в кафе', 'Зомби на йоге'],
  },
  kk: {
    mix: ['Мысық бизнес-кездесу өткізіп отыр', 'Әже скейтбордта', 'Шөлдегі пингвин', 'Айдаһар тышқаннан қорқады', 'Пицца ғарышқа ұшып барады', 'Саунадағы аққала', 'Керік баскетбол ойнайды', 'Балық велосипед тебеді', 'Келімсектердің тойы', 'Ат кофе ішіп отыр'],
    kz: ['Түйе лифтте', 'Робот бешбармақ пісіреді', 'Айдағы көкпар', 'Бүркіт пицца жеткізеді', 'Зәулім үйдің төбесіндегі киіз үй', 'Домбыра өзі ойнайды', 'Шымбұлақтағы әже', 'Мың қонақтық той'],
    work: ['Бастық үстелде билейді', 'Дедлайн бағдарламашыны қуады', 'Мысықпен сұхбат', 'Жалақы ұшып кетті', 'Су астындағы жиналыс', 'Принтер ереуілге шықты'],
    study: ['Студент емтиханда ұйықтайды', 'Үйдей шпаргалка', 'Роликтегі оқытушы', 'Сессия — құбыжық', 'Дөңгелекті жатақхана', 'Оятқыш студентпен соғысады'],
    fantasy: ['Кептелістегі жалғызмүйіз', 'Балық аулап жүрген су перісі', 'Тіс дәрігеріндегі вампир', 'Сиқыршы дұғасын ұмытты', 'Түйе мінген қарақшы', 'Кафедегі динозавр'],
  },
};
function idea_(r, theme, used) {
  var A = IDEAS[r.lang === 'kk' ? 'kk' : 'ru'], pool = theme && A[theme] ? A[theme] : [].concat(A.mix, A.kz, A.work, A.study, A.fantasy);
  var f = pool.filter(function (x) { return !used[x]; }); if (!f.length) f = pool;
  var w = f[Math.floor(Math.random() * f.length)]; used[w] = 1; return w;
}

/* ---------------- утилиты ---------------- */
function shuffle_(a) { a = a.slice(); for (var i = a.length - 1; i > 0; i--) { var j = Math.floor(Math.random() * (i + 1)), t = a[i]; a[i] = a[j]; a[j] = t; } return a; }
function norm_(s) { return String(s || '').toLowerCase().replace(/ё/g, 'е').replace(/[^a-zа-яәғқңөұүһі0-9]/g, ''); }
function lev_(a, b) {
  if (Math.abs(a.length - b.length) > 1) return 9;
  var d = []; for (var i = 0; i <= a.length; i++) { d[i] = [i]; } for (var j = 0; j <= b.length; j++) d[0][j] = j;
  for (i = 1; i <= a.length; i++) for (j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
}

/* ===== Лабиринт (Quoridor): общая логика сервера и клиента ===== */
function qWset_(st) { var s = {}; (st.walls || []).forEach(function (w) { s[w.o + w.x + ',' + w.y] = 1; }); return s; }
function qBlk_(st, ws, x, y, dx, dy) {
  var n = st.n, nx = x + dx, ny = y + dy;
  if (nx < 0 || ny < 0 || nx >= n || ny >= n) return true;
  if (dy === 1) return !!(ws['h' + x + ',' + y] || ws['h' + (x - 1) + ',' + y]);
  if (dy === -1) return !!(ws['h' + x + ',' + (y - 1)] || ws['h' + (x - 1) + ',' + (y - 1)]);
  if (dx === 1) return !!(ws['v' + x + ',' + y] || ws['v' + x + ',' + (y - 1)]);
  return !!(ws['v' + (x - 1) + ',' + y] || ws['v' + (x - 1) + ',' + (y - 1)]);
}
function qAt_(st, x, y) { for (var i = 0; i < st.seats.length; i++) { var s = st.seats[i]; if (!s.out && s.x === x && s.y === y) return i; } return -1; }
var Q_DIRS = [[0, -1], [1, 0], [0, 1], [-1, 0]];
function qMoves_(st, i) {
  var ws = qWset_(st), s = st.seats[i], res = [], seen = {};
  function add(x, y) { var k = x + ',' + y; if (!seen[k]) { seen[k] = 1; res.push([x, y]); } }
  Q_DIRS.forEach(function (d) {
    if (qBlk_(st, ws, s.x, s.y, d[0], d[1])) return;
    var ax = s.x + d[0], ay = s.y + d[1];
    if (qAt_(st, ax, ay) < 0) { add(ax, ay); return; }
    // прыжок через фишку
    if (!qBlk_(st, ws, ax, ay, d[0], d[1]) && qAt_(st, ax + d[0], ay + d[1]) < 0) { add(ax + d[0], ay + d[1]); return; }
    // по диагонали, если сзади забор/край/фишка
    [[d[1], d[0]], [-d[1], -d[0]]].forEach(function (e) { if (!qBlk_(st, ws, ax, ay, e[0], e[1]) && qAt_(st, ax + e[0], ay + e[1]) < 0) add(ax + e[0], ay + e[1]); });
  });
  return res;
}
function qGoal_(st, s, x, y) { var n = st.n; if (s.goal === 'C') return x === (n - 1) / 2 && y === (n - 1) / 2; return s.goal === 'N' ? y === 0 : s.goal === 'S' ? y === n - 1 : s.goal === 'W' ? x === 0 : x === n - 1; }
function qDist_(st, i, ws) {
  ws = ws || qWset_(st); var s = st.seats[i], n = st.n, d = {}, q = [[s.x, s.y]]; d[s.x + ',' + s.y] = 0;
  for (var h = 0; h < q.length; h++) {
    var c = q[h], cd = d[c[0] + ',' + c[1]]; if (qGoal_(st, s, c[0], c[1])) return cd;
    for (var k = 0; k < 4; k++) { var D = Q_DIRS[k], nx = c[0] + D[0], ny = c[1] + D[1], key = nx + ',' + ny; if (d[key] == null && !qBlk_(st, ws, c[0], c[1], D[0], D[1])) { d[key] = cd + 1; q.push([nx, ny]); } }
  }
  return -1;
}
// 0 — можно; 'bad' — пересекается/вне поля; 'path' — перекрывает кому-то путь
function qWallOk_(st, w) {
  var n = st.n, x = w.x, y = w.y, o = w.o;
  if (!(o === 'h' || o === 'v') || x < 0 || y < 0 || x > n - 2 || y > n - 2 || x !== Math.floor(x) || y !== Math.floor(y)) return 'bad';
  var ws = qWset_(st);
  if (ws['h' + x + ',' + y] || ws['v' + x + ',' + y]) return 'bad';
  if (o === 'h' && (ws['h' + (x - 1) + ',' + y] || ws['h' + (x + 1) + ',' + y])) return 'bad';
  if (o === 'v' && (ws['v' + x + ',' + (y - 1)] || ws['v' + x + ',' + (y + 1)])) return 'bad';
  ws[o + x + ',' + y] = 1;
  for (var i = 0; i < st.seats.length; i++) if (!st.seats[i].out && qDist_(st, i, ws) < 0) return 'path';
  return 0;
}

/* ================= ЛАБИРИНТ (Quoridor) =================
 * 2–4 игрока. Ход: шаг фишкой или забор (длина 2 клетки, цвет игрока). Забор не может перекрыть путь к цели.
 * Кто первый дойдёт до противоположной стороны — победил. Остальные — по оставшемуся пути. */
function mazeStart_(r, ids) {
  r.gameId = (r.gameId || 0) + 1;
  var o = r.opts || {}, n = o.size == 7 ? 7 : o.size == 11 ? 11 : 9, m = (n - 1) / 2;
  var own = ids.indexOf(r.owner) >= 0 ? [r.owner] : [];
  var rd = ids.filter(function (id) { var p = pl_(r, id); return id !== r.owner && p && p.ready; });
  var rest = ids.filter(function (id) { return own.indexOf(id) < 0 && rd.indexOf(id) < 0; });
  var play = own.concat(rd, rest).slice(0, 4), k = play.length;
  var POS = { S: [m, n - 1, 'N'], W: [0, m, 'E'], N: [m, 0, 'S'], E: [n - 1, m, 'W'] }, ctr = o.goal === 'center';
  var sides = k === 2 ? ['S', 'N'] : k === 3 ? ['S', 'W', 'N'] : ['S', 'W', 'N', 'E'];
  var auto = Math.round((k === 2 ? 10 : k === 3 ? 7 : 5) * (n === 7 ? 0.7 : n === 11 ? 1.4 : 1));
  var wn = o.walls === 'auto' || o.walls == null ? auto : clamp_(o.walls, 0, 20, auto);
  r.players.forEach(function (p) { p.late = play.indexOf(p.id) < 0; p.score = 0; });
  r.game = 'maze'; r.phase = 'play';
  r.g = { n: n, seats: play.map(function (id, i) { var s = POS[sides[i]]; return { id: id, side: sides[i], x: s[0], y: s[1], goal: ctr ? 'C' : s[2], w: wn }; }),
    walls: [], turn: 0, tT: clamp_(o.tTurn, 0, 300, 0), mc: 0, last: null, winner: null, miss: {} };
  mazeArm_(r);
}
function mazeArm_(r) { var g = r.g; g.deadline = g.tT ? now_() + g.tT * 1000 : null; }
function mazeNext_(r) {
  var g = r.g, k = g.seats.length;
  var alive = g.seats.filter(function (s) { var p = pl_(r, s.id); return p && !p.left; });
  if (alive.length <= 1 && k > 1) { mazeEnd_(r, alive[0] ? g.seats.indexOf(alive[0]) : -1); return; }
  for (var i = 1; i <= k; i++) { var j = (g.turn + i) % k, p = pl_(r, g.seats[j].id); if (p && !p.left) { g.turn = j; break; } }
  g.mc++; mazeArm_(r);
}
function mazeEnd_(r, wi) {
  var g = r.g, ws = qWset_(g); g.winner = wi >= 0 ? g.seats[wi].id : null; g.deadline = null;
  var d = g.seats.map(function (s, i) { return { id: s.id, d: i === wi ? -1 : qDist_(g, i, ws) }; }).sort(function (a, b) { return a.d - b.d; });
  var pts = [3, 2, 1, 0];
  d.forEach(function (x, i) { var p = pl_(r, x.id); if (p) p.score = pts[Math.min(3, i)]; x.sc = p ? p.score : 0; });
  g.final = d;
  finishGame_(r);
}
function mazeAct_(r, me, type, data, isOwner) {
  var g = r.g; if (!g || r.phase !== 'play') return false;
  var s = g.seats[g.turn]; if (!s || s.id !== me.id) return { err: 'mzNotTurn' };
  if (type === 'qmove') {
    var x = Number(data.x), y = Number(data.y), ok = qMoves_(g, g.turn).some(function (c) { return c[0] === x && c[1] === y; });
    if (!ok) return { err: 'mzBadMove' };
    g.last = { t: 'm', id: me.id, fx: s.x, fy: s.y, x: x, y: y }; s.x = x; s.y = y; g.miss[me.id] = 0;
    if (qGoal_(g, s, x, y)) { g.mc++; mazeEnd_(r, g.turn); return true; }
    mazeNext_(r); return true;
  }
  if (type === 'qwall') {
    if (s.w <= 0) return { err: 'mzNoWalls' };
    var w = { x: Number(data.x), y: Number(data.y), o: data.o === 'v' ? 'v' : 'h' }, e = qWallOk_(g, w);
    if (e) return { err: e === 'path' ? 'mzPath' : 'mzBadWall' };
    w.by = me.id; g.walls.push(w); s.w--; g.last = { t: 'w', id: me.id, x: w.x, y: w.y, o: w.o }; g.miss[me.id] = 0;
    mazeNext_(r); return true;
  }
  return false;
}
function mazeStuck_(r) { var g = r.g, s = g.seats[g.turn], p = s && pl_(r, s.id); if (!p || p.left) return true; var t = seenMap_(r)[s.id] || 0; return now_() - t > 60000; }
function mazeTick_(r, force) {
  var g = r.g; if (!g || r.phase !== 'play') return;
  var cur = pl_(r, g.seats[g.turn].id);
  if ((g.deadline && now_() >= g.deadline) || force || mazeStuck_(r)) { g.last = { t: 's', id: g.seats[g.turn].id }; mazeNext_(r); }
}
function mazeView_(r, pid) {
  var g = r.g; if (!g) return null;
  var mi = -1; g.seats.forEach(function (s, i) { if (s.id === pid) mi = i; });
  return { n: g.n, seats: g.seats, walls: g.walls, turn: g.turn, mc: g.mc, last: g.last, winner: g.winner, final: g.final || null, me: mi, deadline: g.deadline, tT: g.tT };
}
