'use strict';

/* ================= 基础 ================= */
const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const EMOJIS = ['🐭', '🐱', '🦊', '🐼', '🐸', '🐵', '🐯', '🐰', '🦁', '🐨', '👻', '🤖'];

const store = {
  get() { try { return JSON.parse(localStorage.getItem('cm_me') || 'null'); } catch (e) { return null; } },
  set(v) { localStorage.setItem('cm_me', JSON.stringify(v)); },
  clear() { localStorage.removeItem('cm_me'); }
};

/* ================= 设备账号（每台手机自动注册） ================= */
const ACCOUNT = { token: null, acc: null, ready: null };

function deviceToken() {
  const fromUrl = new URLSearchParams(location.search).get('cm_token');
  let t = fromUrl || localStorage.getItem('cm_token');
  if (!t) {
    t = (window.crypto && crypto.randomUUID)
      ? crypto.randomUUID()
      : 'dev-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
    localStorage.setItem('cm_token', t);
  }
  if (fromUrl) localStorage.setItem('cm_token', t);
  return t;
}

async function bootAccount() {
  try {
    const d = await api('/api/register', { token: deviceToken(), emoji: S.emoji });
    ACCOUNT.token = d.token;
    ACCOUNT.acc = d.account;
    localStorage.setItem('cm_token', d.token);
    localStorage.setItem('cm_account', JSON.stringify(d.account));
  } catch (e) {
    try { ACCOUNT.acc = JSON.parse(localStorage.getItem('cm_account') || 'null'); } catch (e2) {}
    if (!ACCOUNT.acc) ACCOUNT.acc = { nick: '离线玩家·' + Math.random().toString(36).slice(2, 5).toUpperCase(), tag: 'LOCAL' };
  }
  renderAccount();
  $('#btn-rename') && $('#btn-rename').addEventListener('click', renameMe);
  return ACCOUNT.acc;
}

function renderAccount() {
  const a = ACCOUNT.acc;
  const nick = $('#acct-nick'), tag = $('#acct-tag'), av = $('#acct-avatar');
  if (nick) nick.textContent = a ? a.nick : '正在注册…';
  if (tag) tag.textContent = a && a.tag ? '#' + a.tag : '—';
  if (av) {
    const me = myPlayer();
    const rr = me ? me.r : (ACCOUNT.acc && ACCOUNT.acc.emoji === '🐱' ? 'cat' : 'mouse');
    av.innerHTML = initialAvatar(a ? a.nick : '?', rr);
  }
}
function myName() { return (ACCOUNT.acc && ACCOUNT.acc.nick) || '玩家'; }
async function renameMe() {
  const v = await askInput('改名字', '输入你的真实姓名，地图上会显示这个名字，方便大家认人。', '例如：李明', myName());
  if (v == null) return;
  const name = String(v).trim().slice(0, 14);
  if (!name) return toast('名字不能为空', 'bad');
  try {
    const d = await api('/api/rename', { token: ACCOUNT.token, name, code: S.code || undefined, id: S.me ? S.me.id : undefined });
    if (ACCOUNT.acc) ACCOUNT.acc.nick = d.name;
    localStorage.setItem('cm_account', JSON.stringify(ACCOUNT.acc || {}));
    localStorage.setItem('cm_named', '1');
    if (ACCOUNT.acc) ACCOUNT.acc.needName = false;
    renderAccount();
    const me = myPlayer(); if (me) me.n = d.name;
    toast('名字已更新：' + d.name, 'good');
  } catch (e) { toast(e.message, 'bad'); }
}
function myUid() { return (ACCOUNT.acc && ACCOUNT.acc.uid) || null; }
let nameGateBusy = false;
async function ensureRealName() {
  if (!ACCOUNT.acc) return true;
  if (!ACCOUNT.acc.needName && localStorage.getItem('cm_named') === '1') return true;
  if (!ACCOUNT.acc.needName) return true;
  if (nameGateBusy) return false;
  nameGateBusy = true;
  try {
    const v = await askInput('先改真实姓名', '系统给的是随机昵称。请填真实姓名（2–14 字），地图上大家才认得出你；改好之前不能建房或进房。', '例如：李明', '');
    if (v == null) { toast('必须填写真实姓名才能进入游戏', 'bad'); return false; }
    const name = String(v).trim().slice(0, 14);
    if (name.length < 2) { toast('名字至少 2 个字', 'bad'); return false; }
    const d = await api('/api/rename', { token: ACCOUNT.token, name });
    if (ACCOUNT.acc) { ACCOUNT.acc.nick = d.name; ACCOUNT.acc.needName = false; }
    localStorage.setItem('cm_account', JSON.stringify(ACCOUNT.acc || {}));
    localStorage.setItem('cm_named', '1');
    renderAccount();
    toast('名字已保存：' + d.name, 'good');
    return true;
  } catch (e) { toast(e.message, 'bad'); return false; }
  finally { nameGateBusy = false; }
}

let S = {
  me: store.get(),            // {code,id,host}
  name: localStorage.getItem('cm_name') || '',
  emoji: localStorage.getItem('cm_emoji') || '🐭',
  code: '',
  room: null,
  players: [],
  chat: [],
  pend: null,
  offset: 0,
  remaining: 0,
  remainingAt: 0,
  phase: null,
  screen: 'home',
  adminObserver: null,
  adminPrevMe: null,
  es: null,
  map: null,
  tileLayer: null,
  markers: new Map(),
  meMarker: null,
  circle: null,
  boundaryEdit: null,
  boundaryTemp: null,
  boundaryRef: null,
  boundaryMarkers: [],
  radar: false,
  tileErr: 0,
  wakeLock: null,
  lastPos: null,
  lastFollowPos: null,
  mapFollow: true,
  lastSendAt: 0,
  watchId: null,
  items: [],
  allItems: [],
  itemMarkers: new Map(),
  cheeseMarkers: new Map(),
  oilMarkers: new Map(),
  lastFinalOpen: false,
  lastCheeseCount: -1,
  lastCloneHit: 0,
  lastGateOpen: false,
  lastOilBarrels: -1,
  enemyView: false,
  viewAs: 'both',
  viewPlayerId: '',
  testLineup: null,
  layerStack: [],
  navDepth: 0,
  stayLobby: false,
  endDismissed: false,
  exitingRoom: false,
  navReset: 0,
  allowScreenBack: null,
  itemDockSig: '',
  testJoyActive: false,
  testPos: null,
  joyVec: { x: 0, y: 0 },
  joyTimer: null,
  oilNear: null,
  oilHoldTimer: null,
  oilHoldPressing: false,
  oilAutoRelease: false,
  gpsOk: false,
  locDenied: false,
  gpsAcc: null,
  locApprox: false,
  locApproxNative: false,
  lastLocReportAt: 0,
  adminMsgs: [],
  adminRooms: [],
  closedToast: false,
  lastAskAt: 0,
  bonusPick: null,
  bonusMarker: null,
  bonusMarkerKey: '',
  bonusPrompted: '',
  settingUntil: 0,
  lastBroadcastId: null,
  broadcastQueue: [],
  broadcastShowing: false,
  broadcastTimer: 0
};

/* ================= 全图播报 ================= */
function normalizeBroadcast(b) {
  if (!b) return null;
  if (typeof b === 'string') return { title: b, detail: '', kind: 'info', icon: '📢', kicker: '全图播报' };
  return {
    id: b.id, kind: b.kind || 'info', tone: b.tone || '', icon: b.icon || '📢',
    kicker: b.kicker || '全图播报', title: b.title || b.text || '', detail: b.detail || '',
    at: b.at || 0
  };
}
function paintBroadcast(b) {
  const el = $('#top-broadcast');
  if (!el) return;
  const q = S.broadcastQueue.length;
  const textLen = (b.title || '').length + (b.detail || '').length;
  const hold = Math.max(4300, Math.min(7800, 4100 + textLen * 42 + q * 80));
  el.className = `top-broadcast show kind-${b.kind}${b.tone ? ' tone-' + b.tone : ''}`;
  el.style.setProperty('--bc-hold', hold + 'ms');
  el.innerHTML = `
    <div class="bc-topline"><span class="bc-kicker">${esc(b.kicker)}</span>${q ? `<span class="bc-queue">还有 ${q} 条</span>` : ''}</div>
    <div class="bc-main">
      <div class="bc-icon">${esc(b.icon)}</div>
      <div class="bc-copy"><div class="bc-title">${esc(b.title)}</div>${b.detail ? `<div class="bc-detail">${esc(b.detail)}</div>` : ''}</div>
      <button class="bc-close" type="button" aria-label="收起播报" onclick="hideTopBroadcast(true)">✕</button>
    </div>
    <div class="bc-progress"><i></i></div>`;
  S.broadcastShowing = true;
  document.body.classList.add('broadcast-live');
  clearTimeout(S.broadcastTimer);
  S.broadcastTimer = setTimeout(() => hideTopBroadcast(false), hold);
}
function updateBroadcastQueueBadge() {
  const line = $('#top-broadcast .bc-topline');
  if (!line) return;
  let badge = line.querySelector('.bc-queue');
  const q = S.broadcastQueue.length;
  if (!q) { if (badge) badge.remove(); return; }
  if (!badge) { badge = document.createElement('span'); badge.className = 'bc-queue'; line.appendChild(badge); }
  badge.textContent = `还有 ${q} 条`;
}
function playNextBroadcast() {
  S.broadcastShowing = false;
  const next = S.broadcastQueue.shift();
  if (next) paintBroadcast(next);
}
function hideTopBroadcast(manual) {
  const el = $('#top-broadcast');
  if (!el || !S.broadcastShowing) return;
  S.broadcastShowing = false;
  clearTimeout(S.broadcastTimer);
  el.classList.remove('show');
  setTimeout(() => {
    if (S.broadcastShowing) return;
    if (S.broadcastQueue.length) playNextBroadcast();
    else { el.className = 'top-broadcast hidden'; el.innerHTML = ''; document.body.classList.remove('broadcast-live'); }
  }, manual ? 120 : 280);
}
function showTopBroadcast(raw) {
  const b = normalizeBroadcast(raw);
  if (!b || !b.title) return;
  if (S.broadcastShowing) {
    S.broadcastQueue.push(b);
    if (S.broadcastQueue.length > 3) S.broadcastQueue.splice(0, S.broadcastQueue.length - 3);
    updateBroadcastQueueBadge();
    return;
  }
  paintBroadcast(b);
}
function syncTopBroadcast(st) {
  const b = st.room && st.room.broadcast;
  if (!b || !b.id) {
    if (S.lastBroadcastId == null) S.lastBroadcastId = 0;
    return;
  }
  if (S.lastBroadcastId == null) { S.lastBroadcastId = b.id; return; }
  if (b.id === S.lastBroadcastId) return;
  S.lastBroadcastId = b.id;
  if (S.screen !== 'game') return;
  if (st.now && b.at && st.now - b.at > 12000) return;
  showTopBroadcast(b);
}
function toast(text, kind) {
  const el = $('#toast');
  el.textContent = text;
  const inGame = !$('#scr-game').classList.contains('hidden');
  el.className = 'show' + (inGame ? ' game' : '') + (kind ? ' ' + kind : '');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => { el.className = ''; }, 2200);
}
function vibrate(p) { try { navigator.vibrate && navigator.vibrate(p); } catch (e) {} }
function fmt(sec) {
  sec = Math.max(0, Math.round(sec));
  const m = Math.floor(sec / 60), s = sec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}
function haversine(a, b, c, d) {
  if (a == null || b == null || c == null || d == null) return Infinity;
  const R = 6371000, rad = Math.PI / 180;
  const dLat = (c - a) * rad, dLon = (d - b) * rad;
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(a * rad) * Math.cos(c * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(x)));
}
function roleName(r) { return { cat: '猫', mouse: '鼠', pending: '待定' }[r] || '待定'; }
function roleChip(r) { return `<span class="chip ${r}">${roleName(r)}</span>`; }
/* 结算页统一的行：序号 / 头像 / 名字+身份+“我” / 分数或奖金，名字与明细分两行，不再错位 */
function rankRow(o) {
  const sub = o.sub ? `<div class="rk-sub">${o.sub}</div>` : '';
  return `<div class="rank rk${o.me ? ' mine' : ''}"><div class="i">${o.i}</div>`
    + `<div class="av">${o.av}</div>`
    + `<div class="n"><div class="rk-top"><span class="rk-name">${esc(o.name || '')}</span>${o.me ? '<span class="me-tag">我</span>' : ''}${o.chip || ''}</div>${sub}</div>`
    + `<div class="v${o.big ? ' rk-big' : ''}">${o.value || ''}</div></div>`;
}
/* 观战/未定角色不再显示“待定”，统一显示“观战”，头像给一个观战眼 */
function rankChipOf(p) {
  if (!p) return '';
  const r = p.r || p.role || '';
  if (p.spect || r === 'pending' || r === 'spectator') return '<span class="chip spec">观战</span>';
  return roleChip(r);
}
function rankAvOf(p) {
  const role = (p && (p.r || p.role)) || '';
  const rc = p ? (p.rc || '') : '';
  if (p && (p.spect || role === 'pending' || role === 'spectator') && !(rc && rc !== 'cat' && rc !== 'mouse')) {
    return '<span class="av-eye">👁</span>';
  }
  return roleAvatar(role, rc);
}
function rankRoleText(p) {
  const role = (p && (p.r || p.role)) || '';
  if (p && (p.spect || role === 'pending' || role === 'spectator')) return '观战中';
  return ROLE_NAMES[p && (p.rc || '')] || '';
}
function isMine(p) { return !!(p && p.id && p.id === meId()); }
function roleAvatar(r, rc) {
  const code = rc && rc !== 'cat' && rc !== 'mouse' ? rc : '';
  const fallback = r === 'cat' ? '/assets/avatar-cat.webp' : '/assets/avatar-mouse.webp';
  const src = code ? `/assets/roles/${code}.webp` : fallback;
  return `<img src="${src}" alt="${roleName(r)}" loading="lazy" decoding="async" onerror="this.onerror=null;this.src='${fallback}'">`;
}
function initialOf(name) { const s = String(name == null ? '?' : name).trim(); return Array.from(s)[0] || '?'; }
function initialAvatar(name, role) { return `<span class="ini-av ${role === 'cat' ? 'cat' : 'mouse'}">${esc(initialOf(name))}</span>`; }
function avatarSrc(r) { return r === 'cat' ? '/assets/avatar-cat.png' : r === 'mouse' ? '/assets/avatar-mouse.png' : '/assets/avatar-mouse.png'; }
function avatarImg(r, cls) { return `<img class="${cls || ''}" src="${avatarSrc(r)}" alt="${roleName(r)}头像"/>`; }

/* ===== 角色目录（与 roles.js 保持一致，仅用于前端展示与下拉） ===== */
const ROLE_UI = {
  cat: [
    { code: 'clone', name: '分身猫', icon: '🐾', tag: '放分身抢奶酪，三次命中扣命' },
    { code: 'nightmare', name: '梦魇猫', icon: '🌑', tag: '前期一次、中后期一次，只压暗圈外' },
    { code: 'mao', name: '破坏猫', icon: '🧶', tag: '破坏黄油，鼠必须停下来修' },
    { code: 'trap', name: '陷阱猫', icon: '🪤', tag: '鼠越多夹越多，冷却 10 秒，可回收' },
    { code: 'laser', name: '激光猫', icon: '🔺', tag: '跑满 1.5 公里，摇杆划线发射 600 米激光' }
  ],
  mouse: [
    { code: 'white', name: '小白鼠', icon: '🧀', tag: '吃奶酪解锁逃生本能' },
    { code: 'shy', name: '胆小鼠', icon: '🫣', tag: '前期 160 / 后期 140 米隐身圈' },
    { code: 'engineer', name: '工程鼠', icon: '🔧', tag: '偷油速度翻倍，搬空得无敌盾' },
    { code: 'southern', name: '拳击鼠', icon: '🥊', tag: '跑满 1.5 公里，一拳打停猫' },
    { code: 'toy', name: '玩具鼠', icon: '🧸', tag: '放 4 分钟假老鼠，冷却 60 秒' },
    { code: 'king', name: '鼠王', icon: '👑', tag: '三条命，庇护 60 米内的鼠' }
  ]
};
const ROLE_NAMES = { random: '随机角色' };
ROLE_UI.cat.concat(ROLE_UI.mouse).forEach((x) => { ROLE_NAMES[x.code] = x.name; });
/* 选角专用卡：随机是伪角色，不占真实配额，可在满员时当中转释放角色 */
const ROLE_PICK = {
  cat: [{ code: 'random', name: '随机角色', icon: '🎲', tag: '开局随机；可先选中转释放角色', desc: '五个猫角色满员时，两人可先点随机释放各自角色，再互换。开局自动分配未占用的猫角色。' }].concat(ROLE_UI.cat),
  mouse: [{ code: 'random', name: '随机角色', icon: '🎲', tag: '开局随机；没选角色默认随机', desc: '可先选中转释放自己的鼠角色，再和队友互换。开局在可用鼠角色里自动分配。' }].concat(ROLE_UI.mouse)
};
/* 规则页角色说明：头像 + 完整介绍，按猫/鼠分组 */
const ROLE_GUIDE_DESC = {
  clone: '放一只同名假猫，假猫不淘汰鼠；同一只鼠被假猫命中 3 次直接扣命，还会吃掉鼠的奶酪/蓄力。',
  nightmare: '前期可用一次，中后期可用一次；只把圈外的地图像素压暗，圈内头像正常显示，每个人（包括自己）都能看见自己头像。梦魇持续期间，自己的抓捕半径默认额外 +15 米，自己的视野为 150 米，除梦魇外的其他人视野为 100 米。',
  mao: '靠近黄油引导破坏，成功后该块黄油保留原图标并标白色「破」字，鼠必须停下修复；破坏完成只获得 1 个狩猎本能道具，拾取后直接出现在下方道具行，点一下就能用。',
  trap: '鼠越多夹子越多；鼠踩中会被锁定 360 秒并扩大该猫抓捕范围。鼠夹有菱形外框，老鼠走到 20 米内才看得见；陷阱猫走到自己鼠夹 25 米内可回收，冷却 10 秒。',
  laser: '跑满 1.5 公里蓄力，拖摇杆选平面方向；激光默认长 600 米，前 1/3 直接扣命且不标记，后 2/3 每次标记 1/2、累计 2 次扣 1 条命；预警前期 6 秒、中后期 5 秒，发射后路径固定不再跟随。',
  white: '吃自己的常驻奶酪，攒满后发动逃生本能：连续乱跳并避开猫，跳完进冷却。',
  shy: '以头像为中心显示隐身圈，自己始终能看见自己；猫只有进入圈内才看得见你，前期 160 米、后期 140 米。圈内有猫时，头像旁出现红色箭头并显示猫的数量。',
  engineer: '同块黄油偷速翻倍；搬空一块获得无敌盾，只有 1 条命、不刷额外生命；工程鼠不会触发鼠夹。',
  southern: '累计移动 1.5 公里获得拳击：100 米内猫禁攻 30 秒，猫被打中时抓捕按钮变成“被打中了，不能攻击”。',
  toy: '在地图指定位置放一只存在 240 秒（4 分钟）的假老鼠，最远离自己 400 米；放完立刻进入 60 秒冷却，技能按钮显示剩余冷却秒数；假老鼠使用放出者当前角色头像，只有鼠方能看到“假”字角标，猫方看到的是正常鼠；猫或分身抓到后会识破并让它消失。',
  king: '唯一角色，3 条命；60 米内除工程鼠外每只鼠获得一次致命伤害豁免：普通抓捕、激光扣命、第 3 次分身命中都能挡下，触发后失去这次庇护。鼠王掉命不复活、不无敌，直接扣下一条命；只剩 1 条命时，庇护圈内有第二条命的鼠（通常只有工程鼠）会自愿献命挡下这次抓捕。鼠王阵亡后，所有鼠失去额外生命，并且全鼠偷油速度 -30%、持续 5 分钟。'
};
function roleCodeOf(p) {
  if (!p) return 'white';
  return p.rc || p.av || (p.r === 'cat' ? 'clone' : 'white');
}
function roleNameOf(p) { return ROLE_NAMES[roleCodeOf(p)] || roleName(p && p.r); }
function roleAvatarP(p, cls) {
  if (p && p.decoy) {
    const fakeCode = (p.av && p.av !== 'fake') ? p.av : (p.rc && p.rc !== 'fake' ? p.rc : 'toy');
    return `<span class="fake-av"><img class="${cls || 'role-av'}" src="/assets/roles/${fakeCode}.webp" alt="${ROLE_NAMES[fakeCode] || '假老鼠头像'}" loading="lazy" decoding="async" onerror="this.onerror=null;this.src='/assets/avatar-mouse.webp'"><em>假</em></span>`;
  }
  const code = roleCodeOf(p);
  const fb = avatarSrc(p && p.r);
  return `<img class="${cls || 'role-av'}" src="/assets/roles/${code}.webp" alt="${ROLE_NAMES[code] || '头像'}" loading="lazy" decoding="async" onerror="this.onerror=null;this.src='${fb}'">`;
}
function meId() { return S.me && S.me.id; }
function isHost() { return S.room && S.me && S.room.hostId === S.me.id; }
function canSetHostRole() { return isHost() && S.room && S.room.phase === 'lobby'; }
async function setHostRole(role, btn) {
  if (!canSetHostRole()) return toast('只有房主在准备阶段能切换身份', 'bad');
  role = role === 'spectator' ? 'spectator' : 'pending';
  const done = setBtnBusy(btn, role === 'spectator' ? '切观战中…' : '切参战中…');
  try {
    const d = await api('/api/hostrole', { code: S.code, id: S.me.id, role });
    if (S.room) S.room.hostRole = d.role;
    if (S.meInfo) S.meInfo.spectator = !!d.spectator;
    const h = $('#host-role');
    if (h) h.value = d.role;
    toast(d.spectator ? '已切换为观战：不占人数、不参与分钱' : '已切回参战：开局时自动分配猫/鼠', 'good');
    renderLobby();
  } catch (e) { toast(e.message, 'bad'); }
  finally { done(); }
}
function myPlayer() { return S.players.find((p) => p.id === meId()); }
function myRole() { const p = myPlayer(); return p ? p.r : (S.room && S.room.phase === 'lobby' ? 'pending' : 'mouse'); }
function myTestRole() { return myRole() === 'cat' ? 'cat' : 'mouse'; }

/* WGS84 -> GCJ02（高德瓦片是火星坐标，必须换算，否则偏移几百米） */
function wgs2gcj(lat, lng) {
  const a = 6378245.0, ee = 0.00669342162296594323;
  function out(lat, lng) { return lng < 72.004 || lng > 137.8347 || lat < 0.8293 || lat > 55.8271; }
  function tfLat(x, y) {
    let r = -100.0 + 2.0 * x + 3.0 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * Math.sqrt(Math.abs(x));
    r += (20.0 * Math.sin(6.0 * x * Math.PI) + 20.0 * Math.sin(2.0 * x * Math.PI)) * 2.0 / 3.0;
    r += (20.0 * Math.sin(y * Math.PI) + 40.0 * Math.sin(y / 3.0 * Math.PI)) * 2.0 / 3.0;
    r += (160.0 * Math.sin(y / 12.0 * Math.PI) + 320 * Math.sin(y * Math.PI / 30.0)) * 2.0 / 3.0;
    return r;
  }
  function tfLng(x, y) {
    let r = 300.0 + x + 2.0 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * Math.sqrt(Math.abs(x));
    r += (20.0 * Math.sin(6.0 * x * Math.PI) + 20.0 * Math.sin(2.0 * x * Math.PI)) * 2.0 / 3.0;
    r += (20.0 * Math.sin(x * Math.PI) + 40.0 * Math.sin(x / 3.0 * Math.PI)) * 2.0 / 3.0;
    r += (150.0 * Math.sin(x / 12.0 * Math.PI) + 300.0 * Math.sin(x / 30.0 * Math.PI)) * 2.0 / 3.0;
    return r;
  }
  if (out(lat, lng)) return [lat, lng];
  let dLat = tfLat(lng - 105.0, lat - 35.0), dLng = tfLng(lng - 105.0, lat - 35.0);
  const radLat = lat / 180.0 * Math.PI;
  let magic = Math.sin(radLat);
  magic = 1 - ee * magic * magic;
  const sm = Math.sqrt(magic);
  dLat = (dLat * 180.0) / ((a * (1 - ee)) / (magic * sm) * Math.PI);
  dLng = (dLng * 180.0) / (a / sm * Math.cos(radLat) * Math.PI);
  return [lat + dLat, lng + dLng];
}
/* 高德底图使用 GCJ02，所有 WGS84 玩家/道具坐标上地图前统一转换 */
function mapLL(lat, lng) { return wgs2gcj(lat, lng); }
/* GCJ02 -> WGS84 */
function gcj2wgs(lat, lng) {
  // GCJ-02 -> WGS84：迭代反算，避免直接反减造成的几十米偏差
  let wlat = lat, wlng = lng;
  for (let i = 0; i < 4; i++) {
    const g = wgs2gcj(wlat, wlng);
    wlat += lat - g[0];
    wlng += lng - g[1];
  }
  return [wlat, wlng];
}

/* ================= API ================= */
async function api(path, body, opt) {
  opt = opt || {};
  const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctl ? setTimeout(() => ctl.abort(), opt.timeout || 18000) : null;
  try {
    const res = await fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body || {}),
      signal: ctl ? ctl.signal : undefined
    });
    let data = {};
    try { data = await res.json(); } catch (e) {}
    if (!data.ok) throw new Error(data.err || (res.status >= 500 ? `服务器暂时繁忙（${res.status}），请稍后重试` : `请求失败（${res.status}）`));
    return data;
  } catch (e) {
    if (e && e.name === 'AbortError') throw new Error('服务器响应超时，请稍后重试');
    if (e && e.name === 'TypeError') throw new Error('网络或服务器连接失败，请检查网络后重试');
    throw e;
  } finally {
    if (timer) clearTimeout(timer);
  }
}
/* 按钮即时反馈：先变灰并显示“处理中…”，避免重复点击放大卡顿 */
function setBtnBusy(el, text) {
  if (!el) return () => {};
  const old = el.textContent;
  el.classList.add('busy');
  el.setAttribute('aria-busy', '1');
  if (text) el.textContent = text;
  return () => {
    el.classList.remove('busy');
    el.removeAttribute('aria-busy');
    if (text) el.textContent = old;
  };
}
function copyText(text) {
  const t = String(text || '');
  if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(t);
  return new Promise((resolve, reject) => {
    try {
      const ta = document.createElement('textarea');
      ta.value = t; ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.appendChild(ta); ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      ok ? resolve() : reject(new Error('复制失败'));
    } catch (e) { reject(e); }
  });
}

/* ================= 首页 ================= */
function renderEmojis() { /* 头像固定为猫 / 鼠，由服务端按角色下发 */ }
function setLoc(text, kind) {
  const dot = $('#loc-status .dotst');
  dot.className = 'dotst' + (kind ? ' ' + kind : '');
  $('#loc-text').textContent = text;
}
function showLocGuide(on, mode) {
  const el = $('#loc-guide');
  if (!el) return;
  const b = el.querySelector('.lg-main b');
  const s = el.querySelector('.lg-main span');
  const btn = $('#btn-loc-guide');
  const m = mode || (S.bgGuide ? 'bg' : (S.locApprox ? 'approx' : 'perm'));
  if (b && s) {
    if (m === 'approx') {
      b.textContent = '必须选择“精确位置”';
      s.textContent = '你现在给的是大致位置（模糊定位），会一直漂移。安卓 12 以上请在权限弹窗或系统设置里改成“精确位置”，不要选“大致位置”。';
      if (btn) btn.textContent = '去设置';
    } else if (m === 'bg') {
      b.textContent = '建议开启“始终允许”定位';
      s.textContent = '锁屏或切到抖音后想继续上报位置，请到设置 → 权限 → 位置信息，把定位改成“始终允许 / 允许所有时间”。';
      if (btn) btn.textContent = '去设置';
    } else {
      b.textContent = '定位还没开';
      s.textContent = '请允许猫鼠游戏使用定位；已允许的再到系统设置改成“始终允许”，锁屏和切后台才不会掉线。';
      if (btn) btn.textContent = '去开启';
    }
  }
  if (m === 'bg' && on) S.bgGuide = true;
  const visible = on || (S.bgGuide && !S.locApprox && !S.locApproxNative);
  el.classList.toggle('hidden', !visible);
}
function markApprox(native) {
  S.locApprox = true;
  if (native) S.locApproxNative = true;
  setLoc(native ? '当前是模糊定位 · 必须改成“精确位置”' : '定位异常 · 请选择“精确位置”，不要用大致位置', 'bad');
  showLocGuide(true, 'approx');
}
function clearApprox() {
  S.locApprox = false; S.locApproxNative = false;
  if (S.bgGuide) showLocGuide(true, 'bg');
  else showLocGuide(false);
}
function reportLocAnomaly(type, text, acc) {
  if (!S.me || !S.code) return;
  const t = Date.now();
  if (t - (S.lastLocReportAt || 0) < 60000) return;
  S.lastLocReportAt = t;
  api('/api/locreport', { code: S.code, id: S.me.id, type, text, acc: acc == null ? null : Math.round(acc) }).catch(() => {});
}
function syncAndroidLocationMode() {
  if (!window.AndroidBridge) return;
  try {
    if (window.AndroidBridge.locationMode) {
      const m = String(window.AndroidBridge.locationMode() || '');
      if (m === 'approx') markApprox(true);
      else if (m === 'precise') clearApprox();
    }
    // 原生后台定位权限缺失时，首页常驻提示；点“去设置”直接打开应用权限页
    if (window.AndroidBridge.needsBackgroundLocation) {
      if (window.AndroidBridge.needsBackgroundLocation()) {
        S.bgGuide = true;
        showLocGuide(true, 'bg');
      } else {
        S.bgGuide = false;
        if (!S.locApprox && !S.locApproxNative) showLocGuide(false);
      }
    }
  } catch (e) {}
}
window.__androidLocApprox = () => markApprox(true);
window.__androidLocPrecise = () => clearApprox();
function checkEnv() {
  const isHttps = location.protocol === 'https:';
  $('#https-hint').innerHTML = isHttps
    ? '✅ 当前是加密连接，手机可以正常授权定位。首次打开如提示“证书无效”，点【高级 → 继续访问】。'
    : '⚠️ 当前不是 https，手机浏览器会禁止定位。请用启动窗口里给出的 https 地址访问。';
  $('#https-hint').className = 'foot-line' + (isHttps ? '' : ' warn');
}
function kalmanAxis(z, x, v, p00, p01, p11, dt, R, q) {
  const xp = x + v * dt;
  const p00p = p00 + dt * (2 * p01 + dt * p11) + (q * dt * dt * dt) / 3;
  const p01p = p01 + dt * p11 + (q * dt * dt) / 2;
  const p11p = p11 + q * dt;
  const S = p00p + R;
  const y = z - xp;
  const K0 = p00p / S, K1 = p01p / S;
  return {
    x: xp + K0 * y, v: v + K1 * y,
    p00: (1 - K0) * p00p, p01: (1 - K0) * p01p, p11: p11p - K1 * p01p,
    y, S
  };
}
/* 定位质量门槛：
   ≤30m 才算“精准”，30–60m 只做平滑，>60m（PC 的 IP/Wi-Fi 定位、室内网络定位）一律不上报、不移动。
   以前 150m 以内都照用，所以浏览器给个几百米误差的网络定位就会把玩家“丢”到别的地方。 */
const GPS_GOOD_ACC = 30;
const GPS_MAX_ACC = 60;
function geoInit(lat, lng, acc, t) {
  // 初始方差按实际精度截断，避免 ±149m 的首帧把卡尔曼初值放到几百米外
  const R = Math.min(acc, GPS_MAX_ACC) * Math.min(acc, GPS_MAX_ACC);
  S.geo = {
    lat, lng, vlat: 0, vlng: 0,
    pLat: R, pLng: R, pvLat: 0, pvLng: 0, vLatVar: 1, vLngVar: 1,
    ts: t, bad: 0, still: 0, acc, fixes: 1
  };
  S.geoPending = null;
  S.geoAlt = null;
}
/* 第一次锁定/疑似换位置时，必须连续两帧落在同一小片区域才采用 */
function confirmCandidate(lat, lng, acc, t) {
  const p = S.geoPending;
  const near = p && haversine(p.lat, p.lng, lat, lng) <= Math.max(30, Math.min(acc, 60));
  if (near) { geoInit(lat, lng, Math.min(acc, p.acc), t); return true; }
  S.geoPending = { lat, lng, acc, t };
  return false;
}
function updateAccCircle() {
  // 不再画“定位精度蓝圈”：手机进游戏时 GPS 还在收敛，圈会忽大忽小，玩家以为是游戏元素。
  // 精度信息仍然显示在底部状态条（±Xm）里。
  if (S.accCircle) {
    try { S.map && S.map.removeLayer(S.accCircle); } catch (e) {}
    S.accCircle = null;
  }
}
function onGeo(pos) {
  const c = pos.coords;
  const t = Date.now();
  if (!isFinite(c.latitude) || !isFinite(c.longitude)) return;
  const rawAcc = Number(c.accuracy);
  const acc = Math.max(3, rawAcc > 0 ? rawAcc : 8);
  S.gpsAcc = acc;
  // 安卓只给了“大致位置”：必须去设置改成精确位置，否则一律不上报
  if (S.locApproxNative) {
    markApprox(true);
    reportLocAnomaly('approx', '权限仍是“大致位置”，已停止上报', acc);
    return;
  }
  // 精度太差：只提示，不动位置、不上报。这是浏览器把玩家丢到别处的主要原因。
  if (acc > GPS_MAX_ACC) {
    S.gpsOk = false;
    setLoc(`定位不准 ±${Math.round(acc)}m · 已暂停上报，请走到室外空旷处`, 'bad');
    reportLocAnomaly('weak', `定位精度 ±${Math.round(acc)}m，超出 ${GPS_MAX_ACC}m，已忽略该定位`, acc);
    return;
  }
  if (!S.geo) {
    // 首次定位：先确认两帧，避免一条网络定位就把人放到几公里外
    if (!confirmCandidate(c.latitude, c.longitude, acc, t)) {
      setLoc(`正在确认定位 ±${Math.round(acc)}m · 请稍等`, 'bad');
      return;
    }
    S.gpsOk = true; S.locReported = false;
    if (S.locApprox) clearApprox();
    showLocGuide(false);
  } else {
    const g = S.geo;
    const dt = Math.min(6, Math.max(0.2, (t - g.ts) / 1000));
    // 精度越好越信任原始 GPS；精度差时加大平滑，减少漂移
    const q = acc <= 10 ? 0.45 : (acc <= GPS_GOOD_ACC ? 0.8 : 1.4);
    const R = acc * acc;
    const xp = g.lat + g.vlat * dt, yp = g.lng + g.vlng * dt;
    const sLat = g.pLat + dt * (2 * g.pvLat + dt * g.vLatVar) + (q * dt * dt * dt) / 3 + R;
    const sLng = g.pLng + dt * (2 * g.pvLng + dt * g.vLngVar) + (q * dt * dt * dt) / 3 + R;
    const yLat = c.latitude - xp, yLng = c.longitude - yp;
    const norm = (yLat * yLat) / sLat + (yLng * yLng) / sLng;
    const jump = haversine(xp, yp, c.latitude, c.longitude);
    const jumpFromLast = haversine(g.lat, g.lng, c.latitude, c.longitude);
    const speed = jumpFromLast / Math.max(0.5, dt);
    if (acc <= GPS_GOOD_ACC && acc + 10 < g.acc && jumpFromLast > 15) {
      // 精度从“很宽”收敛到“很准”，且位置明显变化：按新精度重锚
      geoInit(c.latitude, c.longitude, acc, t);
    } else if (jumpFromLast > 40 && acc > 12) {
      // 突然跑出 40 米以上：先当成漂移/网络定位。连续两帧都落在新位置才承认是真人移动
      const alt = S.geoAlt;
      const sameAlt = alt && haversine(alt.lat, alt.lng, c.latitude, c.longitude) <= Math.max(30, acc);
      if (!sameAlt) {
        S.geoAlt = { lat: c.latitude, lng: c.longitude, t };
        g.bad += 1;
        if (g.bad < 2) return;
      }
      geoInit(c.latitude, c.longitude, acc, t);
    } else {
      const outlier = (jump > 18 && norm > 10) || (speed > 22 && jumpFromLast > 12 && acc > 8);
      if (outlier) {
        g.bad += 1;
        if (g.bad < 3) return;
        geoInit(c.latitude, c.longitude, acc, t);
      } else {
        g.bad = 0;
        S.geoAlt = null;
        const latR = kalmanAxis(c.latitude, g.lat, g.vlat, g.pLat, g.pvLat, g.vLatVar, dt, R, q);
        const lngR = kalmanAxis(c.longitude, g.lng, g.vlng, g.pLng, g.pvLng, g.vLngVar, dt, R, q);
        g.lat = latR.x; g.vlat = latR.v; g.pLat = latR.p00; g.pvLat = latR.p01; g.vLatVar = latR.p11;
        g.lng = lngR.x; g.vlng = lngR.v; g.pLng = lngR.p00; g.pvLng = lngR.p01; g.vLngVar = lngR.p11;
        g.ts = t; g.acc = acc;
        // 站着不动时速度归零，位置钉住不抖
        g.still = jump < 2.2 ? g.still + 1 : 0;
        if (g.still >= 3) { g.vlat = 0; g.vlng = 0; }
      }
    }
  }
  const g = S.geo;
  if (!g) return;
  S.gpsOk = true; S.locReported = false;
  if (S.locApprox) clearApprox();
  showLocGuide(false);
  S.lastPos = { lat: g.lat, lng: g.lng, acc: Math.round(acc) };
  if (acc <= 15) setLoc(`定位精准 ±${Math.round(acc)}m · 已稳定`, 'ok');
  else if (acc <= GPS_GOOD_ACC) setLoc(`定位正常 ±${Math.round(acc)}m · 已平滑`, 'ok');
  else setLoc(`定位一般 ±${Math.round(acc)}m · 只能大致参考，建议到空旷处`, 'bad');
  updateAccCircle();
  maybeSendPos(false);
}
function reportLocOff() {
  if (S.locReported || !S.me || !S.room) return;
  if (S.room.phase !== 'run' && S.room.phase !== 'hide') return;
  S.locReported = true;
  api('/api/locwarn', { code: S.code, id: S.me.id, kind: 'permission' }).then((r) => {
    if (r && r.warnings) toast(`⚠️ 已记录一次关闭定位（第 ${r.warnings}/3 次），管理员会收到提醒`, 'bad');
  }).catch(() => {});
}

function onGeoErr(err) {
  S.gpsOk = false;
  S.locDenied = err.code === 1;
  if (err.code === 1) { showLocGuide(true); reportLocOff(); }
  const gb = $('#btn-gps'); if (gb) gb.textContent = S.locDenied ? '去设置' : '重新定位';
  const map = {
    1: '定位被拒绝：请在浏览器设置里允许本页定位，并确认点过“继续访问”',
    2: '暂时定位不到：走到室外空旷处，关掉省电模式再试',
    3: '定位超时：检查是否开了省电/低电量模式'
  };
  setLoc(map[err.code] || '定位失败', 'bad');
}
/* 安卓原生权限被拒/后台权限缺失时，走网页内非阻塞提醒 */
window.__androidLocErr = (code) => { try { onGeoErr({ code: Number(code) || 1 }); } catch (e) {} };
window.__androidBgGuide = () => { S.bgGuide = true; showLocGuide(true, 'bg'); };
window.__androidBgGranted = () => { S.bgGuide = false; if (!S.locApprox && !S.locApproxNative) showLocGuide(false); };
function startWatch() {
  syncAndroidLocationMode();
  // 安卓 App 内：用原生前台定位服务，切到抖音/锁屏后仍然持续上报
  if (window.AndroidBridge && window.AndroidBridge.startLocation) {
    window.__androidLoc = (lat, lng, acc) => {
      onGeo({ coords: { latitude: Number(lat), longitude: Number(lng), accuracy: Number(acc) }, timestamp: Date.now() });
    };
    window.__androidTick = () => { try { maybeSendPos(true); } catch (e) {} };
    try { window.AndroidBridge.startLocation(); } catch (e) {}
    if (S.locApproxNative) {
      markApprox(true);
    } else {
      setLoc('后台定位已开启', 'ok');
    }
    return;
  }
  if (!navigator.geolocation) { setLoc('这台设备/浏览器不支持定位', 'bad'); return; }
  if (S.watchId != null) return;
  if (!S.gpsSamples) S.gpsSamples = [];
  S.watchId = navigator.geolocation.watchPosition(onGeo, onGeoErr, {
    enableHighAccuracy: true, maximumAge: 0, timeout: 12000
  });
}
function calibrateGPS() {
  // 点“重新定位”同时恢复地图跟随，并把视野拉回自己
  S.mapFollow = true;
  S.mapSelfCentered = false;
  S.lastFollowPos = null;
  if (S.locApproxNative) {
    markApprox(true);
    if (window.AndroidBridge && window.AndroidBridge.openLocationSettings) {
      try { window.AndroidBridge.openLocationSettings(); return; } catch (e) {}
    }
    toast('请在系统设置里把定位权限改成“精确位置”', 'bad');
    return;
  }
  if (S.locDenied) {
    showLocGuide(true);
    if (window.AndroidBridge && window.AndroidBridge.openLocationSettings) {
      try { window.AndroidBridge.openLocationSettings(); return; } catch (e) {}
    }
    toast('请在浏览器地址栏的锁/设置里，把“位置”改成允许，再回来点“去开启”', 'bad');
    return;
  }
  if (window.AndroidBridge && window.AndroidBridge.startLocation) {
    try { window.AndroidBridge.startLocation(); } catch (e) {}
    setLoc('正在重新定位…', '');
    return;
  }
  if (!navigator.geolocation) return;
  setLoc('正在重新定位…', '');
  navigator.geolocation.getCurrentPosition(onGeo, onGeoErr, {
    enableHighAccuracy: true, maximumAge: 0, timeout: 20000
  });
}
function maybeSendPos(force) {
  if (!S.me || !S.lastPos || !S.room) return;
  if (S.meInfo && S.meInfo.spectator) return;
  if (S.locApproxNative) return;
  // 管理员测试局使用摇杆，不用真实 GPS 覆盖测试位置
  // 测试局只有正在推摇杆时才屏蔽真实 GPS；不推摇杆时仍可正常走路测试定位
  if (S.room.testMode && isHost() && S.testJoyActive) return;
  const t = Date.now();
  const moved = S.lastSent ? haversine(S.lastSent.lat, S.lastSent.lng, S.lastPos.lat, S.lastPos.lng) : 999;
  if (!force && t - S.lastSendAt < 2000 && moved < 2) return;
  S.lastSendAt = t;
  S.lastSent = { ...S.lastPos };
  api('/api/pos', { code: S.me.code, id: S.me.id, ...S.lastPos }).then((r) => {
    if (r && r.picked && r.types && r.types.length) {
      clearPickedItemMarkers(r.types);
      const names = r.types.map((t) => (ITEM_META[t] || {}).label || '道具').join('、');
      toast(`🎁 捡到 ${names}`, 'good');
      vibrate(80);
    }
    if (r && r.holdClamped) {
      warnHoldLeave(r && r.holdWarn);
    }
  }).catch(() => {});
}

/* ================= 进入/恢复 ================= */
async function enterRoom(code, id, host) {
  S.adminObserver = null;
  document.body && document.body.classList.remove('admin-observer');
  const oldTip = $('#admin-observer-tip'); if (oldTip) oldTip.remove();
  S.code = code;
  S.me = { code, id, host: !!host };
  S.lastGateOpen = false;
  S.lastOilBarrels = -1;
  S.endDismissed = false;
  S.exitingRoom = false;
  S.testPos = null;
  S.viewPlayerId = '';
  S.viewAs = 'both';
  S.enemyView = false;
  S.memberView = false;
  document.body && document.body.classList.remove('member-view');
  S.laserAimDeadline = 0;
  S.dualOil = false;
  S.roleTab = null; S.roleSig = ''; S.lastRole = '';
  S.spectDismissed = false;
  S.fxSig = '';
  // 换房间时必须连底部按钮区的 DOM 一起清掉：只把签名置空的话，下一帧若算出空面板（鼠王/胆小鼠等被动角色）
  // 就会和空签名相等而跳过写入，把上一局（尤其是总测试局）留下的「抓捕 / 假分身」猫操作台留在屏幕上。
  S.actionSig = '__boot__';
  const actionRowReset = $('#action-row');
  if (actionRowReset) actionRowReset.innerHTML = '';
  S.fineSig = '';
  S.timerSig = '';
  store.set(S.me);
  const st = await api('/api/state', { code, id });
  applyState(st.state);
  openStream();
  go('lobby');
  startWatch();
  maybeSendPos(true);
}

function openStream() {
  if (S.es) { try { S.es.close(); } catch (e) {} }
  const adminQ = S.adminObserver
    ? `&adminToken=${encodeURIComponent(adminToken() || '')}`
    : '';
  const es = new EventSource(`/api/stream?room=${encodeURIComponent(S.code)}&id=${encodeURIComponent(S.me.id)}&view=${encodeURIComponent(S.viewAs || 'both')}&viewId=${encodeURIComponent(S.viewPlayerId || '')}${adminQ}`);
  S.es = es;
  es.onmessage = (e) => {
    try { applyState(JSON.parse(e.data)); } catch (err) {}
  };
  es.onerror = () => {
    try { es.close(); } catch (e) {}
    if (S.es === es) S.es = null;
    setTimeout(() => { if (S.me && S.code && !S.es && S.screen !== 'home') openStream(); }, 2500);
  };
}

function chatTick() {
  const list = S.chat || [];
  const lastT = list.length ? list[list.length - 1].t : 0;
  if (!S.chatInited) { S.chatInited = true; S.lastChatT = lastT; return; }
  const fresh = list.filter((m) => m.t > (S.lastChatT || 0));
  if (!fresh.length) return;
  S.lastChatT = lastT;
  // 系统长说明不再弹大段浮层：只保留在消息记录里，重要阶段统一走顶部全图播报。
  const m = [...fresh].reverse().find((x) => !x.silent && (!x.sys || x.text.length <= 62));
  if (!m) { S.chatInited = true; return; }
  const prefix = m.sys ? '' : `${m.e || ''} ${m.n}：`;
  toast(`${prefix}${m.text}`, m.evt ? 'good' : '');
  if (m.evt || m.sys) {  vibrate(40); }
  S.chatInited = true;
}

const UI_ALPHA_TARGETS = [
  ['#scr-game .hud-top', 'ui-surface-dark'],
  ['#scr-game .hud-bottom', 'ui-surface-hud'],
  ['#scr-game .top-broadcast', 'ui-surface-dark'],
  ['#scr-game .banner', 'ui-surface-paper'],
  ['#scr-game .oob', 'ui-surface-oob'],
  ['#scr-game .notice-stack > *', 'ui-surface-dark'],
  ['#scr-game .spect-card', 'ui-surface-dark'],
  ['#scr-game .revive-card', 'ui-surface-paper'],
  ['#scr-game .nightmare-count', 'ui-surface-nightmare'],
  ['#scr-game .oil-action', 'ui-surface-deep'],
  ['#scr-game .fine', 'ui-surface-fine'],
  ['#scr-game #test-toolbar', 'ui-surface-dark'],
  ['#scr-game #persp-bar', 'ui-surface-deep'],
  ['#scr-game .test-role-bar', 'ui-surface-deep'],
  ['#scr-game #btn-locate', 'ui-surface-deep']
];

function applyUiAlphaLayers() {
  for (const [sel, surface] of UI_ALPHA_TARGETS) {
    for (const el of document.querySelectorAll(sel)) {
      el.classList.add('ui-alpha-host');
      for (const c of ['ui-surface-dark', 'ui-surface-paper', 'ui-surface-danger', 'ui-surface-oob', 'ui-surface-deep', 'ui-surface-fine', 'ui-surface-nightmare', 'ui-surface-hud']) {
        el.classList.remove(c);
      }
      el.classList.add(el.classList.contains('danger') ? 'ui-surface-danger' : surface);
      for (const child of Array.from(el.children)) {
        if (child.classList && child.classList.contains('ui-alpha-bg')) child.remove();
      }
    }
  }
}

function applyUiOpacity() {
  const raw = Number(S.room && S.room.uiOpacity);
  const v = Number.isFinite(raw) && raw > 0 ? Math.max(0.4, Math.min(1, raw)) : 0.5;
  if (document.body) document.body.style.setProperty('--ui-alpha', String(Math.round(v * 100) / 100));
  applyUiAlphaLayers();
}
function applyState(st) {
  S.room = st.room;
  /* 测试台只在真正的测试局里存在：房间不是 testMode 时，强制关掉 testDual，
     避免同一个房间码从「总测试」重开成正式局后，房主还看到猫/鼠两块操作面板。 */
  if (S.room) S.room.testDual = !!(S.room.testMode && S.room.testDual);
  applyUiOpacity();
  // traps / lasers 在 state 顶层下发，不能挂在 room 上找
  S.traps = st.traps || [];
  S.lasers = st.lasers || [];
  const endedClose = st.room.closedBy === 'game-end';
  if (st.room.closed && !endedClose && !S.closedToast) {
    S.closedToast = true;
    toast('🔒 管理员已关闭这个房间', 'bad');
  }
  if (!st.room.closed || endedClose) S.closedToast = false;
  syncTopBroadcast(st);
  S.meInfo = st.me || {};
  const mrNow = (st.me && st.me.role) || '';
  if (mrNow && mrNow !== 'pending' && S.lastRole && mrNow !== S.lastRole) {
    S.roleTab = mrNow; S.roleSig = '';
  }
  S.lastRole = mrNow;
  S.players = st.players;
  S.persp = st.persp || null;
  if (!S.testJoyActive) {
    const selfRow = (S.players || []).find((p) => p.id === meId());
    if (selfRow && selfRow.lat != null) S.testPos = { lat: selfRow.lat, lng: selfRow.lng };
  }
  S.testInfo = st.test || null;
  if (S.testInfo && S.testInfo.viewId) {
    S.viewPlayerId = S.testInfo.viewId;
    S.viewAs = S.testInfo.viewRole === 'mouse' ? 'mouse' : 'cat';
    S.actionSig = '';
  }
  if (S.testInfo) {
    if (S.testInfo.cat && S.testInfo.cat.lat != null) S.testCatPos = { lat: S.testInfo.cat.lat, lng: S.testInfo.cat.lng };
    if (S.testInfo.mouse && S.testInfo.mouse.lat != null) S.testMousePos = { lat: S.testInfo.mouse.lat, lng: S.testInfo.mouse.lng };
  }
  S.chat = st.chat || [];
  S.items = st.items || [];
  S.allItems = st.allItems || [];
  S.notices = st.notices || [];
  S.offset = st.now - Date.now();
  S.remaining = st.room.remaining;
  S.remainingAt = Date.now();
  const oilState = st.room && st.room.oil;
  if (oilState && oilState.final && !S.lastFinalOpen) {
    S.lastFinalOpen = true;
    const finalMin = Math.max(5, Math.round((Number(oilState.finalDuration) || 300000) / 60000));
    toast(`🚨 进入 ${finalMin} 分钟狂暴终局！猫已狂暴；鼠需偷满目标油量，且至少 1 只鼠存活`, 'bad');
    vibrate([100, 60, 100, 60, 140]);
  }
  if (!oilState || !oilState.final) S.lastFinalOpen = false;
  const barrels = st.room && st.room.oil ? (st.room.oil.barrelsDone || 0) : 0;
  if (S.lastOilBarrels >= 0 && barrels > S.lastOilBarrels) {
    toast(`🧈 已搬空 ${barrels}/${(st.room.oil && st.room.oil.barrelCount) || 0} 块黄油`, 'good');
    vibrate(50);
  }
  S.lastOilBarrels = barrels;
  const meInfo = st.me || {};
  if (meInfo.role === 'mouse' && S.lastCheeseCount >= 0 && (meInfo.cheese || 0) > S.lastCheeseCount) {
    toast(`🧀 吃到奶酪 +1 · ${meInfo.cheese}/${meInfo.cheeseNeed || 6}`, 'good');
  }
  S.lastCheeseCount = meInfo.role === 'mouse' ? (meInfo.cheese || 0) : -1;
  if (meInfo.cloneHitAt && meInfo.cloneHitAt !== S.lastCloneHit) {
    S.lastCloneHit = meInfo.cloneHitAt;
    const effect = meInfo.cloneLastEffect ? ` · ${meInfo.cloneLastEffect}` : '';
    const n = Number(meInfo.cloneCaughtCount || 0);
    const lostN = Number(meInfo.cloneLastLost || 0);
    // 只有小白鼠有“抢奶酪/没抢到奶酪”的反馈；其它鼠被分身命中只报命中与技能损耗。
    const cheeseHitN = meInfo.rc === 'white'
      ? `，${lostN > 0 ? `抢走 ${lostN} 块奶酪` : '没有抢到奶酪'}` : '';
    toast(`👻 假老鼠「${meInfo.cloneLastBy || '猫'}」命中你${cheeseHitN}${effect}${n ? ` · 累计被分身抓 ${n} 次` : ''}`, 'bad');
    vibrate([100, 60, 100]);
  }
  const testMouseInfo = st.test && st.test.mouse;
  if (st.room && st.room.testDual && S.viewAs === 'mouse' && testMouseInfo && testMouseInfo.cloneHitAt && testMouseInfo.cloneHitAt !== S.lastTestCloneHit) {
    S.lastTestCloneHit = testMouseInfo.cloneHitAt;
    const effect = testMouseInfo.cloneLastEffect ? ` · ${testMouseInfo.cloneLastEffect}` : '';
    const n = Number(testMouseInfo.cloneCaughtCount || 0);
    const lostT = Number(testMouseInfo.cloneLastLost || 0);
    const cheeseHitT = testMouseInfo.rc === 'white'
      ? `，${lostT > 0 ? `抢走 ${lostT} 块奶酪` : '没有抢到奶酪'}` : '';
    toast(`👻 假老鼠命中测试鼠${cheeseHitT}${effect}${n ? ` · 累计被分身抓 ${n} 次` : ''}`, 'bad');
    vibrate([100, 60, 100]);
  }
  const phase = st.room.phase;
  if (phase === 'lobby') S.stayLobby = false;
  if (S.screen === 'game') maybeAutoGameGuide();

  // 从结算页按返回后停在大厅，实时状态不能把大厅又拉回结算页
  if (phase === 'ended') {
    // 玩家从结算页连续返回、已回到大厅/首页后，实时状态不能再把页面拉回结算。
    if (S.endDismissed && S.screen !== 'end') {
      if (S.screen === 'lobby') renderLobby();
      return;
    }
    if (S.stayLobby && S.screen === 'lobby') { renderLobby(); return; }
    showEnd(); return;
  }
  if (phase !== 'ended') {
    S.endDismissed = false;
    if (S.screen === 'end') go('lobby');
  }

  chatTick();

  const meRisk = myPlayer();
  const dz = meRisk ? (meRisk.dz || 0) : 0;
  if (dz && dz !== S.lastDz) {
    vibrate(dz === 1 ? [150, 80, 150, 80, 150] : [80, 50, 80]);
  }
  S.lastDz = dz;

  // 用户从游戏页按返回后先停在大厅，不再被实时状态自动拉回游戏
  if (S.screen === 'lobby' && phase !== 'lobby' && !S.stayLobby) { go('game'); }
  if (S.screen === 'game') updateGame();
  if (S.screen === 'lobby') renderLobby();

  if (phase === 'run' && S.lastPhase === 'hide') {
    toast('🐱 猫队出发！', 'good');  vibrate([80, 60, 80]);
  }
  if (phase === 'hide' && S.lastPhase === 'lobby') {
    toast('🐭 老鼠先躲，猫队原地等待', 'good'); 
  }
  S.lastPhase = phase;

}

/* ================= 屏幕切换 ================= */
function renderScreen(screen) {
  if (screen !== 'home') window.scrollTo(0, 0);
  if (screen === 'home') { const hm = $('#scr-home'); if (hm) hm.scrollTop = 0; }
  ['home', 'lobby', 'game'].forEach((s) => {
    $('#scr-' + s).classList.toggle('hidden', s !== screen);
  });
  $('#scr-end').classList.add('hidden');
  if (screen === 'game') {
    initMap();
    S.mapFollow = true;
    S.mapSelfCentered = false;
    S.lastFollowPos = null;
    requestWakeLock();
    setTimeout(() => S.map && S.map.invalidateSize(), 60);
    updateGame();
    setTimeout(maybeAutoGameGuide, 280);
  }
  if (screen === 'lobby') renderLobby();
}

/* 手机返回键：屏幕一层一层退；首页不拦截，交给系统退出 */
function go(screen) {
  if (screen !== 'game') hideDangerOverlay();
  const prev = S.screen;
  if (screen === 'game') S.stayLobby = false;
  if (screen !== 'game') document.body.classList.remove('rage-on');
  if (screen === prev) { renderScreen(screen); return; }

  // 回到首页：清掉本次进入 App 后压入的屏幕历史，回到根记录。
  if (screen === 'home') {
    S.stayLobby = false;
    const depth = S.navDepth || 0;
    S.screen = 'home';
    S.navDepth = 0;
    renderScreen('home');
    refreshMyRoom();
    if (depth > 0) {
      S.navReset = depth;
      try { history.go(-depth); } catch (e) { S.navReset = 0; }
      setTimeout(() => { S.navReset = 0; }, 600);
    }
    return;
  }

  // 从游戏/结算回到大厅：这是返回上一层的动作，不再新增历史。
  if ((prev === 'game' || prev === 'end') && screen === 'lobby') {
    S.stayLobby = true;
    if (S.navDepth > 0) {
      S.allowScreenBack = 'lobby';
      S.screen = 'lobby';
      S.navDepth = Math.max(0, S.navDepth - 1);
      renderScreen('lobby');
      try { history.back(); } catch (e) { S.allowScreenBack = null; }
    } else {
      S.screen = 'lobby';
      renderScreen('lobby');
    }
    return;
  }

  // 向前进入大厅/游戏/结算：压一条屏幕历史。
  if (screen !== 'home') {
    try {
      history.pushState({ cmScreen: screen, cmLayer: 0 }, '', location.href);
      S.navDepth = (S.navDepth || 0) + 1;
    } catch (e) {}
  }
  S.screen = screen;
  if (screen !== 'game') {
    const fab = $('#trap-pick-fab');
    if (fab) fab.classList.add('hidden');
  }
  renderScreen(screen);
}

/* ================= 大厅 ================= */
function playerRowHTML(p, r, lobbyHost, isMe) {
  const tail = lobbyHost
    ? `<div class="seg"><button data-t="${p.id}" data-r="cat" class="${p.r === 'cat' ? 'on cat' : ''}">猫</button><button data-t="${p.id}" data-r="mouse" class="${p.r === 'mouse' ? 'on mouse' : ''}">鼠</button></div>`
    : `${roleChip(p.r)}<span class="mini" style="color:var(--gold2)">${esc(roleNameOf(p))}</span><span class="mini pz">¥${p.pz == null ? 0 : p.pz}${p.bn > 0 ? ` + 🎁${p.bn}` : ''}</span><span class="mini" style="width:40px;text-align:right">${p.lat != null ? '📍' : '—'}${p.off ? '离线' : ''}</span>`;
  const kick = lobbyHost && p.id !== r.hostId
    ? `<button class="kickx" data-kicklobby="${esc(p.id)}" title="把 ${esc(p.n)} 移出房间">移出</button>` : '';
  return `<div class="av ${p.r}">${roleAvatarP(p)}</div>
    <div class="nm"><span class="nmtxt">${esc(p.n)}</span>${isMe ? '<span class="me">你</span>' : ''}${p.id === r.hostId ? '<span class="me">房主</span>' : ''}${p.gst ? '<span class="gst-tag">嘉宾</span>' : ''}</div>
    ${tail}${kick}`;
}

/* 只更新变化了的成员卡片：切换猫/鼠时不再整列重建，避免闪烁和按钮闪动 */
function renderPlayerList(r) {
  const list = $('#player-list');
  if (!list) return;
  const lobbyHost = isHost() && r.phase === 'lobby';
  const keep = new Set();
  S.players.forEach((p) => {
    keep.add(p.id);
    let el = Array.prototype.find.call(list.children, (x) => x.dataset && x.dataset.pid === p.id);
    if (!el) {
      el = document.createElement('div');
      el.className = 'person';
      el.dataset.pid = p.id;
      list.appendChild(el);
    }
    const isMe = p.id === meId();
    const sig = [p.n, p.e, p.r, p.rc || '', p.pz, p.bn, p.lat != null ? 1 : 0, p.on ? 1 : 0, p.off ? 1 : 0,
      p.id === r.hostId ? 1 : 0, isMe ? 1 : 0, lobbyHost ? 1 : 0, p.gst ? 1 : 0].join('|');
    if (el.dataset.sig === sig) return;
    el.dataset.sig = sig;
    el.innerHTML = playerRowHTML(p, r, lobbyHost, isMe);
  });
  Array.prototype.slice.call(list.children).forEach((el) => {
    if (!el.dataset || !el.dataset.pid || !keep.has(el.dataset.pid)) el.remove();
  });
  if (!S.players.length) list.innerHTML = '<div class="mini">还没有人加入</div>';
}

/* ===== 选角：猫的房间 / 鼠的房间 ===== */
async function loadRoleCatalog(force) {
  if (!S.code || !S.me || !S.room || S.room.phase !== 'lobby') return;
  if (S.roleFetching) return;
  if (!force && S.roles && Date.now() - (S.rolesAt || 0) < 4000) return;
  S.roleFetching = true;
  try {
    const d = await api('/api/roles', { code: S.code, id: S.me.id });
    S.roles = d;
    S.rolesAt = Date.now();
    renderRolePicker();
    renderAdminBotPanel();
  } catch (e) { /* 忽略：下一轮再拉 */ }
  S.roleFetching = false;
}

function renderRolePicker() {
  const r = S.room;
  const box = $('#role-grid');
  if (!r || !box) return;
  const myRole = (S.meInfo && S.meInfo.role === 'cat') ? 'cat' : (S.meInfo && S.meInfo.role === 'mouse' ? 'mouse' : '');
  // 房主分配猫/鼠之前，所有人只能看不能选；分配后各自只进自己的猫房/鼠房。
  const canPick = !!(r.rolesAssigned || r.testMode);
  // 待定的玩家（房主还没给阵营）不锁阵营，否则会被强制按“鼠队”锁住、连猫房都点不进去。
  const lockFaction = canPick && r.rolesAssigned ? myRole : '';
  const tab = lockFaction || S.roleTab || myRole || 'cat';
  if (lockFaction) S.roleTab = lockFaction;
  $$('#role-tabs .segbtn').forEach((b) => {
    b.classList.toggle('on', b.dataset.faction === tab);
    b.disabled = !canPick || (!!lockFaction && b.dataset.faction !== lockFaction);
    b.classList.toggle('locked', !canPick || (!!lockFaction && b.dataset.faction !== lockFaction));
  });
  const list = ROLE_PICK[tab] || ROLE_UI[tab];
  const cat = S.roles && S.roles.cats ? S.roles.cats : [];
  const mouse = S.roles && S.roles.mice ? S.roles.mice : [];
  const server = tab === 'cat' ? cat : mouse;
  const meRc = (S.meInfo && S.meInfo.rc) || '';
  const byCode = {};
  server.forEach((x) => { byCode[x.code] = x; });
  // 猫数量 > 5 时服务端允许同种猫多只，前端不能把卡片置灰
  const catDup = !!(S.roles && S.roles.catDup);
  const sig = [r.code, r.phase, tab, meRc, r.catsCount, r.miceCount, lockFaction, canPick ? 1 : 0, catDup ? 1 : 0,
    cat.map((x) => x.code + ':' + x.used).join(','), mouse.map((x) => x.code + ':' + x.used).join(',')].join('|');
  if (sig === S.roleSig) return;
  S.roleSig = sig;
  box.innerHTML = list.map((x) => {
    const sv = byCode[x.code] || { used: 0, left: -1, quota: 0 };
    const quota = sv.quota ? `${sv.used}/${sv.quota}` : '不限';
    const quotaHtml = x.code === 'random' ? '' : `<span class="rc-quota">${quota}</span>`;
    const full = sv.quota ? sv.left === 0 : false;
    const mine = meRc === x.code;
    const avatar = x.code === 'random'
      ? `<span class="rc-av rc-random">🎲</span>`
      : `<span class="rc-av"><img class="role-av" src="/assets/roles/${x.code}.webp" alt="${x.name}" loading="lazy" onerror="this.onerror=null;this.src='${avatarSrc(tab)}'"></span>`;
    return `<button class="role-card ${mine ? 'on' : ''} ${full && !mine ? 'full' : ''} ${canPick ? '' : 'locked'}" data-rc="${x.code}" data-faction="${tab}" ${canPick ? '' : 'disabled'}>
      ${quotaHtml}
      <div class="rc-top">${avatar}
        <div><div class="rc-nm">${x.icon} ${x.name}</div><div class="rc-tg">${x.tag}</div></div></div>
      <div class="rc-desc">${sv.tips || sv.tagline || x.desc || ''}</div>
      <div class="rc-tip">${!canPick ? '等待房主分配阵营' : (mine ? '✅ 当前角色' : (full ? '名额已满' : '点击选择'))}</div>
    </button>`;
  }).join('');
  const hint = $('#role-pick-hint');
  if (hint) {
    hint.textContent = !canPick
      ? '⏳ 房主还没分配猫队/鼠队。分配后你只能进入自己的猫房间或鼠房间选角色，避免按错。'
      : (lockFaction
        ? (lockFaction === 'cat' ? '房主已把你分到猫队：只能进入猫房间选猫，鼠房间已锁定' : '房主已把你分到鼠队：只能进入鼠房间选鼠，猫房间已锁定')
        : (meRc
          ? (meRc === 'random'
            ? `你当前是「随机角色」：开局会在${((S.meInfo && S.meInfo.role) === 'cat') ? '猫' : '鼠'}角色里随机分配。满员时可先点随机释放自己的角色，再和队友互换`
            : `你当前在「${ROLE_NAMES[meRc] || ''}」的房间；开工前可以随时换，开局后锁定`)
          : '点一张角色卡进入猫房或鼠房；拿不定主意就点🎲随机，没选角色开局也会默认随机'));
  }
  const tag = $('#role-pick-tag');
  if (tag) tag.textContent = meRc ? `已选 · ${ROLE_NAMES[meRc] || ''}` : '未选择';
  const qh = $('#role-quota-hint');
  if (qh) {
    const nCat = Number(r.catsCount) || 0;
    const catRule = catDup
      ? `猫：本局 ${nCat} 只，数量超过 5 种，已放开「每种猫只能 1 只」，同种猫可以多只`
      : `猫：每种 1 只${nCat ? `，本局最多 ${nCat} 只` : '（房主还没设猫数量）'}`;
    qh.textContent = `${catRule}；鼠房上限 ${r.miceCount || 30} 只。鼠王 1 / 拳击鼠 2 / 工程鼠 3 / 胆小鼠 4，玩具鼠与小白鼠不限。`;
  }
}

function bindRolePicker() {
  const tabs = $('#role-tabs');
  if (tabs && !tabs.dataset.bound) {
    tabs.dataset.bound = '1';
    tabs.addEventListener('click', (e) => {
      const b = e.target.closest('[data-faction]');
      if (!b) return;
      S.roleTab = b.dataset.faction;
      renderRolePicker();
    });
  }
  const grid = $('#role-grid');
  if (grid && !grid.dataset.bound) {
    grid.dataset.bound = '1';
    grid.addEventListener('click', async (e) => {
      const card = e.target.closest('[data-rc]');
      if (!card) return;
      if (!S.room || S.room.phase !== 'lobby') return toast('开局后不能再换角色', 'bad');
      if (!S.room.rolesAssigned && !S.room.testMode) return toast('房主还没分配猫队/鼠队，暂时不能选角色', 'bad');
      const rc = card.dataset.rc;
      if ((S.meInfo && S.meInfo.rc) === rc) return toast('你已经是这个角色了');
      card.disabled = true;
      try {
        const d = await api('/api/choose', { code: S.code, id: S.me.id, rc, faction: card.dataset.faction });
        if (S.meInfo) { S.meInfo.rc = d.rc; S.meInfo.role = d.role; }
        toast(`已进入${d.role === 'cat' ? '猫' : '鼠'}的房间 · ${d.name}`, 'good');
        vibrate(45);
        await loadRoleCatalog(true);
        const st = await api('/api/state', { code: S.code, id: S.me.id, view: S.viewAs || 'both', viewId: S.viewPlayerId || '' });
        applyState(st.state);
      } catch (err) { toast(err.message, 'bad'); }
      card.disabled = false;
    });
  }
}


function renderAdminBotPanel() {
  const card = $('#admin-bot-card');
  if (!card) return;
  const r = S.room;
  const show = !!(r && r.phase === 'lobby' && adminToken());
  card.classList.toggle('hidden', !show);
  if (!show) return;
  const sel = $('#admin-bot-role');
  if (!sel) return;
  const cats = (S.roles && S.roles.cats) || ROLE_UI.cat;
  const mice = (S.roles && S.roles.mice) || ROLE_UI.mouse;
  const catDup = !!(S.roles && S.roles.catDup);
  const sig = [catDup ? 'dup' : '', ...cats, ...mice].map((x) => x === 'dup' ? 'dup' : `${x.code}:${x.used == null ? '' : x.used}:${x.left == null ? '' : x.left}:${x.scoreWeight || ''}`).join('|');
  if (sel.dataset.sig !== sig) {
    const old = sel.value;
    const opt = (role, x) => {
      const full = !catDup && role === 'cat' ? false : (!!x.quota && x.left === 0);
      const quota = x.quota ? ` · ${x.used || 0}/${x.quota}` : '';
      const weight = x.scoreWeight ? ` · 评分×${Number(x.scoreWeight).toFixed(2)}` : '';
      return `<option value="${role}:${x.code}" ${full ? 'disabled' : ''}>${x.icon || ''} ${x.name}${weight}${quota}${full ? '（已满）' : ''}</option>`;
    };
    sel.innerHTML = `<optgroup label="🐱 猫阵营">${cats.map((x) => opt('cat', x)).join('')}</optgroup><optgroup label="🐭 鼠阵营">${mice.map((x) => opt('mouse', x)).join('')}</optgroup>`;
    sel.dataset.sig = sig;
    if (old && [...sel.options].some((o) => o.value === old && !o.disabled)) sel.value = old;
  }
  const ready = !!r.rolesAssigned;
  const btn = $('#admin-bot-add');
  if (btn) btn.disabled = !ready;
  const hint = $('#admin-bot-hint');
  if (hint) hint.textContent = !ready
    ? '先让房主分配猫队/鼠队，再添加人机。'
    : '人机计入阵营人数和具体角色名额；添加后选角页立即刷新。';
}

async function addAdminBot() {
  const sel = $('#admin-bot-role');
  const btn = $('#admin-bot-add');
  if (!sel || !sel.value) return;
  const [role, rc] = sel.value.split(':');
  if (btn) btn.disabled = true;
  try {
    await api('/api/testbot', { code: S.code, id: S.me.id, role, rc, adminToken: adminToken() });
    toast(`已添加人机：${ROLE_NAMES[rc] || rc}`, 'good');
    vibrate(35);
    await loadRoleCatalog(true);
    const st = await api('/api/state', { code: S.code, id: S.me.id, view: S.viewAs || 'both', viewId: S.viewPlayerId || '' });
    applyState(st.state);
  } catch (e) { toast(e.message, 'bad'); }
  if (btn) btn.disabled = false;
  renderAdminBotPanel();
}

function bindAdminBotPanel() {
  const btn = $('#admin-bot-add');
  if (!btn || btn.dataset.bound) return;
  btn.dataset.bound = '1';
  btn.addEventListener('click', addAdminBot);
  const sel = $('#admin-bot-role');
  if (sel && !sel.dataset.bound) sel.dataset.bound = '1';
}

function renderLobby() {
  const r = S.room;
  if (!r) return;
  $('#room-code').textContent = r.hasPassword ? `${r.code} 🔒` : r.code;
  $('#room-url').textContent = shareOrigin();
  $('#st-total').textContent = r.total;
  $('#st-cat').textContent = r.cats;
  $('#st-mouse').textContent = r.mice;
  $('#st-pot').textContent = r.pot || 0;
  $('#online-note').textContent = `在线 ${r.online}/${r.total} · 待分配 ${r.pendingCount}`;
  const setIfIdle = (id, v) => { const el = $('#' + id); if (el && document.activeElement !== el && Date.now() > (S.settingUntil || 0)) el.value = v; };
  setIfIdle('v-mice', r.miceCount == null ? 0 : r.miceCount);
  setIfIdle('v-prize', r.prize == null ? 3 : r.prize);
  setIfIdle('v-cats', r.catsCount == null ? 0 : r.catsCount);
  setIfIdle('v-dur', r.durationMin);
  setIfIdle('v-hide', Math.round((r.hideSec || 0) / 60));
  setIfIdle('v-mcloakuses', r.mouseCloakUses == null ? 2 : r.mouseCloakUses);
  setIfIdle('v-ccloakuses', r.catCloakUses == null ? 3 : r.catCloakUses);
  setIfIdle('v-mcloaksec', r.mouseCloakSeconds == null ? 0 : r.mouseCloakSeconds);
  setIfIdle('v-catch', r.catchRadius == null ? 20 : r.catchRadius);
  setIfIdle('v-oilcount', r.oilCountSetting == null ? 0 : r.oilCountSetting);
  setIfIdle('v-oiltime', r.oilSeconds == null ? 0 : r.oilSeconds);
  setIfIdle('v-oilgoal', r.oilThresholdSetting == null ? 0 : r.oilThresholdSetting);
  setIfIdle('v-roompass', r.password || '');
  const oilGoalHint = $('#oil-goal-summary');
  if (oilGoalHint) {
    const cnt = Number(r.oilCountSetting || 0);
    const auto = cnt >= 12 ? Math.max(1, cnt - 2) : Math.max(1, Math.min(cnt || 12, Math.ceil((cnt || 12) * 0.6)));
    oilGoalHint.textContent = r.oilThresholdSetting
      ? `偷满 ${r.oilThresholdSetting} 块才可鼠胜，并提前进狂暴终局${cnt ? `（本局共 ${cnt} 块）` : ''}`
      : `0 = 自动${cnt ? `（本局 ${cnt} 块，鼠胜需 ${auto} 块）` : '（12块默认鼠胜需10块）'}`;
  }
  const oilPosHint = $('#oilpos-summary');
  if (oilPosHint) {
    const n = (r.oilPositions || []).length;
    oilPosHint.textContent = n ? `已点选 ${n} 个位置 · 开局优先使用，不足自动补点` : '0 个 = 开局自动铺点；房主可在地图上点选具体位置';
  }
  $('#host-card').classList.toggle('hidden', !isHost());
  bindRolePicker();
  bindAdminBotPanel();
  renderRolePicker();
  renderAdminBotPanel();
  if (r.phase === 'lobby') loadRoleCatalog(false);
  const hostRoleRow = $('#host-spectate-row');
  if (hostRoleRow) hostRoleRow.classList.toggle('hidden', !isHost() || r.phase !== 'lobby');
  const hostIsSpec = !!((S.meInfo && S.meInfo.spectator) || r.hostRole === 'spectator');
  const lateSeg = $('#latejoin-seg');
  if (lateSeg) {
    const allow = r.allowLateJoin !== false;
    $$('#latejoin-seg .segbtn').forEach((b) => b.classList.toggle('on', (b.dataset.latejoin === '1') === allow));
  }
  $$('#lobby-host-role-seg .segbtn').forEach((b) => {
    b.classList.toggle('on', (b.dataset.hostrole === 'spectator') === hostIsSpec);
  });
  const hostLobbyBtn = $('#btn-host-lobby');
  if (hostLobbyBtn) hostLobbyBtn.style.display = isHost() ? 'flex' : 'none';
  const bsum = $('#boundary-summary');
  if (bsum) bsum.textContent = boundText(r.boundary);
  $('#lobby-role').textContent = `${r.testMode ? '🧪 测试局 · ' : ''}${isHost()
    ? ((S.meInfo && S.meInfo.spectator) ? '你是房主 · 观战中' : '你是房主 · 也在局中')
    : `${roleName(myRole())}${(S.meInfo && S.meInfo.rc) ? ' · ' + (ROLE_NAMES[S.meInfo.rc] || '') : ''} · 等待开局`}`;

  renderPlayerList(r);
  const plist = $('#player-list');
  if (plist && !plist.dataset.bound) {
    plist.dataset.bound = '1';
    plist.addEventListener('click', async (ev) => {
      const kickBtn = ev.target.closest('[data-kicklobby]');
      if (kickBtn) {
        if (!isHost() || !S.room || S.room.phase !== 'lobby') return;
        ev.preventDefault(); ev.stopPropagation();
        const kp = S.players.find((x) => x.id === kickBtn.dataset.kicklobby);
        if (!kp || kp.id === S.room.hostId) return;
        if (!(await askConfirm('移出玩家', `确定把 ${kp.n} 移出房间？准备阶段也可以移出；已交的 ¥${kp.pz == null ? 0 : kp.pz} 会回到奖池。`, '确认移出', true))) return;
        try { await api('/api/kick', { code: S.code, id: S.me.id, target: kp.id }); toast(`已移出 ${kp.n}`, 'good'); }
        catch (e) { toast(e.message, 'bad'); }
        return;
      }
      const b = ev.target.closest('.seg button');
      if (!b || !isHost() || !S.room || S.room.phase !== 'lobby') return;
      ev.preventDefault();
      ev.stopPropagation();
      const pid = b.dataset.t;
      const role = b.dataset.r === 'cat' ? 'cat' : 'mouse';
      const p = S.players.find((x) => x.id === pid);
      if (!p) return;
      const before = p.r;
      if (before === role) return;
      // 先本地切换，再发请求；网络回来前卡片不会闪回原状态
      p.r = role;
      p.e = role === 'cat' ? '🐱' : '🐭';
      S.room.cats = S.players.filter((x) => x.r === 'cat').length;
      S.room.mice = S.players.filter((x) => x.r === 'mouse').length;
      renderLobby();
      try {
        await api('/api/role', { code: S.code, id: S.me.id, target: pid, role });
      } catch (e) {
        p.r = before;
        p.e = before === 'cat' ? '🐱' : '🐭';
        renderLobby();
        toast(e.message, 'bad');
      }
    });
  }

  // 房主长按成员卡片：直接弹出移出确认；阻止浏览器原生“长按选中/透明高亮”
  if (plist && !plist.dataset.lpBound) {
    plist.dataset.lpBound = '1';
    let lpTimer = null, lpPid = '', lpX = 0, lpY = 0;
    const cancelLP = () => { clearTimeout(lpTimer); lpTimer = null; lpPid = ''; };
    plist.addEventListener('pointerdown', (ev) => {
      if (!isHost() || !S.room || S.room.phase === 'ended') return;
      if (ev.target.closest('button')) return;
      const card = ev.target.closest('.person');
      if (!card || !card.dataset.pid) return;
      cancelLP();
      lpPid = card.dataset.pid; lpX = ev.clientX; lpY = ev.clientY;
      lpTimer = setTimeout(() => {
        lpTimer = null;
        if (!lpPid || lpPid === meId()) return;
        try { navigator.vibrate && navigator.vibrate(35); } catch (e) {}
        const pid = lpPid; lpPid = '';
        openHostKick(pid);
      }, 650);
    });
    plist.addEventListener('pointermove', (ev) => {
      if (lpTimer && (Math.abs(ev.clientX - lpX) > 12 || Math.abs(ev.clientY - lpY) > 12)) cancelLP();
    }, { passive: true });
    plist.addEventListener('pointerup', cancelLP, { passive: true });
    plist.addEventListener('pointercancel', cancelLP, { passive: true });
    plist.addEventListener('pointerleave', cancelLP, { passive: true });
    plist.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  const actions = $('#lobby-actions');
  if (r.phase === 'ended') {
    actions.innerHTML = isHost()
      ? `<button class="btn primary wide" id="btn-reset">🔁 本局已结束 · 重开一局</button>`
      : `<button class="btn ghost wide" disabled>本局已结束，等房主重开</button>`;
    $('#btn-reset') && $('#btn-reset').addEventListener('click', async () => {
      try { await api('/api/reset', { code: S.code, id: S.me.id }); toast('回到大厅', 'good'); }
      catch (e) { toast(e.message, 'bad'); }
    });
    return;
  }
  if (r.phase === 'run' || r.phase === 'hide') {
    actions.innerHTML = `<button class="btn primary wide" id="btn-enter-game">▶ 返回游戏</button>`;
    $('#btn-enter-game') && $('#btn-enter-game').addEventListener('click', () => {
      S.stayLobby = false;
      go('game');
    });
    return;
  }
  const activeTotal = Math.max(0, (r.total || 0) - (r.spectators || 0));
  const canStart = activeTotal >= 2;
  actions.innerHTML = isHost()
    ? `<button class="btn primary" id="btn-start"${canStart ? '' : ' disabled'}>${canStart ? '开始游戏' : `还差 ${2 - activeTotal} 名参战玩家才能开始`}</button>`
    : `<button class="btn ghost wide" disabled>${S.room.phase === 'lobby' ? '等房主开局…' : '开局中…'}</button>`;

  $('#btn-start') && $('#btn-start').addEventListener('click', async () => {
    if ((S.players.filter((p) => !p.spect).length) < 2) return toast('至少 2 名参战玩家才能开局（观战者不占人数）', 'bad');
    const manualCats = S.players.filter((p) => p.r === 'cat' && !p.spect).length;
    const planInput = Number($('#v-cats').value);
    const planCats = manualCats || (Number.isFinite(planInput) ? Math.max(0, Math.round(planInput)) : 0);
    const planTotal = Math.max(S.players.filter((p) => !p.spect).length, 1);
    if (planCats < 1) return toast('至少要有 1 只猫：先在成员旁点“猫”，或把猫数量设为 1 以上', 'bad');
    if (planTotal - planCats < 1) return toast('至少要有 1 只鼠：猫不能占满全场', 'bad');
    const oilGoalInput = Math.max(0, Math.min(24, Math.round(Number($('#v-oilgoal').value) || 0)));
    const oilCountInput = Math.max(0, Math.min(24, Math.round(Number($('#v-oilcount').value) || 0)));
    if (oilCountInput && oilGoalInput > oilCountInput) return toast('鼠胜油量不能大于黄油总数量', 'bad');
    if (!(await askConfirm('开始游戏', `猫 ${planCats} 只 · 鼠 ${Math.max(0, planTotal - planCats)} 只 · 时长 ${S.room.durationMin} 分钟 · 鼠先躲 ${Math.round(S.room.hideSec / 60)} 分钟 · 抓捕 ${S.room.catchRadius}m · 黄油 ${oilCountInput ? oilCountInput + ' 个' : '自动'} / 单块 ${S.room.oilSeconds ? S.room.oilSeconds + ' 秒' : '自动'} · 终局 ${oilGoalInput ? oilGoalInput + ' 块' : '自动'} · 位置 ${(S.room.oilPositions || []).length ? (S.room.oilPositions || []).length + ' 个自定义' : '自动'} · 每人奖金 ¥${S.room.prize || 0}`, '开始')) ) return;
    const startBtn = $('#btn-start');
    const done = setBtnBusy(startBtn, '正在开局…');
    try {
      await api('/api/start', {
        code: S.code, id: S.me.id,
        catsCount: (() => { const n = Number($('#v-cats').value); return Math.max(0, Math.min(49, Math.round(Number.isFinite(n) ? n : (S.room.catsCount || 0)))); })(),
        miceCount: Math.max(1, Math.min(49, Math.round(Number($('#v-mice').value) || S.room.miceCount))),
        durationMin: Math.max(5, Math.min(240, Math.round(Number($('#v-dur').value) || S.room.durationMin))),
        hideSec: Math.max(0, Math.min(15, Math.round(Number($('#v-hide').value) || 0))) * 60,
        catchRadius: Math.max(5, Math.min(60, Math.round(Number($('#v-catch').value) || S.room.catchRadius || 20))),
        oilCount: oilCountInput,
        oilTime: Math.max(0, Math.min(12000, Math.round(Number($('#v-oiltime').value) || 0))),
        oilThreshold: oilGoalInput,
        mouseCloakUses: Math.max(1, Math.min(9, Math.round(Number($('#v-mcloakuses').value) || S.room.mouseCloakUses || 2))),
        catCloakUses: Math.max(1, Math.min(9, Math.round(Number($('#v-ccloakuses').value) || S.room.catCloakUses || 3))),
        mouseCloakSeconds: Math.max(0, Math.min(30, Math.round(Number($('#v-mcloaksec').value) || 0))),
        radius: S.room.radius
      });
       vibrate(60);
    } catch (e) { toast(e.message, 'bad'); }
    finally { done(); }
  });
}

let INFO = { ips: [], port: '' };
function shareOrigin() {
  if (INFO.publicUrl) return INFO.publicUrl.replace(/\/$/, '');
  const h = location.hostname;
  const loop = h === 'localhost' || h === '127.0.0.1' || h === '::1' || h === '0.0.0.0';
  if (loop && INFO.ips && INFO.ips.length) {
    return `${location.protocol}//${INFO.ips[0]}${location.port ? ':' + location.port : ''}`;
  }
  return location.origin;
}
async function loadInfo() {
  try {
    const r = await fetch('/api/info');
    INFO = await r.json();
    if (INFO.ips && INFO.ips.length) { $('#room-url') && ($('#room-url').textContent = shareOrigin()); renderQR(); }
  } catch (e) {}
}

function renderQR() {
  const box = $('#qr');
  box.innerHTML = '';
  if (window.QRCode) {
    try {
      new QRCode(box, { text: shareOrigin(), width: 74, height: 74, correctLevel: QRCode.CorrectLevel.M });
    } catch (e) { box.textContent = ''; }
  }
}

/* 设置步进 */
$$('[data-set]').forEach((btn) => {
  btn.addEventListener('click', async () => {
    if (!isHost()) return;
    const kind = btn.dataset.set, d = Number(btn.dataset.d);
    const r = S.room;
    const body = { code: S.code, id: S.me.id };
    if (kind === 'cats') {
      const curCats = Number($('#v-cats').value);
      const next = Math.max(0, Math.min(49, Math.round((Number.isFinite(curCats) ? curCats : (r.catsCount || 0)) + d)));
      if (next + (Math.round(Number($('#v-mice').value) || r.miceCount || 0)) > 50) { toast('猫 + 鼠不能超过 50 人', 'bad'); return; }
      body.catsCount = next;
    }
    if (kind === 'mice') {
      const next = Math.max(1, Math.min(49, Math.round(Number($('#v-mice').value) || r.miceCount) + d));
      if ((Math.round(Number($('#v-cats').value) || r.catsCount || 0)) + next > 50) { toast('猫 + 鼠不能超过 50 人', 'bad'); return; }
      body.miceCount = next;
    }
    if (kind === 'prize') body.prize = Math.max(3, Math.min(5000, Math.round(Number($('#v-prize').value) || 3) + d));
    if (kind === 'dur') body.durationMin = Math.max(5, Math.min(240, Math.round(Number($('#v-dur').value) || 60) + d));
    if (kind === 'hide') body.hideSec = Math.max(0, Math.min(15, Math.round(Number($('#v-hide').value) || 0) + d)) * 60;
    if (kind === 'catch') body.catchRadius = Math.max(5, Math.min(60, Math.round(Number($('#v-catch').value) || 20) + d));
    if (kind === 'oilcount') body.oilCount = Math.max(0, Math.min(24, Math.round(Number($('#v-oilcount').value) || 0) + d));
    if (kind === 'oiltime') body.oilTime = Math.max(0, Math.min(12000, Math.round(Number($('#v-oiltime').value) || 0) + d));
    if (kind === 'oilgoal') body.oilThreshold = Math.max(0, Math.min(24, Math.round(Number($('#v-oilgoal').value) || 0) + d));
    if (kind === 'mcloakuses') body.mouseCloakUses = Math.max(1, Math.min(9, Math.round(Number($('#v-mcloakuses').value) || 2) + d));
    if (kind === 'ccloakuses') body.catCloakUses = Math.max(1, Math.min(9, Math.round(Number($('#v-ccloakuses').value) || 3) + d));
    if (kind === 'mcloaksec') body.mouseCloakSeconds = Math.max(0, Math.min(30, Math.round(Number($('#v-mcloaksec').value) || 0) + d));
    // 先本地即时更新，网络请求在后台确认；避免点了数字半天不动
    const prev = { catsCount: r.catsCount, miceCount: r.miceCount, prize: r.prize, durationMin: r.durationMin, hideSec: r.hideSec, catchRadius: r.catchRadius, oilCountSetting: r.oilCountSetting, oilSeconds: r.oilSeconds, oilFinalThresholdSetting: r.oilFinalThresholdSetting };
    S.settingUntil = Date.now() + 1200;
    if (kind === 'cats') { $('#v-cats').value = body.catsCount; r.catsCount = body.catsCount; }
    if (kind === 'mice') { $('#v-mice').value = body.miceCount; r.miceCount = body.miceCount; }
    if (kind === 'prize') { $('#v-prize').value = body.prize; r.prize = body.prize; }
    if (kind === 'dur') { $('#v-dur').value = body.durationMin; r.durationMin = body.durationMin; }
    if (kind === 'hide') { $('#v-hide').value = Math.round(body.hideSec / 60); r.hideSec = body.hideSec; }
    if (kind === 'catch') { $('#v-catch').value = body.catchRadius; r.catchRadius = body.catchRadius; }
    if (kind === 'oilcount') { $('#v-oilcount').value = body.oilCount; r.oilCountSetting = body.oilCount; }
    if (kind === 'oiltime') { $('#v-oiltime').value = body.oilTime; r.oilSeconds = body.oilTime; }
    if (kind === 'oilgoal') { $('#v-oilgoal').value = body.oilThreshold; r.oilFinalThresholdSetting = body.oilThreshold; }
    if (kind === 'mcloakuses') { $('#v-mcloakuses').value = body.mouseCloakUses; r.mouseCloakUses = body.mouseCloakUses; }
    if (kind === 'ccloakuses') { $('#v-ccloakuses').value = body.catCloakUses; r.catCloakUses = body.catCloakUses; }
    if (kind === 'mcloaksec') { $('#v-mcloaksec').value = body.mouseCloakSeconds; r.mouseCloakSeconds = body.mouseCloakSeconds; }
    try { await api('/api/settings', body); }
    catch (e) { S.settingUntil = 0; Object.assign(r, prev); toast(e.message, 'bad'); renderLobby(); }
  });
});
async function saveSettingInput(kind) {
  if (!isHost()) return renderLobby();
  const r = S.room;
  const body = { code: S.code, id: S.me.id };
  if (kind === 'cats' || kind === 'mice') {
    const rawCats = Number($('#v-cats').value);
    const cats = Math.max(0, Math.min(49, Math.round(Number.isFinite(rawCats) ? rawCats : (r.catsCount || 0))));
    const mice = Math.max(1, Math.min(49, Math.round(Number($('#v-mice').value) || r.miceCount || 32)));
    if (cats + mice > 50) { toast('猫 + 鼠不能超过 50 人', 'bad'); return renderLobby(); }
    body.catsCount = cats; body.miceCount = mice;
  } else if (kind === 'prize') {
    body.prize = Math.max(3, Math.min(5000, Math.round(Number($('#v-prize').value) || 3)));
  } else if (kind === 'dur') {
    body.durationMin = Math.max(5, Math.min(240, Math.round(Number($('#v-dur').value) || 60)));
  } else if (kind === 'hide') {
    body.hideSec = Math.max(0, Math.min(15, Math.round(Number($('#v-hide').value) || 0))) * 60;
  } else if (kind === 'catch') {
    body.catchRadius = Math.max(5, Math.min(60, Math.round(Number($('#v-catch').value) || 20)));
  } else if (kind === 'oilcount') {
    body.oilCount = Math.max(0, Math.min(24, Math.round(Number($('#v-oilcount').value) || 0)));
  } else if (kind === 'oiltime') {
    body.oilTime = Math.max(0, Math.min(12000, Math.round(Number($('#v-oiltime').value) || 0)));
  } else if (kind === 'oilgoal') {
    body.oilThreshold = Math.max(0, Math.min(24, Math.round(Number($('#v-oilgoal').value) || 0)));
  } else if (kind === 'mcloakuses') {
    body.mouseCloakUses = Math.max(1, Math.min(9, Math.round(Number($('#v-mcloakuses').value) || 2)));
  } else if (kind === 'ccloakuses') {
    body.catCloakUses = Math.max(1, Math.min(9, Math.round(Number($('#v-ccloakuses').value) || 3)));
  } else if (kind === 'mcloaksec') {
    body.mouseCloakSeconds = Math.max(0, Math.min(30, Math.round(Number($('#v-mcloaksec').value) || 0)));
  }
  try { await api('/api/settings', body); }
  catch (e) { toast(e.message, 'bad'); renderLobby(); }
}
[['v-cats','cats'],['v-mice','mice'],['v-prize','prize'],['v-dur','dur'],['v-hide','hide'],['v-catch','catch'],['v-oilcount','oilcount'],['v-oiltime','oiltime'],['v-oilgoal','oilgoal'],['v-mcloakuses','mcloakuses'],['v-mcloaksec','mcloaksec']].forEach(([id, kind]) => {
  const el = $('#' + id);
  if (el) el.addEventListener('change', () => saveSettingInput(kind));
});

/* ================= 地图 ================= */
function zoomActor() {
  if (S.room && S.room.testMode && isHost() && S.testInfo) {
    if (S.room.testDual) return S.viewAs === 'mouse' ? S.testInfo.mouse : S.testInfo.cat;
    return S.testInfo.cat || S.testInfo.mouse;
  }
  return myPlayer();
}
function laserFiringForMe() {
  const a = zoomActor();
  if (!a || a.rc !== 'laser' || !S.room) return false;
  const nowMs = Date.now();
  return (S.room.lasers || []).some((l) => {
    const fireAt = Number(l.fireAt) || 0;
    // 瞄准预警阶段不改视野；真正发射后 5 秒内临时拉远到 17
    return l.ownerId === a.id && nowMs >= fireAt - 200 && nowMs < fireAt + 5000;
  });
}
function laserAimingForMe() {
  const a = zoomActor();
  if (!a || a.rc !== 'laser') return false;
  if (S.laserAimDeadline && Date.now() < S.laserAimDeadline) return true;
  return !!a.laserAiming;
}
function laserAimZoom() {
  const z = Number(S.room && S.room.laserAimZoom);
  return isFinite(z) ? Math.max(14, Math.min(19, z)) : 16;
}
function mapDefaultZoom() {
  const z = Number(S.room && S.room.viewZoom);
  return isFinite(z) ? Math.max(14, Math.min(19, z)) : 17.5;
}
function mapZoom() {
  // 瞄准阶段切到管理员配置的激光瞄准视野（默认 16），发射后 5 秒回到 17；结束后用管理员默认视野。
  if (laserAimingForMe()) return laserAimZoom();
  if (laserFiringForMe()) return 17;
  return mapDefaultZoom();
}
function mapFocusAnchor() {
  if (S.room && S.room.testMode && isHost()) {
    if (S.room.testDual) return (S.viewAs === 'mouse') ? S.testInfo && S.testInfo.mouse : S.testInfo && S.testInfo.cat;
    return S.testInfo && (S.testInfo.cat || S.testInfo.mouse);
  }
  return myPlayer();
}
function initMap() {
  if (S.map) return;
  const center = S.room && S.room.center ? S.room.center : (S.lastPos || { lat: 28.2498, lng: 113.0239 });
  // 统一使用 WGS84 底图，GPS 坐标不再做火星坐标转换，避免放大后偏移/空白
  S.map = L.map('map', {
    zoomControl: false, attributionControl: false, preferCanvas: true, zoomSnap: 0.5,
    scrollWheelZoom: false, doubleClickZoom: false, touchZoom: false, boxZoom: false,
    keyboard: false, dragging: true,
    zoomAnimation: false, fadeAnimation: false, markerZoomAnimation: false
  }).setView(mapLL(center.lat, center.lng), mapZoom());
  // 地图只允许拖动：关闭滚轮、双击、双指、框选与 +/- 控件，避免误触缩放改变抓捕/隐身距离判断
  try {
    S.map.scrollWheelZoom.disable();
    S.map.doubleClickZoom.disable();
    S.map.touchZoom.disable();
    S.map.boxZoom.disable();
    S.map.keyboard.disable();
  } catch (e) {}
  // 激光单独一层，永远盖在梦魇灰黑层上面，全图可见；鼠王光环放在头像下层
  S.map.createPane('fxPane');
  S.map.getPane('fxPane').style.zIndex = 9600;
  S.map.getPane('fxPane').style.pointerEvents = 'none';
  S.map.createPane('auraPane');
  S.map.getPane('auraPane').style.zIndex = 580;
  S.map.getPane('auraPane').style.pointerEvents = 'none';
  // 玩家头像和方向指针单独放最高层，任何道具/激光/黑幕都不能压住指针。
  S.map.createPane('playerPane');
  S.map.getPane('playerPane').style.zIndex = 9800;
  // 拖动/缩放地图时黑幕圈必须重新按头像屏幕坐标绘制，否则会看起来“圈跟着地图跑”
  S.map.on('move zoom resize viewreset', () => { try { updateNightmareFog(); } catch (e) {} try { updateHoldFog(); } catch (e) {} });

  // 高德高清底图：scl=2 返回 512×512 高清瓦片。高清瓦片本身不带地名，
  // 所以再叠一层 256 普通瓦片，用 multiply 只保留路名/道路深色线条（白色底自动“透明”）。
  const baseUrl = 'https://webrd0{s}.is.autonavi.com/appmaptile?lang=zh_cn&size=1&scl=2&style=8&x={x}&y={y}&z={z}';
  const labelUrl = 'https://webrd0{s}.is.autonavi.com/appmaptile?lang=zh_cn&size=1&scl=1&style=8&x={x}&y={y}&z={z}';
  S.tileLayer = L.tileLayer(baseUrl, {
    subdomains: '1234', maxZoom: 20, maxNativeZoom: 18, minZoom: 3,
    tileSize: 512, zoomOffset: -1, zIndex: 200, detectRetina: false
  });
  S.labelLayer = L.tileLayer(labelUrl, {
    subdomains: '1234', maxZoom: 20, maxNativeZoom: 18, minZoom: 3,
    tileSize: 256, zIndex: 300, className: 'amap-label-tile', detectRetina: false
  });
  const swapFallback = () => {
    if (S.tileFallback) return;
    S.tileFallback = true;
    try { S.map.removeLayer(S.tileLayer); } catch (e) {}
    try { S.map.removeLayer(S.labelLayer); } catch (e) {}
    // 高清线路失败时退回普通 256 带字底图，保证一定能看到路名
    S.tileLayer = L.tileLayer(labelUrl, {
      subdomains: '1234', maxZoom: 20, maxNativeZoom: 18, minZoom: 3
    }).addTo(S.map);
    S.labelLayer = null;
    toast('高清底图加载失败，已切换普通底图', '');
  };
  S.tileLayer.on('tileerror', () => { S.tileErr++; if (S.tileErr >= 8) swapFallback(); });
  S.labelLayer.on('tileerror', () => { S.tileErr++; if (S.tileErr >= 8) swapFallback(); });
  S.tileLayer.addTo(S.map);
  S.labelLayer.addTo(S.map);

  // 手动拖图只临时暂停跟随；继续走出一段距离后自动恢复跟随，避免“走了地图不动”
  S.map.on('dragstart', () => {
    S.mapFollow = false;
    S.mapPauseAt = Date.now();
    if (!S.lastFollowPos && S.map) {
      const c = S.map.getCenter();
      S.lastFollowPos = { lat: c.lat, lng: c.lng };
    }
  });
  S.map.on('click', (e) => {
    if (S.boundaryEdit) { addBoundaryPoint(e.latlng.lat, e.latlng.lng); return; }
    if (S.oilPick) { addOilPickPoint(e.latlng.lat, e.latlng.lng); return; }
    hideSheet();
  });
  drawBoundary();
  drawRings();
}

function drawRings() { /* 活动范围固定为校园多边形，不再画同心圆 */ }

function drawBoundary() {
  if (!S.map) return;
  const poly = (S.room && S.room.boundary) || null;
  const key = poly ? JSON.stringify(poly) : '';
  if (S.boundaryKey === key && S.circle) return;
  if (S.circle) { try { S.map.removeLayer(S.circle); } catch (e) {} S.circle = null; }
  if (!poly) return;
  // 校外不再铺遮罩：保留底图，方便看清道路、水边和校外方向
  // 服务端边界与高德底图同为 GCJ02，直接绘制
  S.circle = L.polygon(poly, {
    color: '#8f261b', weight: 2.5, opacity: .9,
    fillColor: '#d09a4a', fillOpacity: .08, dashArray: '9 7', interactive: false
  }).addTo(S.map);
  S.boundaryKey = key;
  if (!S.boundaryFit) {
    S.boundaryFit = true;
    const me = myPlayer();
    if (me && me.lat != null) { try { S.map.setView(mapLL(me.lat, me.lng), mapZoom()); S.mapSelfCentered = true; } catch (e) {} }
    else { try { S.map.fitBounds(S.circle.getBounds(), { padding: [18, 18] }); } catch (e) {} }
  }
}

/* ================= 房主圈定活动范围 ================= */
function boundText(points) {
  const n = points && points.length ? points.length : 0;
  if (!n) return '还没设置 · 可「📍 以我为中心」一键生成，或「✏️ 圈定边界」逐点画';
  const areaM2 = (() => {
    try {
      const lat0 = points.reduce((s, p) => s + p[0], 0) / points.length;
      const kx = 111320 * Math.cos(lat0 * Math.PI / 180), ky = 110540;
      let a = 0;
      for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
        const xi = (points[i][1] - points[0][1]) * kx, yi = (points[i][0] - points[0][0]) * ky;
        const xj = (points[j][1] - points[0][1]) * kx, yj = (points[j][0] - points[0][0]) * ky;
        a += xi * yj - xj * yi;
      }
      return Math.abs(a) / 2;
    } catch (e) { return 0; }
  })();
  const size = areaM2 >= 1e6 ? `${(areaM2 / 1e6).toFixed(2)} km²` : `${Math.round(areaM2)} m²`;
  return `自绘活动范围 · ${n} 个边界点 · 约 ${size} · 只有圈内可以玩`;
}
function startBoundaryEditor() {
  if (!isHost()) return toast('只有房主/管理员能圈定边界', 'bad');
  if (!S.room || S.room.phase !== 'lobby') return toast('只能在开局前圈定边界', 'bad');
  go('game');
  document.body.classList.add('boundary-editing');
  $('#boundary-editor').classList.remove('hidden');
  S.boundaryEdit = { points: [] };
  // 圈界时不要被“自动跟随我”抢走视野，必须先把整条校园边界放进屏幕
  S.boundaryFit = true;
  S.mapSelfCentered = true;
  setTimeout(() => {
    if (!S.map) return;
    S.map.invalidateSize();
    drawBoundaryEditor();
    try {
      if (S.circle) S.map.fitBounds(S.circle.getBounds(), { paddingTopLeft: [18, 200], paddingBottomRight: [18, 190] });
      else if (S.room && S.room.boundary && S.room.boundary.length) {
        S.map.fitBounds(L.polygon(S.room.boundary).getBounds(), { paddingTopLeft: [18, 200], paddingBottomRight: [18, 190] });
      }
    } catch (e) {}
    updateBoundaryCount();
  }, 160);
}
function addBoundaryPoint(lat, lng) {
  if (!S.boundaryEdit) return;
  lat = Number(lat); lng = Number(lng);
  if (!isFinite(lat) || !isFinite(lng)) return;
  const pts = S.boundaryEdit.points;
  if (pts.length >= 80) return toast('最多 80 个点，已经够细了', 'bad');
  if (pts.length && haversine(pts[pts.length - 1][0], pts[pts.length - 1][1], lat, lng) < 2) {
    return toast('这个点和上一个点几乎重合，换个位置再加', 'bad');
  }
  pts.push([lat, lng]);
  drawBoundaryEditor();
  updateBoundaryCount();
  vibrate(20);
}
function drawBoundaryEditor() {
  if (!S.map) return;
  if (S.boundaryTemp) { try { S.map.removeLayer(S.boundaryTemp); } catch (e) {} S.boundaryTemp = null; }
  (S.boundaryMarkers || []).forEach((m) => { try { S.map.removeLayer(m); } catch (e) {} });
  S.boundaryMarkers = [];
  if (!S.boundaryEdit) return;
  // 参考线：当前正在使用的边界
  if (!S.boundaryRef && S.room && S.room.boundary && S.room.boundary.length) {
    S.boundaryRef = L.polygon(S.room.boundary, {
      color: '#c92a2a', weight: 2.2, opacity: .95, dashArray: '8 6',
      fill: false, interactive: false
    }).addTo(S.map);
  }
  const pts = S.boundaryEdit.points;
  if (pts.length >= 3) {
    S.boundaryTemp = L.polygon(pts, {
      color: '#ffd166', weight: 3, opacity: 1,
      fillColor: '#ffd166', fillOpacity: .15, interactive: false
    }).addTo(S.map);
  } else if (pts.length === 2) {
    S.boundaryTemp = L.polyline(pts, { color: '#ffd166', weight: 3, opacity: 1, interactive: false }).addTo(S.map);
  }
  pts.forEach((pt, i) => {
    const m = L.circleMarker([pt[0], pt[1]], {
      radius: 5, color: '#fff3c4', weight: 1.5, fillColor: '#f0a72f', fillOpacity: 1, interactive: false
    }).addTo(S.map);
    S.boundaryMarkers.push(m);
  });
}
function updateBoundaryCount() {
  const n = S.boundaryEdit ? S.boundaryEdit.points.length : 0;
  const el = $('#be-count'); if (el) el.textContent = `已选 ${n} 个点${n < 3 ? ' · 至少再点 ' + (3 - n) + ' 个' : ''}`;
  const tip = $('#be-tip');
  if (tip) tip.textContent = n === 0
    ? '拖动地图，把屏幕中心的十字准星对准活动范围边界；也可以直接点地图上的拐角。绕活动范围一圈至少 3 个点，建议 8–16 个点，点“保存边界”。'
    : `已点 ${n} 个点。继续沿活动范围边界移动，依次点完一圈；十字准星加点和直接点地图都可以。`;
}
function undoBoundaryPoint() {
  if (!S.boundaryEdit || !S.boundaryEdit.points.length) return;
  S.boundaryEdit.points.pop();
  drawBoundaryEditor(); updateBoundaryCount();
}
function clearBoundaryPoints() {
  if (!S.boundaryEdit) return;
  S.boundaryEdit.points = [];
  drawBoundaryEditor(); updateBoundaryCount();
}
async function saveBoundaryPoints() {
  if (!S.boundaryEdit) return;
  const pts = S.boundaryEdit.points.slice();
  if (pts.length < 3) return toast('至少点 3 个边界点才能保存', 'bad');
  const btn = $('#be-save'); if (btn) btn.disabled = true;
  try {
    const d = await api('/api/boundary', { code: S.code, id: S.me.id, points: pts });
    if (S.room) S.room.boundary = d.boundary || pts;
    S.boundaryKey = '';
    S.boundaryFit = false;
    closeBoundaryEditor(true);
    toast(`已保存 ${pts.length} 个边界点 · 活动范围约 ${Math.round((d.area || 0) / 10000) / 100} 平方公里`, 'good');
  } catch (e) {
    toast(e.message, 'bad');
  } finally {
    if (btn) btn.disabled = false;
  }
}
function closeBoundaryEditor(toLobby) {
  document.body.classList.remove('boundary-editing');
  $('#boundary-editor').classList.add('hidden');
  if (S.boundaryTemp) { try { S.map.removeLayer(S.boundaryTemp); } catch (e) {} S.boundaryTemp = null; }
  (S.boundaryMarkers || []).forEach((m) => { try { S.map.removeLayer(m); } catch (e) {} });
  S.boundaryMarkers = [];
  if (S.boundaryRef) { try { S.map.removeLayer(S.boundaryRef); } catch (e) {} S.boundaryRef = null; }
  S.boundaryEdit = null;
  if (toLobby) go('lobby');
}

/* ================= 房主点选黄油位置 ================= */
function startOilPointEditor() {
  if (!isHost()) return toast('只有房主/管理员能选黄油位置', 'bad');
  if (!S.room || S.room.phase !== 'lobby') return toast('只能在开局前选黄油位置', 'bad');
  go('game');
  document.body.classList.add('oil-picking');
  $('#oil-picker').classList.remove('hidden');
  const src = (S.room.oilPositions || []).map((pt) => Array.isArray(pt) ? [Number(pt[0]), Number(pt[1])] : [Number(pt.lat), Number(pt.lng)]).filter((p) => isFinite(p[0]) && isFinite(p[1]));
  S.oilPick = { points: src };
  S.boundaryFit = true;
  S.mapSelfCentered = true;
  setTimeout(() => {
    if (!S.map) return;
    S.map.invalidateSize();
    drawOilPicker();
    try {
      if (S.circle) S.map.fitBounds(S.circle.getBounds(), { paddingTopLeft: [18, 200], paddingBottomRight: [18, 190] });
      else if (S.room && S.room.boundary && S.room.boundary.length) {
        S.map.fitBounds(L.polygon(S.room.boundary).getBounds(), { paddingTopLeft: [18, 200], paddingBottomRight: [18, 190] });
      }
    } catch (e) {}
    updateOilPickCount();
  }, 160);
}
function addOilPickPoint(lat, lng) {
  if (!S.oilPick) return;
  // 地图点击拿到的是 GCJ 坐标；服务端黄油位置统一存 WGS，否则会偏移几十米
  const w = gcj2wgs(Number(lat), Number(lng));
  const wlat = Math.round(w[0] * 1e6) / 1e6;
  const wlng = Math.round(w[1] * 1e6) / 1e6;
  if (!isFinite(wlat) || !isFinite(wlng)) return;
  const pts = S.oilPick.points;
  if (pts.length >= 24) return toast('最多只能点 24 个黄油位置', 'bad');
  pts.push([wlat, wlng]);
  drawOilPicker();
  updateOilPickCount();
  vibrate(20);
}
function drawOilPicker() {
  if (!S.map || !S.oilPick) return;
  (S.oilPickMarkers || []).forEach((m) => { try { S.map.removeLayer(m); } catch (e) {} });
  S.oilPickMarkers = [];
  // 活动范围参考：和圈界时一样的红色虚线
  if (!S.circle) drawBoundary();
  S.oilPick.points.forEach((pt, i) => {
    const ll = mapLL(pt[0], pt[1]);
    const icon = L.divIcon({
      className: 'op-marker',
      html: `<div class="op-dot"><span class="op-i">🧈</span><span class="op-n">${i + 1}</span></div>`,
      iconSize: [36, 36], iconAnchor: [18, 18]
    });
    const m = L.marker(ll, { icon, interactive: false, zIndexOffset: 500 }).addTo(S.map);
    S.oilPickMarkers.push(m);
  });
}
function updateOilPickCount() {
  const n = S.oilPick ? S.oilPick.points.length : 0;
  const el = $('#op-count'); if (el) el.textContent = `已选 ${n} 个位置${n ? '' : ' · 0 个也可以保存（开局自动铺点）'}`;
  const tip = $('#op-tip');
  if (tip) tip.textContent = n === 0
    ? '拖动地图，把屏幕中心的十字准星对准步道、广场或路边，点“加准星点”；也可以直接点地图。最多 24 个，0 个也可以保存（开局自动铺点）。'
    : `已点 ${n} 个位置。继续点需要的步道/广场；开局优先使用这些点，数量不足会自动补点，超过本局油块总数的点不会使用。`;
}
function undoOilPickPoint() {
  if (!S.oilPick || !S.oilPick.points.length) return;
  S.oilPick.points.pop();
  drawOilPicker(); updateOilPickCount();
}
function clearOilPickPoints() {
  if (!S.oilPick) return;
  S.oilPick.points = [];
  drawOilPicker(); updateOilPickCount();
}
async function saveOilPickPoints() {
  if (!S.oilPick) return;
  const pts = S.oilPick.points.slice();
  const btn = $('#op-save'); if (btn) btn.disabled = true;
  try {
    const d = await api('/api/oil-points', { code: S.code, id: S.me.id, points: pts });
    if (S.room) S.room.oilPositions = d.points || pts;
    closeOilPicker(true);
    toast(d.count ? `已保存 ${d.count} 个黄油位置` : '已清空自定义位置，开局自动铺点', 'good');
  } catch (e) {
    toast(e.message, 'bad');
  } finally {
    if (btn) btn.disabled = false;
  }
}
function closeOilPicker(toLobby) {
  document.body.classList.remove('oil-picking');
  $('#oil-picker').classList.add('hidden');
  (S.oilPickMarkers || []).forEach((m) => { try { S.map.removeLayer(m); } catch (e) {} });
  S.oilPickMarkers = [];
  S.oilPick = null;
  if (toLobby) go('lobby');
}

/* 激光：中心线 + 左右两条边界线；前 1/3（200m）红色直接扣命，后 2/3 黑色第一次标记、第二次扣命 */
function laserOffsetPoint(lat, lng, angleDeg, distM, lateralM) {
  const a = angleDeg * Math.PI / 180;
  const east = Math.sin(a) * distM + Math.cos(a) * lateralM;
  const north = Math.cos(a) * distM - Math.sin(a) * lateralM;
  const mLat = 111320, mLng = 111320 * Math.cos((lat * Math.PI) / 180) || 1;
  return [lat + north / mLat, lng + east / mLng];
}
function clearLaserLayers() {
  if (!S.laserLayer) return;
  S.laserLayer.clearLayers();
}
function laserLine(group, a, b, color, dashed) {
  L.polyline([mapLL(a[0], a[1]), mapLL(b[0], b[1])], { color, weight: dashed ? 2 : 3, opacity: dashed ? 0.7 : 0.95,
    dashArray: dashed ? '9,7' : null, pane: 'fxPane', interactive: false }).addTo(group);
}
function drawLasers() {
  if (!S.map) return;
  if (!S.laserLayer) S.laserLayer = L.layerGroup().addTo(S.map);
  clearLaserLayers();
  const now = Date.now();
  (S.lasers || []).forEach((lz) => {
    if (lz.lat == null || lz.lng == null) return;
    const angle = Number(lz.angle || 0);
    const len = Number(lz.len || 1800);
    const kill = Number(lz.killLen || 600);
    const half = Number(lz.width || 20) / 2;
    const halfLate = Number(lz.widthLate || 40) / 2;
    const p0 = [lz.lat, lz.lng];
    const pKillC = laserOffsetPoint(lz.lat, lz.lng, angle, kill, 0);
    const pEndC = laserOffsetPoint(lz.lat, lz.lng, angle, len, 0);
    const pKillL = laserOffsetPoint(lz.lat, lz.lng, angle, kill, -half);
    const pKillR = laserOffsetPoint(lz.lat, lz.lng, angle, kill, half);
    const pEndL = laserOffsetPoint(lz.lat, lz.lng, angle, len, -halfLate);
    const pEndR = laserOffsetPoint(lz.lat, lz.lng, angle, len, halfLate);
    const armed = !!lz.resolved;
    if (!armed) {
      // 预警期：三线虚化，角度完全来自算子，不显示任何角度读数
      laserLine(S.laserLayer, p0, pKillL, '#ff3b3b', true);
      laserLine(S.laserLayer, p0, pKillR, '#ff3b3b', true);
      laserLine(S.laserLayer, p0, pEndC, '#ff8a8a', true);
      return;
    }
    // 发射后 5 秒：全图可见，前段红色（直接扣 1 条命）+ 后段黑色（只标记）
    L.polygon([mapLL(...p0), mapLL(...pKillL), mapLL(...pKillR)], { color: '#ff2d2d', weight: 2, fillColor: '#ff2d2d', fillOpacity: 0.16, pane: 'fxPane', interactive: false }).addTo(S.laserLayer);
    L.polygon([mapLL(...pKillL), mapLL(...pEndL), mapLL(...pEndR), mapLL(...pKillR)], { color: '#111', weight: 2, fillColor: '#111', fillOpacity: 0.14, pane: 'fxPane', interactive: false }).addTo(S.laserLayer);
    laserLine(S.laserLayer, p0, pKillL, '#ff2d2d', false);
    laserLine(S.laserLayer, p0, pKillR, '#ff2d2d', false);
    laserLine(S.laserLayer, pKillL, pEndL, '#111', false);
    laserLine(S.laserLayer, pKillR, pEndR, '#111', false);
    laserLine(S.laserLayer, p0, pKillC, '#ff2d2d', false);
    laserLine(S.laserLayer, pKillC, pEndC, '#111', false);
  });
}
/* 鼠王被动庇佑：40 米金色光环，范围内每只鼠可闪避一次 */
function updateKingHalos() {
  if (!S.map) return;
  if (!S.kingHalos) S.kingHalos = new Map();
  const seen = new Set();
  (S.players || []).forEach((p) => {
    if (p.r !== 'mouse' || p.rc !== 'king' || p.lat == null || p.lng == null) return;
    const r = Number(S.room && S.room.kingShelterR) || 60;
    seen.add(p.id);
    let c = S.kingHalos.get(p.id);
    if (!c) {
      c = L.circle(mapLL(p.lat, p.lng), { radius: r, color: '#f6c453', weight: 2, opacity: 0.85,
        fillColor: '#f6c453', fillOpacity: 0.1, pane: 'auraPane', interactive: false }).addTo(S.map);
      S.kingHalos.set(p.id, c);
    }
    c.setLatLng(mapLL(p.lat, p.lng));
    c.setRadius(r);
  });
  S.kingHalos.forEach((c, id) => { if (!seen.has(id)) { try { S.map.removeLayer(c); } catch (e) {} S.kingHalos.delete(id); } });
}

function updateMarkers() {
  if (!S.map) return;
  // 总测试：默认跟随当前视角，手动拖图后停止跟随，点地图定位按钮再回中心
  if (S.room && S.room.testDual && isHost() && S.mapFollow !== false) {
    const focus = (S.viewAs === 'mouse') ? S.testMousePos : S.testCatPos;
    if (focus) { try { S.map.panTo(mapLL(focus.lat, focus.lng), { animate: false }); } catch (e) {} }
  }
  const seen = new Set();
  const enemy = !!(S.enemyView && isHost() && S.room && S.room.testMode);
  const enemyRole = ((S.meInfo && S.meInfo.role) === 'cat') ? 'mouse' : 'cat';
  // 猫的箭头只给“自己的猫”看；其他猫的箭头一律不画。
  function ownCatArrow(p) {
    const isMeCat = p.id === meId() && p.r === 'cat';
    const isTestCat = !!(isHost() && S.room && S.room.testMode && S.testInfo && S.testInfo.cat
      && S.testInfo.cat.id === p.id && (S.viewAs === 'cat' || S.viewAs === 'both'));
    if (!isMeCat && !isTestCat) return null;
    const info = isMeCat ? (S.meInfo || {}) : (S.testInfo.cat || {});
    const near = info.nearest;
    if (!near || near.ang == null) return null;
    return Number(near.ang);
  }

  S.players.forEach((p) => {
    if (p.spect || p.lat == null || p.lng == null) return;
    // 敌对视角：直接按敌方阵营的可见性渲染，隐身中的对方不会出现在地图上
    if (enemy && p.r !== enemyRole && (p.gh || 0) > 0) return;
    const ll = mapLL(p.lat, p.lng);
    const me = p.id === meId();
    const off = !p.on;
    const ad = ownCatArrow(p);
    const arrowBelow = ad != null && Math.cos(ad * Math.PI / 180) < -0.28;
    // 猫视角：踩夹鼠打叉；被激光/分身命中的鼠显示次数（用非红色，避免和猫的红混淆）
    const catLook = (S.meInfo && S.meInfo.role === 'cat') || (isHost() && S.room && S.room.testMode && S.viewAs !== 'mouse');
    // 三种受伤来源各自有标记：激光左蓝、分身右下紫、夹子右上蓝叉；鼠本人也看得见
    const trapMk = !!(p.r === 'mouse' && Number(p.mk || 0) > 0);
    const hitLc = p.r === 'mouse' ? Number(p.lc || 0) : 0;
    const hitCc = p.r === 'mouse' ? Number(p.cc || 0) : 0;
    const lives = p.r === 'mouse' ? Math.max(0, Number(p.lv || 0)) : 0;
    const shieldOn = !!(p.r === 'mouse' && Number(p.sh || 0) > 0);
    // 胆小鼠本人：圈内有猫时显示红色指向箭头和猫数量
    const testShyView = !!(isHost() && S.room && S.room.testMode && S.testInfo && S.testInfo.mouse
      && S.testInfo.mouse.id === p.id && (S.viewAs === 'mouse' || S.viewAs === 'both'));
    const shyInfo = (me && p.rc === 'shy') ? (S.meInfo || {}).shyAlert : (testShyView ? (S.testInfo.mouse || {}).shyAlert : null);
    const shyArrowAd = shyInfo && shyInfo.n ? Number(shyInfo.ang) : null;
    const shyCats = shyInfo && shyInfo.n ? shyInfo.n : 0;
    const badges = [];
    if (trapMk) badges.push('<span class="mark-x">夹</span>');
    if (hitLc) badges.push(`<span class="hit-badge laser">光${hitLc}</span>`);
    if (hitCc) badges.push(`<span class="hit-badge clone">分${hitCc}</span>`);
    if (shieldOn) badges.push('<span class="shield-orb">盾</span>');
    if (p.sb) badges.push('<span class="shelter-orb">庇</span>');
    const sig = `${p.r}|${p.rc || ''}|${p.n}|${off ? 1 : 0}|${me ? 1 : 0}|${p.sp && p.sp > 12 ? 1 : 0}|${ad == null ? 'x' : Math.round(ad / 8)}|${arrowBelow ? 1 : 0}|${trapMk ? 1 : 0}|${hitLc}|${hitCc}|${shyArrowAd == null ? 'x' : Math.round(shyArrowAd / 8)}|${shyCats}|${lives}|${shieldOn ? 1 : 0}|${p.sb ? 1 : 0}`;
    const icon = (!S.markers.get(p.id) || S.markers.get(p.id)._sig !== sig) ? L.divIcon({ className: 'pm',
      html: `<div class="wrap">${me ? '<div class="ring"></div>' : ''}
      ${p.rc === 'king' ? '<div class="king-halo"></div>' : ''}
      ${p.sb ? '<div class="shelter-ring"></div>' : ''}
      ${shieldOn ? '<div class="shield-ring"></div>' : ''}
      ${p.r === 'mouse' ? `<div class="life-float ${lives > 1 ? 'multi' : ''}">${lives}❤</div>` : ''}
      <div class="dot ${p.r} ${off ? 'off' : ''} ${me ? 'self' : ''}">${roleAvatarP(p)}</div>
      ${p.rc === 'king' ? '<div class="crown">👑</div>' : ''}
      ${badges.length ? `<div class="badges">${badges.join('')}</div>` : ''}
      ${ad == null ? '' : `<div class="cat-arrow" style="--a:${ad}deg"></div>`}
      ${shyArrowAd == null ? '' : `<div class="shy-arrow" style="--a:${shyArrowAd}deg"></div>`}
      <div class="lb">${esc(p.n)}${p.sp && p.sp > 12 ? ' <span class="fast">🚴</span>' : ''}${shyCats ? ` <span class="shy-cats">🐱×${shyCats}</span>` : ''}</div></div>`,
      iconSize: [32, 32], iconAnchor: [16, 16] }) : null;

    // 用户拖动地图后不自动抢回镜头；只有点击地图上的定位按钮才回到以头像为中心
    if (me && S.mapFollow !== false && !S.oilPick && !S.boundaryEdit) {
      const moved = !S.lastFollowPos || haversine(S.lastFollowPos.lat, S.lastFollowPos.lng, ll.lat, ll.lng) >= 1.5;
      if (!S.mapSelfCentered) { S.mapSelfCentered = true; try { S.map.setView(ll, mapZoom()); } catch (e) {}; S.lastFollowPos = { lat: ll.lat, lng: ll.lng }; }
      else if (moved) { try { S.map.panTo(ll, { animate: false }); } catch (e) {}; S.lastFollowPos = { lat: ll.lat, lng: ll.lng }; }
    }
    seen.add(p.id);
    let m = S.markers.get(p.id);
    if (!m) {
      m = L.marker(ll, { icon, pane: 'playerPane', zIndexOffset: me ? 400 : (p.r === 'cat' ? 200 : 100) }).addTo(S.map);
      m._sig = sig;
      m._lat = p.lat; m._lng = p.lng;
      m.on('click', (e) => {
        L.DomEvent.stopPropagation(e);
        // 关键：不能闭包用建 marker 时那个玩家对象。换角色（或同一房间重开下一局）后
        // 服务端会推新对象，旧对象还停在上一局的角色上，卡片就会一直显示老角色。
        // 点击时按 id 从最新 S.players 里重新取，拿不到才退回建 marker 时的对象。
        const fresh = (S.players || []).find((x) => x && x.id === p.id) || p;
        onMarker(fresh);
      });
      S.markers.set(p.id, m);
    } else {
      // 坐标没变就不触发 Leaflet 重绘；45 人 1Hz 全量状态下能省掉大量无意义 setLatLng。
      if (m._lat !== p.lat || m._lng !== p.lng) {
        m.setLatLng(ll);
        m._lat = p.lat; m._lng = p.lng;
      }
      if (icon) { m.setIcon(icon); m._sig = sig; }
    }
  });

  S.markers.forEach((m, id) => {
    if (!seen.has(id)) { try { S.map.removeLayer(m); } catch (e) {} S.markers.delete(id); }
  });

  // 鼠多时只收起“别人的名字牌”：自己/鼠王保留，头像和状态角标仍在地图上。
  const denseMice = S.players.filter((p) => p && p.r === 'mouse' && !p.spect && p.lat != null).length >= 25;
  S.markers.forEach((m, id) => {
    const p = S.players.find((x) => x && x.id === id);
    const el = m && m.getElement && m.getElement();
    if (!el || !p) return;
    el.classList.toggle('dense-hide-label', denseMice && p.r === 'mouse' && p.id !== meId() && p.rc !== 'king');
  });

  /* 同一片区域鼠很多时：自己的头像永远最清楚；其他鼠按离自己的距离梯度淡化，
     最近的其他人最淡，越远越恢复，避免多只鼠叠在一起完全看不清。 */
  {
    const focusId = (isHost() && S.room && S.room.testMode && S.viewPlayerId) ? S.viewPlayerId : meId();
    const focus = (S.players || []).find((p) => p && p.id === focusId && p.lat != null);
    // 鼠王始终完整显示，不参与“邻近鼠淡化”，避免被当成普通鼠一起压透明。
    (S.players || []).forEach((p) => {
      if (!p || p.r !== 'mouse' || p.rc !== 'king') return;
      const km = S.markers.get(p.id); const ke = km && km.getElement();
      if (ke) { ke.style.opacity = '1'; ke.style.filter = 'none'; }
    });
    const mousePts = (S.players || []).filter((p) => p && p.r === 'mouse' && !p.spect && p.lat != null && p.id !== focusId);
    // 猫视角：离猫最近的那只鼠就是“当前目标”，必须完整显示头像和名字，不能压透明。
    const catFocus = !!(focus && focus.r === 'cat');
    if (focus && mousePts.length >= 2) {
      const near = mousePts.map((p) => ({ p, d: haversine(focus.lat, focus.lng, p.lat, p.lng) }))
        .filter((x) => x.d <= 90)
        .sort((a, b) => a.d - b.d);
      if (near.length >= 2) {
        near.forEach(({ p, d }, i) => {
          const m = S.markers.get(p.id);
          const el = m && m.getElement();
          if (!el) return;
          if (p.rc === 'king' || (catFocus && i === 0)) {
            el.style.opacity = '1'; el.style.filter = 'none';
            m.setZIndexOffset(catFocus && i === 0 ? 600 : 400);
            return;
          }
          const op = d <= 12 ? 0.24 : Math.min(0.86, 0.24 + (d - 12) / 78 * 0.62);
          el.style.opacity = String(Math.round(op * 100) / 100);
          el.style.filter = `saturate(${0.6 + op * 0.4})`;
          m.setZIndexOffset(100 + (near.length - i));
        });
        const selfM = S.markers.get(focusId);
        if (selfM) { selfM.setZIndexOffset(500); const e = selfM.getElement(); if (e) { e.style.opacity = '1'; e.style.filter = 'none'; } }
      } else {
        mousePts.forEach((p) => { const m = S.markers.get(p.id); const e = m && m.getElement(); if (e) { e.style.opacity = '1'; e.style.filter = 'none'; } });
      }
    } else {
      mousePts.forEach((p) => { const m = S.markers.get(p.id); const e = m && m.getElement(); if (e) { e.style.opacity = '1'; e.style.filter = 'none'; } });
    }
  }

  // 鼠夹：猫和管理员可见；老鼠只有走到触发距离内才看得见，避免提前绕开
  if (!S.trapMarkers) S.trapMarkers = new Map();
  const seenTraps = new Set();
  let trapViewer = myPlayer();
  if (isHost() && S.room && S.room.testMode && S.viewAs === 'mouse') {
    const selectedMouse = (S.players || []).find((p) => p && p.id === S.viewPlayerId && p.r === 'mouse' && p.lat != null);
    trapViewer = selectedMouse || (S.testInfo && S.testInfo.mouse) || trapViewer;
  }
  const trapMouseView = !!(trapViewer && trapViewer.r === 'mouse');
  const trapSeeR = Number(S.room && S.room.trapSeeR) || 20;
  (S.traps || []).forEach((tr) => {
    if (tr.lat == null || tr.used) return; // 触发过的鼠夹已经消耗，地图上必须消失
    // 鼠视角（含管理员切到鼠）只按服务端 seeR 显示，测试状态里即使被标成 mine 也不能提前看到全场。
    if (trapMouseView) {
      const d = trapViewer.lat == null ? Infinity : haversine(trapViewer.lat, trapViewer.lng, tr.lat, tr.lng);
      if (d > trapSeeR) return;
    }
    const id = tr.id;
    seenTraps.add(id);
    const sig = `${tr.mine ? 1 : 0}|${tr.used ? 1 : 0}`;
    const trapIcon = () => L.divIcon({ className: 'trap-pin-wrap', html: `<div class="trap-pin ${tr.mine ? 'mine' : ''} ${tr.used ? 'used' : ''}"><span class="trap-diamond">🪤</span></div>`, iconSize: [28, 28], iconAnchor: [14, 14] });
    let m = S.trapMarkers.get(id);
    if (!m) {
      const icon = trapIcon();
      m = L.marker(mapLL(tr.lat, tr.lng), { icon, zIndexOffset: 150 }).addTo(S.map);
      m._sig = sig;
      m.on('click', (e) => { L.DomEvent.stopPropagation(e); if (tr.mine) askTrapPickup(tr); else toast(tr.used ? '这个鼠夹已经触发过了' : '这是陷阱猫的鼠夹，别踩上去', 'bad'); });
      S.trapMarkers.set(id, m);
    } else {
      m.setLatLng(mapLL(tr.lat, tr.lng));
      if (m._sig !== sig) { m.setIcon(trapIcon()); m._sig = sig; }
    }
  });
  S.trapMarkers.forEach((m, id) => { if (!seenTraps.has(id)) { try { S.map.removeLayer(m); } catch (e) {} S.trapMarkers.delete(id); } });

  updateKingHalos();
  drawLasers();

  // 只有死者本人能看到自己的死亡点和猫当时的位置
  const dth = !enemy && S.meInfo && S.meInfo.death;
  if (dth && dth.lat != null && dth.lng != null) {
    const dll = mapLL(dth.lat, dth.lng);
    if (!S.deathMarker) {
      const icon = L.divIcon({ className: 'death-wrap', html: '<div class="death-pin">☠️</div>', iconSize: [30, 30], iconAnchor: [15, 15] });
      S.deathMarker = L.marker(dll, { icon, interactive: false, zIndexOffset: 500 }).addTo(S.map);
    } else S.deathMarker.setLatLng(dll);
    if (dth.catLat != null && dth.catLng != null) {
      const line = [mapLL(dth.catLat, dth.catLng), dll];
      if (!S.deathLine) S.deathLine = L.polyline(line, { color: '#8f261b', weight: 2, dashArray: '7 6', opacity: .85 }).addTo(S.map);
      else S.deathLine.setLatLngs(line);
    }
  } else {
    if (S.deathMarker) { try { S.map.removeLayer(S.deathMarker); } catch (e) {} S.deathMarker = null; }
    if (S.deathLine) { try { S.map.removeLayer(S.deathLine); } catch (e) {} S.deathLine = null; }
  }
  updateShyCircle();
  updateRangeCircles();
  updateNightmareFog();
  updateHoldFog();
}

/* 猫的抓捕参考圈：自己的抓捕半径；陷阱猫额外一圈蓝色“踩夹抓捕范围” */
function updateRangeCircles() {
  if (!S.map) return;
  const test = !!(S.room && S.room.testMode && isHost());
  const testCatView = test && (S.viewAs === 'cat' || S.viewAs === 'both');
  const testMouseView = test && (S.viewAs === 'mouse' || S.viewAs === 'both');
  const catInfo = testCatView
    ? ((S.testInfo && S.testInfo.cat) || null)
    : ((S.meInfo && S.meInfo.role === 'cat') ? S.meInfo : null);
  const catPos = testCatView ? (S.testInfo && S.testInfo.cat) : myPlayer();
  const on = !!(catInfo && catPos && catPos.lat != null && S.room && S.room.phase !== 'ended');
  if (!on) {
    ['rangeCircle', 'trapRangeCircle'].forEach((k) => {
      if (S[k]) { try { S.map.removeLayer(S[k]); } catch (e) {} S[k] = null; }
    });
  } else {
    const ll = mapLL(catPos.lat, catPos.lng);
    const r = Math.max(5, Number(catInfo.catchR) || Number(S.room.catchRadius) || 20);
    if (!S.rangeCircle) S.rangeCircle = L.circle(ll, { radius: r, color: '#ff6a5a', weight: 2, opacity: .85,
      fillColor: '#ff6a5a', fillOpacity: .05, dashArray: '7 7', pane: 'auraPane', interactive: false }).addTo(S.map);
    S.rangeCircle.setLatLng(ll); S.rangeCircle.setRadius(r);
    const trapR = Number(S.room.trapCatchR) || 50;
    const showTrap = catInfo.rc === 'trap';
    if (showTrap) {
      if (!S.trapRangeCircle) S.trapRangeCircle = L.circle(ll, { radius: trapR, color: '#3f8cff', weight: 2, opacity: .8,
        fillColor: '#3f8cff', fillOpacity: .045, dashArray: '4 8', pane: 'auraPane', interactive: false }).addTo(S.map);
      S.trapRangeCircle.setLatLng(ll); S.trapRangeCircle.setRadius(trapR);
    } else if (S.trapRangeCircle) { try { S.map.removeLayer(S.trapRangeCircle); } catch (e) {} S.trapRangeCircle = null; }
  }
  // 拳击鼠：自己的 100 米拳击范围圈，和猫的抓捕圈分开显示
  const mouseInfo = testMouseView
    ? ((S.testInfo && S.testInfo.mouse) || null)
    : ((S.meInfo && S.meInfo.role === 'mouse') ? S.meInfo : null);
  const mousePos = testMouseView ? (S.testInfo && S.testInfo.mouse) : myPlayer();
  const punchOn = !!(mouseInfo && mouseInfo.rc === 'southern' && mousePos && mousePos.lat != null && S.room && S.room.phase !== 'ended');
  if (punchOn) {
    const ll = mapLL(mousePos.lat, mousePos.lng);
    const pr = Math.max(10, Number(S.room.punchR) || 100);
    if (!S.punchRangeCircle) S.punchRangeCircle = L.circle(ll, { radius: pr, color: '#38b6ff', weight: 2.5, opacity: .9,
      fillColor: '#38b6ff', fillOpacity: .09, dashArray: '8 7', pane: 'auraPane', interactive: false }).addTo(S.map);
    S.punchRangeCircle.setLatLng(ll); S.punchRangeCircle.setRadius(pr);
  } else if (S.punchRangeCircle) { try { S.map.removeLayer(S.punchRangeCircle); } catch (e) {} S.punchRangeCircle = null; }
}

/* 破坏猫专属：破坏引导弹窗。服务端只把 maoCasting 下发给本人，不广播给其他玩家。 */
function updateMaoProgress() {
  let el = document.getElementById('mao-progress');
  if (!el) {
    el = document.createElement('div');
    el.id = 'mao-progress';
    noticeStack().appendChild(el);
    layoutNoticeStack();
  }
  let actor = null, info = null;
  if (S.room && S.room.testMode && isHost() && S.testInfo) {
    const viewCat = !S.room.testDual || S.viewAs === 'cat' || S.viewAs === 'both';
    if (viewCat && S.testInfo.cat) { actor = S.testInfo.cat; info = S.testInfo.cat; }
  } else {
    actor = myPlayer(); info = S.meInfo || {};
  }
  const casting = actor && actor.rc === 'mao' ? Number((info && (info.maoCasting != null ? info.maoCasting : info.mao)) || 0) : 0;
  if (!casting || !S.room || S.room.phase !== 'run') {
    S.maoEndAt = 0; S.maoActor = '';
    el.style.display = 'none';
    return;
  }
  const nowMs = Date.now();
  if (!S.maoEndAt || S.maoActor !== actor.id) { S.maoActor = actor.id; S.maoEndAt = nowMs + casting * 1000; }
  let left = Math.max(0, Math.ceil((S.maoEndAt - nowMs) / 1000));
  // 服务端偶尔会下发更高的剩余秒数（重新开始破坏），这时以服务端为准重锚一次
  if (casting > left + 2) { S.maoEndAt = nowMs + casting * 1000; left = casting; }
  if (!left) { el.style.display = 'none'; return; }
  el.style.display = 'flex';
  el.innerHTML = `<span class="mp-ic">🧶</span><span class="mp-tx"><b>正在破坏黄油</b><i>${left}s 后完成 · 离开 60 米会中断</i></span>`;
}


function noticeStack() {
  let st = document.getElementById('notice-stack');
  if (!st) {
    st = document.createElement('div');
    st.id = 'notice-stack';
    (document.getElementById('scr-game') || document.getElementById('game') || document.body).appendChild(st);
  }
  return st;
}
function layoutNoticeStack() {
  const st = document.getElementById('notice-stack');
  if (!st) return;
  const hud = document.querySelector('#scr-game .hud-top');
  const bottom = hud ? Math.max(0, hud.getBoundingClientRect().bottom) : 96;
  // 顶部图标栏会超出 hud-top 的布局盒；给通知栈留出固定安全区，任何弹窗都不压住按钮。
  st.style.top = `${Math.round(Math.max(bottom + 8, 150))}px`;
}
function hideDangerOverlay() {
  const el = document.getElementById('danger-vignette');
  const banner = document.getElementById('danger-banner');
  if (el) { el.classList.remove('on'); el.remove(); }
  if (banner) { banner.classList.remove('show'); banner.textContent = ''; }
}
function updateDangerOverlay() {
  let el = document.getElementById('danger-vignette');
  if (!el) {
    el = document.createElement('div');
    el.id = 'danger-vignette';
    (document.getElementById('game') || document.body).appendChild(el);
  }
  const st = noticeStack();
  let banner = document.getElementById('danger-banner');
  if (!banner) {
    banner = document.createElement('div');
    banner.id = 'danger-banner';
    st.appendChild(banner);
  }
  const test = !!(S.room && S.room.testMode && isHost() && S.room.testDual);
  const info = test
    ? ((S.viewAs === 'mouse' && S.testInfo && S.testInfo.mouse) ? S.testInfo.mouse : null)
    : (S.meInfo || null);
  const a = info && info.alert;
  const on = !!(a && a.red && S.room && S.room.phase === 'run' && S.screen === 'game');
  el.classList.toggle('on', on);
  banner.classList.toggle('show', on);
  if (on) {
    const kind = a.laser ? 'laser' : (a.trap ? 'trap' : 'cat');
    const text = a.laser ? '激光锁定 · 立即离开光束' : (a.trap ? '你踩中了鼠夹 · 陷阱猫正在锁定' : `猫在 ${a.dist == null ? '附近' : a.dist + ' 米内'}`);
    el.dataset.kind = kind;
    el.dataset.text = text;
    banner.dataset.kind = kind;
    banner.textContent = text;
    layoutNoticeStack();
  }
}

/* 胆小鼠：自己脚下常显一个以头像为中心的视野圈 */
function updateShyCircle() {
  if (!S.map) return;
  const me = myPlayer();
  const r = S.room || {};
  const info = S.meInfo || {};
  const testView = !!(r.testMode && isHost() && S.testInfo && S.testInfo.mouse &&
    (r.testDual ? S.viewAs === 'mouse' : me && me.r === 'mouse'));
  const anchor = testView ? S.testInfo.mouse : me;
  const shown = testView ? S.testInfo.mouse : info;
  const on = !!(anchor && anchor.lat != null && shown && shown.rc === 'shy');
  if (!on) {
    if (S.shyCircle) { try { S.map.removeLayer(S.shyCircle); } catch (e) {} S.shyCircle = null; }
    return;
  }
  const ll = mapLL(anchor.lat, anchor.lng);
  const radius = Math.max(50, Number(shown.shyR) || 160);
  if (!S.shyCircle) {
    S.shyCircle = L.circle(ll, {
      radius, color: '#2f7fe0', weight: 2, opacity: .85, fillColor: '#2f7fe0', fillOpacity: .06, dashArray: '8 8', interactive: false
    }).addTo(S.map);
  } else {
    S.shyCircle.setLatLng(ll);
    S.shyCircle.setRadius(radius);
  }
}

/* 梦魇：全图灰黑，只以自己头像为圆心保留半径视野；每个人独立计算，不共享 */
function updateNightmareFog() {
  if (!S.map) return;
  const r = S.room || {};
  const v = r.vision;
  const me = myPlayer();
  const test = !!(r.testMode && isHost() && S.testInfo);
  const anchor = test
    ? ((S.viewAs === 'cat' && S.testInfo.cat) || (S.viewAs === 'mouse' && S.testInfo.mouse) || S.testInfo.cat || S.testInfo.mouse)
    : me;
  const active = !!(v && v.r && anchor && anchor.lat != null && (test || me.r !== 'spectator'));
  const mapEl = document.getElementById('map');
  if (mapEl) mapEl.classList.remove('nv-dark');
  let fog = document.getElementById('nightmare-fog');
  let ring = document.getElementById('nightmare-ring');
  if (!fog && mapEl) {
    fog = document.createElement('div');
    fog.id = 'nightmare-fog';
    mapEl.appendChild(fog);
  }
  if (!ring && mapEl) {
    ring = document.createElement('div');
    ring.id = 'nightmare-ring';
    mapEl.appendChild(ring);
  }
  if (!fog || !ring) return;
  if (!active) {
    fog.style.display = 'none'; ring.style.display = 'none';
    return;
  }
  const ll = mapLL(anchor.lat, anchor.lng);
  const pt = S.map.latLngToContainerPoint(ll);
  const edge = mapLL(anchor.lat + (Number(v.r) || 100) / 111320, anchor.lng);
  const p2 = S.map.latLngToContainerPoint(edge);
  const rp = Math.max(42, Math.hypot(p2.x - pt.x, p2.y - pt.y));
  fog.style.display = 'block';
  // 圈外必须是真正的黑色遮罩（保留圈内地图原色），不再只是“压暗”
  fog.style.background = `radial-gradient(circle at ${pt.x}px ${pt.y}px, rgba(0,0,0,0) 0 ${rp}px, rgba(0,0,0,.995) ${rp + 1}px, #000 ${rp + 3}px)`;
  ring.style.display = 'block';
  ring.style.width = ring.style.height = (rp * 2) + 'px';
  ring.style.left = (pt.x - rp) + 'px';
  ring.style.top = (pt.y - rp) + 'px';
}

/* 准备阶段（“老鼠先躲”倒计时）：猫被关在出发点 90 米圈里，圈外视野全被挡住 */
let holdToastAt = 0;
let holdWarnNum = 0, holdWarnShownAt = 0;
function updateHoldFog() {
  if (!S.map) return;
  const r = S.room || {};
  const h = r.hold;
  const mapEl = document.getElementById('map');
  let fog = document.getElementById('hold-fog');
  let ring = document.getElementById('hold-ring');
  let lbl = document.getElementById('hold-tip');
  if (mapEl) {
    if (!fog) { fog = document.createElement('div'); fog.id = 'hold-fog'; mapEl.appendChild(fog); }
    if (!ring) { ring = document.createElement('div'); ring.id = 'hold-ring'; mapEl.appendChild(ring); }
    if (!lbl) { lbl = document.createElement('div'); lbl.id = 'hold-tip'; mapEl.appendChild(lbl); }
  }
  if (!fog || !ring) return;
  const active = !!(h && h.lat != null && r.phase === 'hide');
  if (!active) {
    fog.style.display = 'none'; ring.style.display = 'none';
    if (lbl) lbl.style.display = 'none';
    return;
  }
  const ll = mapLL(h.lat, h.lng);
  const pt = S.map.latLngToContainerPoint(ll);
  const edge = mapLL(h.lat + (Number(h.r) || 90) / 111320, h.lng);
  const p2 = S.map.latLngToContainerPoint(edge);
  const rp = Math.max(38, Math.hypot(p2.x - pt.x, p2.y - pt.y));
  fog.style.display = 'block';
  fog.style.background = `radial-gradient(circle at ${pt.x}px ${pt.y}px, rgba(0,0,0,0) 0 ${rp}px, rgba(0,0,0,.99) ${rp + 1}px, #000 ${rp + 3}px)`;
  ring.style.display = 'block';
  ring.style.width = ring.style.height = (rp * 2) + 'px';
  ring.style.left = (pt.x - rp) + 'px';
  ring.style.top = (pt.y - rp) + 'px';
  if (lbl) {
    // 倒计时必须一秒一秒地跳：服务端 state 大约每 1~2 秒推一次，光靠它就会一下跳 2-3 秒，
    // 所以这里用本地计时器刷新文案，几何位置仍由地图事件驱动。
    lbl.style.display = 'block';
    lbl.style.left = pt.x + 'px';
    lbl.style.top = Math.max(6, pt.y - rp - 30) + 'px';
    tickHoldLabel(lbl);
    ensureHideTicker();
  }
}

/* 准备期专用计时器：猫的圈内倒计时 + 鼠的“猫队还有 Ns 出发”都靠它逐秒刷新 */
function ensureHideTicker() {
  if (S.hideTickId) return;
  S.hideTickId = setInterval(() => {
    const r = S.room || {};
    if (r.phase !== 'hide') return;
    tickHoldLabel(document.getElementById('hold-tip'));
    if (myRole() === 'mouse') tickHideBanner();
  }, 500);
}

/* 逐秒刷新“老鼠还能躲 Ns”：以服务端下发的剩余秒数为基准，本地 500ms 递减，
   不依赖推送频率，也不受手机与服务端时钟偏差影响（偏差大时 endsAt 会显示成 44s）。 */
function holdLeftSeconds() {
  const r = S.room || {};
  const h = r.hold;
  if (!h || r.phase !== 'hide') return 0;
  if (S.holdBaseEndsAt !== h.endsAt) {
    // 新一局 / 服务端调整了结束时间：重新采样基准
    S.holdBaseEndsAt = h.endsAt;
    S.holdBaseAt = Date.now();
    S.holdBaseLeft = h.left != null ? Number(h.left) : Math.max(0, ((h.endsAt || 0) - Date.now()) / 1000);
    holdWarnNum = 0;
  }
  return Math.max(0, Math.ceil(S.holdBaseLeft - (Date.now() - S.holdBaseAt) / 1000));
}
function tickHoldLabel(lbl) {
  if (!lbl) return;
  const r = S.room || {};
  const h = r.hold;
  if (!h || r.phase !== 'hide') { lbl.style.display = 'none'; return; }
  const left = holdLeftSeconds();
  lbl.textContent = left > 0 ? `准备中 · 老鼠还能躲 ${left}s` : '准备中 · 即将放出';
}

/* 猫越过出发圈时的“遵守规则”警告：红框横幅 + 圈线闪红 + 震两下，越界次数会累计 */
function warnHoldLeave(n) {
  const serverNum = Number(n) || 0;
  holdWarnNum = Math.max(holdWarnNum + (serverNum > holdWarnNum ? 1 : 0), serverNum);
  if (!holdWarnNum) holdWarnNum = 1;
  const nowT = Date.now();
  if (nowT - holdWarnShownAt < 1200) return;
  holdWarnShownAt = nowT;
  let box = document.getElementById('hold-warn');
  if (!box) {
    box = document.createElement('div');
    box.id = 'hold-warn';
    box.innerHTML = '<div class="h"></div><div class="s"></div>';
    document.body.appendChild(box);
  }
  const left = holdLeftSeconds();
  const h1 = box.querySelector('.h'), s1 = box.querySelector('.s');
  if (h1) h1.textContent = holdWarnNum > 1 ? `⛔ 第 ${holdWarnNum} 次越界 · 请遵守规则` : '⛔ 准备阶段不能离开出发圈';
  if (s1) s1.textContent = left > 0
    ? `猫必须待在圈内，等老鼠躲好（还有 ${left} 秒）才能出发`
    : '猫必须待在圈内，等倒计时结束才能出发';
  box.classList.remove('show');
  void box.offsetWidth;
  box.classList.add('show');
  clearTimeout(warnHoldLeave._t);
  warnHoldLeave._t = setTimeout(() => box.classList.remove('show'), 2800);
  const ring = document.getElementById('hold-ring');
  if (ring) {
    ring.classList.remove('alert');
    void ring.offsetWidth;
    ring.classList.add('alert');
    setTimeout(() => ring.classList.remove('alert'), 1150);
  }
  try { vibrate([60, 45, 60]); } catch (e) {}
}
// 调试/验收钩子：便于在浏览器里直接触发“越界警告”看样式（不影响正常流程）
try { window.__warnHoldLeave = warnHoldLeave; } catch (e) {}

/* 鼠视角准备期横幅：同样逐秒倒数，不再写死“5 分钟”；基准取服务端下发的剩余秒数 */
function tickHideBanner() {
  const r = S.room || {};
  if (r.phase !== 'hide') return;
  const banner = document.getElementById('banner');
  if (!banner) return;
  if (S.hideBannerEndsAt !== r.hideEndsAt) {
    S.hideBannerEndsAt = r.hideEndsAt;
    S.hideBannerAt = Date.now();
    S.hideBannerLeft = r.hideLeft != null ? Number(r.hideLeft) : Math.max(0, ((r.hideEndsAt || 0) - Date.now()) / 1000);
  }
  const left = Math.max(0, Math.ceil(S.hideBannerLeft - (Date.now() - S.hideBannerAt) / 1000));
  banner.textContent = left > 0
    ? `快跑！猫队还有 ${left}s 出发 · 打开地图能看到所有猫的位置`
    : '猫队已出发！快躲好 · 打开地图能看到所有猫的位置';
}

function onMarker(p) {
  const code = roleCodeOf(p);
  const name = ROLE_NAMES[code] || roleName(p.r);
  const desc = ROLE_GUIDE_DESC[code] || '';
  showSheet(`<div class="handle"></div><button class="close" onclick="hideSheet()">✕</button>
    <div class="role-info-head"><div class="role-info-av">${roleAvatarP(p)}</div><div class="role-info-id"><div class="role-info-name">${esc(p.n || p.name || '')}</div><div class="role-info-meta"><span class="role-kind ${p.r}">${roleName(p.r)}</span><span class="role-info-role">${esc(name)}</span></div></div></div>
    <div class="role-info-desc">${esc(desc)}</div>
    <div class="hint">点击地图上的头像或名字牌都能查看角色；所有玩家都能看到这些标记。</div>`);
}

/* ===== 技能展示：同一套文案给普通玩家 HUD 与管理员总测试面板 ===== */
function catSkillView(x, rage) {
  const rc = (x && x.rc) || 'clone';
  const cd = Math.max(0, Math.round(x && x.cd != null ? x.cd : ((x && x.skillReadyIn) || 0)));
  const need = Math.round(x && x.laserNeed ? x.laserNeed : 1500);
  const late = (x && x.stage) === 'late';
  if (rc === 'nightmare') {
    const used = !!(late ? x.nightLateUsed : x.nightEarlyUsed);
    return { t: '🌑 梦魇', used, cd: used ? 0 : cd, ready: !used && cd <= 0 };
  }
  if (rc === 'mao') {
    const mao = Number((x && (x.mao || x.maoCasting)) || 0);
    const busy = mao > 0;
    // 破坏完成后进入冷却，不再整局“用完了”
    return { t: '🧶 破坏黄油', used: false, busy, mao, cd: busy ? mao : cd, ready: !busy && cd <= 0 };
  }
  if (rc === 'trap') {
    return { t: '🪤 放鼠夹', cd, ready: cd <= 0, left: Number(x && x.trapLeft) || 0, max: Number(x && x.trapMax) || 0 };
  }
  if (rc === 'laser') {
    const have = Math.round((x && x.laserM) || 0);
    const aiming = !!(x && x.laserAiming);
    const aimLeft = Math.max(0, Math.round((x && x.laserAimLeft) || 0));
    if (aiming) return { t: '🔺 激光瞄准', cd: 0, charge: have < need, aiming: true, aimLeft, ready: false, s: `瞄准 ${aimLeft}s · 选方向` };
    return { t: '🔺 激光', cd, charge: have < need, ready: cd <= 0 && have >= need };
  }
  const active = (x && (x.cloneActiveIn || x.activeIn)) || 0;
  return { t: '🐾 假分身', cd, active, ready: cd <= 0 && active <= 0 };
}

function skillButtonLabel(v) {
  if (!v) return '';
  // 按钮只放技能名，避免“· 本阶段已用”把名字挤成省略号；
  // 使用次数/冷却放到下面两行。
  return v.t || '技能';
}
/* 所有技能按钮统一三行：冷却状态 / 条件或蓄力 / 技能名。
   不再把“搬空一块黄油”“放一只假老鼠”等说明塞进按钮。 */
function skillButtonInner(v, x) {
  const label = skillButtonLabel(v);
  const cd = Math.max(0, Number(v && v.cd) || 0);
  const rc = (x && x.rc) || '';
  let cdText = v && v.aiming ? `瞄准 ${Number(v.aimLeft) || 0}s` : (cd > 0 ? `冷却 ${cd}s` : '冷却 就绪');
  let cond = '条件 满足';
  if (v && v.busy) cond = `破坏中 ${Number(v.mao) || 0}s`;
  else if (v && v.aiming) cond = '条件 瞄准中';
  else if (rc === 'laser') cond = `蓄力 ${Math.round((x && x.laserM) || 0)}/${Math.round((x && x.laserNeed) || 1500)}m`;
  else if (rc === 'southern') cond = `蓄力 ${Math.round((x && x.punchM) || 0)}/${Math.round((x && x.punchNeed) || 1500)}m`;
  else if (rc === 'trap') cond = `剩余 ${Number(x && x.trapLeft) || 0}/${Number(x && x.trapMax) || 0}`;
  else if (rc === 'nightmare') cond = v && v.used ? '本阶段已用' : '条件 满足';
  else if (rc === 'mao') cond = (x && x.maoNear) ? '条件 满足' : '条件 未满足';
  else if (rc === 'engineer') cond = ((Number(x && (x.shield != null ? x.shield : x.shieldIn)) || 0) > 0) ? `无敌 ${Number(x.shield != null ? x.shield : x.shieldIn)}s` : ((x && x.shieldCharge) ? '条件 满足' : '条件 未满足');
  else if (rc === 'toy') cond = cd > 0 ? '假鼠 4 分钟' : '可放 4 分钟假鼠';
  else if (rc === 'white') cond = (x && (x.escapeIn || 0) > 0) ? `效果 ${x.escapeIn}s` : `奶酪 ${Number(x && x.cheese) || 0}/${Number(x && x.cheeseNeed) || 6}`;
  else if (v && v.active > 0) cond = `分身 ${v.active}s`;
  else if (rc === 'shy' || rc === 'king') cond = '被动 常驻';
  return `<span class="sk-cd2 ${cd > 0 ? 'cooling' : 'ready'}">${cdText}</span><span class="sk-m">${cond}</span><span class="sk-t">${label}</span>`;
}

function mouseSkillView(x) {
  const rc = (x && x.rc) || '';
  const cd = Math.max(0, Math.round(x && x.cd != null ? x.cd : ((x && x.skillReadyIn) || 0)));
  const shield = Math.max(0, Math.round(Number(x && (x.shield != null ? x.shield : x.shieldIn)) || 0));
  if (rc === 'engineer') return { t: '🔧 无敌护盾', s: shield > 0 ? `护盾中 ${shield}s` : ((x && x.shieldCharge) ? '就绪 · 点击开盾' : '搬空一块黄油可充能'), ready: !!(x && x.shieldCharge) && shield <= 0 };
  if (rc === 'southern') {
    const have = Math.round((x && x.punchM) || 0), need = Math.round((x && x.punchNeed) || 1500);
    return (x && x.punchReady) ? { t: '🥊 鼠鼠拳击', s: '就绪 · 100 米内猫禁攻 30s', ready: true } : { t: '🥊 鼠鼠拳击', s: `蓄力 ${have}/${need} 米`, ready: false };
  }
  if (rc === 'toy') return { t: '🧸 假老鼠', s: cd > 0 ? `冷却 ${cd}s` : '就绪 · 放一只假老鼠', ready: cd <= 0 };
  if (rc === 'shy') return { t: '🫣 隐身圈', s: '被动生效中', ready: false, passive: true };
  if (rc === 'king') return { t: '👑 鼠王庇护', s: `${(x && (x.lv != null ? x.lv : x.kingLives)) || 0} 条命 · 60 米庇护与羁绊献命`, ready: false, passive: true };
  // 取不到角色代码时不要兜底成小白鼠：宁可不出按钮，也不能让鼠王点出“逃生本能”。
  if (!rc) return { t: '', s: '', ready: false, passive: true, unknown: true };
  const need = (x && x.cheeseNeed) || 6, have = (x && x.cheese) || 0;
  let state = have < need ? `🧀 ${have}/${need}` : `就绪 · 一次用 ${need} 块`;
  if ((x && x.escapeIn) > 0) state = `效果中 ${x.escapeIn}s`;
  else if (cd > 0) state = `冷却 ${cd}s${have >= need ? ' · 奶酪已满' : ''}`;
  return { t: '💨 逃生本能', s: state, ready: have >= need && cd <= 0 };
}

/* 测试角色口袋：点一下直接对该测试猫/鼠使用道具 */
function testOilNear(x, wantBroken) {
  if (!x || x.lat == null) return null;
  const pts = (S.room && S.room.oil && S.room.oil.points) || [];
  let best = null, bd = Infinity;
  pts.forEach((pt) => {
    if (wantBroken ? !pt.broken : pt.complete) return;
    const d = haversine(x.lat, x.lng, pt.lat, pt.lng);
    if (d <= (wantBroken ? 30 : 25) && d < bd) { bd = d; best = pt; }
  });
  return best;
}

function testItemsHTML(x, role) {
  const inv = (x && x.inv) || [];
  if (!inv.length) return '';
  return `<div class="solo-items">${inv.map((it) => {
    const activeSame = (it.t === 'cloak' && Number(x.gh || x.ghostIn || 0) > 0)
      || (it.t === 'hunt' && Number(x.hn || x.huntIn || 0) > 0);
    const label = `${(ITEM_META[it.t] || {}).icon || '🎁'} ${(ITEM_META[it.t] || {}).label || it.t}`;
    return `<button class="item-chip ${activeSame ? 'item-wait' : ''}" data-test-item="${esc(it.id)}" data-test-type="${esc(it.t)}" data-test-who="${esc(x.id)}" ${activeSame ? 'disabled title="同类道具效果中，结束后才能再用"' : ''}>${label}${activeSame ? ' ⏳' : ''}</button>`;
  }).join('')}</div>`;
}
function bindTestItems(whoId) {
  $$('[data-test-item]').forEach((b) => b.addEventListener('click', async () => {
    try {
      await api('/api/useitem', { code: S.code, id: whoId || b.dataset.testWho, itemId: b.dataset.testItem });
      toast(`已使用 ${(ITEM_META[b.dataset.testType] || {}).label || '道具'}`, 'good');
      vibrate(50);
      S.actionSig = '';
    } catch (e) { toast(e.message, 'bad'); }
  }));
}

/* 总测试 · 单角色视角：按真实玩家的界面显示该角色的操作 */
function soloPanelHTML(which) {
  const x = testViewPlayer(which);
  if (!x) return '<span class="mini">测试角色正在生成…</span>';
  const canTestCharge = !!(isHost() && !S.memberView);
  if (which === 'cat') {
    const v = catSkillView(x, !!(S.room && S.room.rage));
    const cCatch = Number(x.catchReadyIn || 0);
    const denied = Number(x.deny || 0) > 0;
    return `<div class="solo-wrap cat"><div class="solo-btns"><button class="btn primary ${cCatch > 0 || denied ? 'cooling' : ''}" id="solo-catch" ${cCatch > 0 || denied ? 'disabled' : ''}>${denied ? `不能攻击 ${x.deny || 0}s` : (cCatch > 0 ? `抓捕 ${cCatch}s` : '抓捕')}</button><button class="btn ghost ${v.ready ? 'ready' : 'cooling'}" id="solo-skill" ${!v.ready ? 'disabled' : ''}>${skillButtonInner(v, x)}</button>${x.rc === 'laser' && canTestCharge ? `<button class="btn ghost test-charge" id="solo-charge" ${Number(x.laserM || 0) >= Number(x.laserNeed || 1500) ? 'disabled' : ''}>⚡ 补充蓄力</button>` : ''}</div>${testItemsHTML(x, 'cat')}</div>`;
  }
  const v = mouseSkillView(x);
  const passive = !!(v.passive || v.unknown || x.rc === 'shy' || x.rc === 'king');
  const skillHTML = passive ? '' : `<button class="btn ghost ${v.ready ? 'ready' : 'cooling'}" id="solo-skill" ${!v.ready ? 'disabled' : ''}>${skillButtonInner(v, x)}</button>`;
  const itemHTML = testItemsHTML(x, 'mouse');
  if (!skillHTML && !itemHTML) return '';
  return `<div class="solo-wrap mouse"><div class="solo-btns">${skillHTML}</div>${itemHTML}</div>`;
}

function bindSoloPanel(which) {
  const x = testViewPlayer(which);
  if (!x) return;
  const btnCatch = $('#solo-catch');
  if (btnCatch) btnCatch.addEventListener('click', async () => {
    btnCatch.disabled = true;
    try {
      const d = await api('/api/catch-nearest', { code: S.code, id: x.id });
      if (d.fake) toast(`🧸 这是一只假老鼠（${d.owner || '对手'}放的），已经消失`, 'bad');
      else if (d.captured) toast(`猫抓到 ${d.name || '一只鼠'}！`, 'good');
    } catch (e) { toast(e.message, 'bad'); }
    btnCatch.disabled = false;
  });
  const btnSoloCharge = $('#solo-charge');
  if (btnSoloCharge) btnSoloCharge.addEventListener('click', () => testCharge('cat'));
  const btnSkill = $('#solo-skill');
  const btnSoloOilOpen = $('#solo-oil-open');
  if (btnSoloOilOpen) btnSoloOilOpen.addEventListener('click', () => openOilSheet(x));
  if (btnSkill) btnSkill.addEventListener('click', async () => {
    try {
      let d;
      if (which === 'cat' && x.rc === 'laser') {
        // 测试台与真实局同一条流程：第一次按技能只启动 30 秒瞄准，再在拉远视野里选方向。
        if (x.laserAiming) { toast(`正在瞄准，还剩 ${x.laserAimLeft || 0} 秒，请先选择方向`, 'bad'); return; }
        if (S.laserAimDeadline && Date.now() < S.laserAimDeadline) { toast('方向选择面板已经打开，请不要重复按技能', 'bad'); return; }
        const start = await api('/api/skill', { code: S.code, id: x.id });
        const aimSec = Number(start.aimSec) || 30;
        S.laserAimDeadline = Date.now() + aimSec * 1000;
        toast(`🔺 已全图播报：激光猫要发射激光了 · ${aimSec} 秒内选择方向`, 'good');
        const angle = await pickLaserAngle(x, () => testViewPlayer('cat'));
        if (angle == null) return;
        d = await api('/api/skill', { code: S.code, id: x.id, angle });
        toast(`激光已锁定，${d.warnSec} 秒后发射`, 'good');
      } else if (which === 'mouse' && x.rc === 'toy') {
        const pt = await pickToyPoint(x);
        if (!pt) return;
        d = await api('/api/skill', { code: S.code, id: x.id, lat: pt.lat, lng: pt.lng });
        toast('🧸 假老鼠已放在你选的位置', 'good');
      } else {
        d = await api('/api/skill', { code: S.code, id: x.id });
        toast(`${which === 'cat' ? '猫' : '鼠'}释放技能${d.name ? '：' + d.name : ''}`, 'good');
      }
      vibrate(50);
    } catch (e) { toast(e.message, 'bad'); }
  });
  bindTestItems(x.id);
  const btnOil = $('#solo-oil');
  if (btnOil) btnOil.addEventListener('click', async () => {
    try {
      S.dualOil = !S.dualOil;
      await api('/api/oilhold', { code: S.code, id: x.id, on: S.dualOil });
      toast(S.dualOil ? '测试鼠开始自动偷油' : '测试鼠停止偷油', 'good');
      S.actionSig = '';
    } catch (e) { toast(e.message, 'bad'); }
  });
  const btnRepair = $('#solo-repair');
  if (btnRepair) btnRepair.addEventListener('click', async () => {
    const pts = (S.room && S.room.oil && S.room.oil.points) || [];
    if (!pts.length) return toast('当前没有黄油', 'bad');
    if (x.lat == null) return toast('测试鼠还没有定位', 'bad');
    const broken = pts.filter((y) => y.broken);
    const pool = broken.length ? broken : pts;
    let target = null, bd = Infinity;
    pool.forEach((y) => { const dd = haversine(x.lat, x.lng, y.lat, y.lng); if (dd < bd) { bd = dd; target = y; } });
    if (!target) return toast('当前没有黄油', 'bad');
    try {
      const d = await api('/api/repair', { code: S.code, id: x.id, pointId: target.id });
      toast(d.msg || '开始修复黄油', 'good');
    } catch (e) { toast(e.message, 'bad'); }
  });
}

/* 总测试：猫/鼠两行操作台 */
function dualPanelHTML(r) {
  const t = S.testInfo || {};
  const c = t.cat, m = t.mouse;
  if (!c || !m) return '<span class="mini">总测试角色正在生成…</span>';
  const cv = catSkillView(c, !!(r.rage));
  const mv = mouseSkillView(m);
  const oilOn = !!(S.dualOil);
  const nearOil = testOilNear(m, false);
  const nearBroken = testOilNear(m, true);
  const mousePassive = (m.rc === 'shy' || m.rc === 'king');
  const rate = (x) => (x ? `<span class="dual-rate">${x.deny > 0 ? `禁攻 ${x.deny}s` : ''}${x.marked > 0 ? ` 标记 ${x.marked}s` : ''}${x.shield > 0 ? ` 盾 ${x.shield}s` : ''}</span>` : '');
  const cCatch = Number(c.catchReadyIn || 0);
  const nearTrap = c.lat != null && (S.traps || []).some((tp) => tp.mine && haversine(c.lat, c.lng, tp.lat, tp.lng) <= 25);
  const mSkillCd = Number(m.cd || 0);
  const mSkillDisabled = (!mv.ready && m.rc !== 'engineer') || mSkillCd > 0;
  const cSkillDisabled = !cv.ready || Number(c.cd || 0) > 0;
  const canTestCharge = !!(isHost() && !S.memberView);
  return `<div class="dual-wrap">
    <div class="dual-row cat"><div class="dual-name">🐱 ${esc(c.n || '猫')} · ${ROLE_NAMES[c.rc] || ''}</div>
      <div class="dual-btns"><button class="btn primary dual-btn ${cCatch > 0 ? 'cooling' : ''}" id="dual-catch" ${cCatch > 0 ? 'disabled' : ''}>${cCatch > 0 ? `抓捕 ${cCatch}s` : '抓捕'}</button><button class="btn ghost dual-btn ${cv.ready ? 'ready' : 'cooling'}" id="dual-cat-skill" ${cSkillDisabled ? 'disabled' : ''}>${skillButtonInner(cv, c)}</button>${c.rc === 'laser' && canTestCharge ? `<button class="btn ghost dual-btn test-charge" id="dual-charge" ${Number(c.laserM || 0) >= Number(c.laserNeed || 1500) ? 'disabled' : ''}>⚡ 补充蓄力</button>` : ''}</div>${testItemsHTML(c, 'cat')}</div>
    <div class="dual-row mouse"><div class="dual-name">🐭 ${esc(m.n || '鼠')} · ${ROLE_NAMES[m.rc] || ''}</div>
      <div class="dual-btns">${mousePassive ? '' : `<button class="btn ghost dual-btn ${mv.ready ? 'ready' : 'cooling'}" id="dual-mouse-skill" ${mSkillDisabled ? 'disabled' : ''}>${skillButtonInner(mv, m)}</button>`}</div>${testItemsHTML(m, 'mouse')}</div>
    <div class="dual-tip">左摇杆控猫 · 右摇杆控鼠 · 顶部可切换角色</div>
  </div>`;
}

function bindDualPanel() {
  const r = S.room;
  if (!r || !r.testDual) return;
  const t = S.testInfo || {};
  const c = t.cat, m = t.mouse;
  if (!c || !m) return;
  const btnCatch = $('#dual-catch');
  if (btnCatch) btnCatch.addEventListener('click', async () => {
    btnCatch.disabled = true;
    try {
      const d = await api('/api/catch-nearest', { code: S.code, id: c.id });
      if (d.captured) toast(`猫抓到 ${d.name || '一只鼠'}！`, 'good');
    } catch (e) { toast(e.message, 'bad'); }
    btnCatch.disabled = false;
  });
  const btnDualCharge = $('#dual-charge');
  if (btnDualCharge) btnDualCharge.addEventListener('click', () => testCharge('cat'));
  const btnCat = $('#dual-cat-skill');
  if (btnCat) btnCat.addEventListener('click', async () => {
    try {
      if (c.rc === 'laser') {
        if (c.laserAiming) { toast(`正在瞄准，还剩 ${c.laserAimLeft || 0} 秒，请先选择方向`, 'bad'); return; }
        if (S.laserAimDeadline && Date.now() < S.laserAimDeadline) { toast('方向选择面板已经打开，请不要重复按技能', 'bad'); return; }
        const start = await api('/api/skill', { code: S.code, id: c.id });
        const aimSec = Number(start.aimSec) || 30;
        S.laserAimDeadline = Date.now() + aimSec * 1000;
        toast(`🔺 已全图播报：激光猫要发射激光了 · ${aimSec} 秒内选择方向`, 'good');
        const angle = await pickLaserAngle(c, () => (S.testInfo && S.testInfo.cat));
        if (angle == null) return;
        const d = await api('/api/skill', { code: S.code, id: c.id, angle });
        toast(`激光已锁定，${d.warnSec} 秒后发射`, 'good');
      } else {
        const d = await api('/api/skill', { code: S.code, id: c.id });
        toast(`猫释放技能${d.name ? '：' + d.name : ''}`, 'good');
      }
      vibrate(50);
    } catch (e) { toast(e.message, 'bad'); }
  });
  const btnMouse = $('#dual-mouse-skill');
  if (btnMouse) btnMouse.addEventListener('click', async () => {
    try {
      const body = { code: S.code, id: m.id };
      if (m.rc === 'toy') {
        const pt = await pickToyPoint(m);
        if (!pt) return;
        body.lat = pt.lat; body.lng = pt.lng;
      }
      const d = await api('/api/skill', body);
      toast(`鼠释放技能${d.name ? '：' + d.name : ''}`, 'good');
      vibrate(50);
    } catch (e) { toast(e.message, 'bad'); }
  });
  bindTestItems();
  const btnOil = $('#dual-oil');
  if (btnOil) btnOil.addEventListener('click', async () => {
    try {
      S.dualOil = !S.dualOil;
      await api('/api/oilhold', { code: S.code, id: m.id, on: S.dualOil });
      toast(S.dualOil ? '测试鼠开始自动偷油' : '测试鼠停止偷油', 'good');
      S.actionSig = '';
    } catch (e) { toast(e.message, 'bad'); }
  });
  const btnRepair = $('#dual-repair');
  if (btnRepair) btnRepair.addEventListener('click', async () => {
    const pts = (S.room && S.room.oil && S.room.oil.points) || [];
    if (!pts.length) return toast('当前没有黄油', 'bad');
    if (m.lat == null) return toast('测试鼠还没有定位', 'bad');
    const broken = pts.filter((x) => x.broken);
    const pool = broken.length ? broken : pts;
    let target = null, bd = Infinity;
    pool.forEach((x) => { const dd = haversine(m.lat, m.lng, x.lat, x.lng); if (dd < bd) { bd = dd; target = x; } });
    if (!target) return toast('当前没有黄油', 'bad');
    try {
      const d = await api('/api/repair', { code: S.code, id: m.id, pointId: target.id });
      toast(d.msg || '开始修复黄油', 'good');
    } catch (e) { toast(e.message, 'bad'); }
  });
}

/* 激光瞄准：点技能后出现控制摇杆 + 地图上一条可旋转的激光线，线指哪打哪 */
function pickLaserAngle(origin, getOrigin) {
  return new Promise((resolve) => {
    let lat = origin && Number(origin.lat), lng = origin && Number(origin.lng);
    if (!isFinite(lat) || !isFinite(lng)) return resolve(null);
    const LEN = Number(origin.laserLen) || 600;
    const WIDTH = Number(origin.laserWidth) || 20;
    const WIDTH_LATE = Number(origin.laserWidthLate) || 40;
    const KILL = Number(origin.laserKill) || LEN / 3;
    let angle = Number(S.laserAngle) || 0;
    let lines = [];
    let atDist = null;
    const rebuildGeom = () => {
      const mPerLat = 111320;
      const mPerLng = 111320 * Math.cos(lat * Math.PI / 180) || 1;
      atDist = (a, side, dist) => {
        const rad = a * Math.PI / 180;
        const half = (dist >= KILL ? WIDTH_LATE : WIDTH) / 2;
        const lateral = side * half;
        const north = Math.cos(rad) * dist - Math.sin(rad) * lateral;
        const east = Math.sin(rad) * dist + Math.cos(rad) * lateral;
        return [lat + north / mPerLat, lng + east / mPerLng];
      };
    };
    rebuildGeom();
    // 方向选择一打开就切到管理员配置的“激光瞄准视野”（默认 16，比默认全图 17.5 更远），
    // 并在瞄准期间锁定缩放，避免每秒一次的全局 setZoom 把视野又拉回默认。
    const aimZoom = Math.max(14, Math.min(19, Number(origin.laserAimZoom || (S.room && S.room.laserAimZoom) || 16)));
    if (S.map) {
      S.laserAimZoomLock = true;
      try { S.map.setZoom(aimZoom); } catch (err) {}
    }
    // 三条线：前 1/3 红（可扣命），后 2/3 黑（只标记）；边界线也按宽度从 20m 过渡到 40m
    const specs = [];
    [-1, 0, 1].forEach((side) => {
      specs.push({ side, d0: 0, d1: KILL, color: '#ff2d2d', weight: side === 0 ? 4 : 2.5 });
      specs.push({ side, d0: KILL, d1: LEN, color: '#111', weight: side === 0 ? 4 : 2.5 });
    });
    if (window.L && S.map) {
      lines = specs.map((sp) => L.polyline(
        [mapLL(...atDist(angle, sp.side, sp.d0)), mapLL(...atDist(angle, sp.side, sp.d1))],
        { color: sp.color, weight: sp.weight, opacity: 0.9, dashArray: sp.color === '#111' ? null : '10 8', pane: 'fxPane', interactive: false }
      ).addTo(S.map));
      specs.forEach((sp, i) => { lines[i]._sp = sp; });
    }
    const el = document.createElement('div');
    el.id = 'laser-aim';
    el.innerHTML = `<div class="la-head">🔺 激光瞄准 · <span id="la-left">30s</span> 内选择方向</div>
      <div class="la-main">
        <div class="la-base" id="la-base"><div class="la-knob" id="la-knob"></div></div>
        <div class="la-side"><div class="la-hint"><b class="la-red">红线</b> 前 ${Math.round(KILL)}m 直接扣 1 条命（不标记）<br><b class="la-black">黑线</b> 后 ${Math.round(LEN - KILL)}m 命中标记 1/2，累计 2 次扣命<br>长 ${Math.round(LEN)}m · 两侧线就是命中宽度</div></div>
      </div>
      <div class="la-acts"><button class="btn primary" id="la-fire">发射激光</button></div>
      <div class="la-lock">瞄准开始后不可取消；30 秒内未发射会自动结束</div>`;
    document.body.appendChild(el);
    document.body.classList.add('laser-aiming');
    const deadline = Number(S.laserAimDeadline) || (Number(origin && origin.laserAimLeft) > 0
      ? Date.now() + Number(origin.laserAimLeft) * 1000 : Date.now() + 30000);
    const leftEl = el.querySelector('#la-left');
    const base = el.querySelector('#la-base'), knob = el.querySelector('#la-knob');
    let pid = null;
    function redraw() {
      if (!lines.length) return;
      lines.forEach((ln) => {
        const sp = ln._sp;
        ln.setLatLngs([mapLL(...atDist(angle, sp.side, sp.d0)), mapLL(...atDist(angle, sp.side, sp.d1))]);
      });
    }
    function apply(a) {
      angle = ((Math.round(a) % 360) + 360) % 360;
      S.laserAngle = angle;
      redraw();
    }
    function read(e) {
      const rect = base.getBoundingClientRect();
      let dx = e.clientX - (rect.left + rect.width / 2);
      let dy = e.clientY - (rect.top + rect.height / 2);
      const len = Math.hypot(dx, dy) || 1;
      const maxR = 30;
      if (len > maxR) { dx = dx / len * maxR; dy = dy / len * maxR; }
      knob.style.transform = `translate(${dx}px,${dy}px)`;
      // 屏幕向上是北：angle 0=北，90=东
      const a = Math.atan2(dx, -dy) * 180 / Math.PI;
      apply(a);
    }
    function up() { pid = null; }
    base.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      pid = e.pointerId;
      try { base.setPointerCapture(pid); } catch (err) {}
      read(e);
    });
    base.addEventListener('pointermove', (e) => { if (pid != null) read(e); });
    base.addEventListener('pointerup', up);
    base.addEventListener('pointercancel', up);
    function close(v) {
      clearInterval(posTimer);
      clearInterval(aimTimer);
      clearInterval(aimTick);
      // 瞄准不可手动取消；只有 30 秒超时才会以 v=null 收起，此时同步清掉服务端瞄准状态。
      if (v == null && origin && origin.id) {
        api('/api/lasercancel', { code: S.code, id: origin.id }).catch(() => {});
      }
      S.laserAimDeadline = 0;
      S.laserAimZoomLock = false;
      document.body.classList.remove('laser-aiming');
      try { el.remove(); } catch (err) {}
      lines.forEach((ln) => { try { S.map.removeLayer(ln); } catch (err) {} });
      lines = [];
      // 本地先恢复到管理员默认全图视野，再等服务端状态同步，避免取消瞬间停在激光远视野。
      if (S.map) { try { S.map.setZoom(mapDefaultZoom()); } catch (err) {} }
      resolve(v);
    }
    // 瞄准阶段持续读取激光猫当前位置：猫边走边瞄，红/黑光束始终贴着猫
    const posTimer = setInterval(() => {
      if (!getOrigin) return;
      const o = getOrigin();
      if (!o || !isFinite(Number(o.lat)) || !isFinite(Number(o.lng))) return;
      lat = Number(o.lat); lng = Number(o.lng);
      rebuildGeom(); redraw();
    }, 200);
    const aimTimer = setInterval(redraw, 600);
    // 30 秒硬倒计时：到点自动收起方向选择；服务端同时会超时，不会留下一发无方向激光。
    const aimTick = setInterval(() => {
      const left = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
      if (leftEl) leftEl.textContent = `${left}s`;
      if (left <= 0) close(null);
    }, 250);
    el.querySelector('#la-fire').addEventListener('click', () => close(angle));
    apply(angle);
    knob.style.transform = 'translate(0px,-24px)';
  });
}

/* 玩具鼠：在地图上点一个具体位置，确认后释放（离自己最多 400 米） */
function pickToyPoint(origin) {
  return new Promise((resolve) => {
    const lat = origin && Number(origin.lat), lng = origin && Number(origin.lng);
    if (!isFinite(lat) || !isFinite(lng) || !window.L || !S.map) return resolve(null);
    const el = document.createElement('div');
    el.id = 'toy-pick';
    el.innerHTML = `<div class="la-head">🧸 选择假老鼠位置</div>
      <div class="tp-hint" id="tp-hint">点地图选点 · 离你最多 400 米</div>
      <div class="la-acts"><button class="btn ghost" id="tp-cancel">取消</button><button class="btn primary" id="tp-ok" disabled>放这里</button></div>`;
    noticeStack().appendChild(el);
    layoutNoticeStack();
    let picked = null, marker = null;
    const mPerLat = 111320, mLngWgs = 111320 * Math.cos(lat * Math.PI / 180);
    const hint = el.querySelector('#tp-hint'), ok = el.querySelector('#tp-ok');
    const onMap = (e) => {
      // 地图用 GCJ02，业务/服务端用 WGS84，必须转回来再算距离和上报
      const w = gcj2wgs(e.latlng.lat, e.latlng.lng);
      const wx = w[0], wy = w[1];
      const dx = (wy - lng) * mLngWgs, dy = (wx - lat) * mPerLat;
      const dist = Math.hypot(dx, dy);
      if (dist > 400) { hint.textContent = `太远了 ${Math.round(dist)} 米，400 米内才能放`; return; }
      picked = { lat: wx, lng: wy };
      if (marker) S.map.removeLayer(marker);
      marker = L.marker([e.latlng.lat, e.latlng.lng], { icon: L.divIcon({ className: 'toy-pin', html: '🧸', iconSize: [28, 28] }), interactive: false }).addTo(S.map);
      hint.textContent = `已选点 · 离你 ${Math.round(dist)} 米 · 点“放这里”确认`;
      ok.disabled = false;
    };
    S.map.on('click', onMap);
    function close(v) {
      S.map.off('click', onMap);
      if (marker) { try { S.map.removeLayer(marker); } catch (err) {} }
      marker = null;
      try { el.remove(); } catch (err) {}
      resolve(v);
    }
    ok.addEventListener('click', () => close(picked));
    el.querySelector('#tp-cancel').addEventListener('click', () => close(null));
  });
}

/* ================= 游戏界面 ================= */
function updateTestToolbar() {
  const r = S.room;
  // 正式房即使房主登录了管理员，也不能出现“测试房/加机器人/切成员视角”工具条；
  // 否则管理员看到的正式游戏和测试房混在一起，按钮版式永远对不上。
  const show = !!(r && isHost() && r.testMode && r.phase === 'run' && !S.adminObserver && !S.memberView);
  let bar = document.getElementById('test-toolbar');
  if (!show) { if (bar) bar.remove(); return; }
  if (!bar) {
    bar = document.createElement('div');
    bar.id = 'test-toolbar';
    (document.getElementById('scr-game') || document.body).appendChild(bar);
  }
  const sig = `${r.testDual ? 1 : 0}`;
  if (bar.dataset.sig === sig) return;
  bar.dataset.sig = sig;
  bar.innerHTML = `<div class="tt-title">🧪 测试房</div>
    <button class="tt-btn" data-tb="cat">＋ 猫机器人</button><button class="tt-btn" data-tb="mouse">＋ 鼠机器人</button>
    <button class="tt-btn tt-view" id="tt-view">切到成员视角</button>`;
  bar.querySelectorAll('[data-tb]').forEach((b) => b.addEventListener('click', async () => {
    b.disabled = true;
    try {
      await api('/api/testbot', { code: S.code, id: S.me.id, role: b.dataset.tb, adminToken: adminToken() });
      toast(`已加入 1 只测试${b.dataset.tb === 'cat' ? '猫' : '鼠'}`, 'good');
      S.actionSig = '';
    } catch (e) { toast(e.message, 'bad'); b.disabled = false; }
  }));
  const v = bar.querySelector('#tt-view');
  if (v) v.addEventListener('click', () => {
    S.memberView = true;
    document.body.classList.add('member-view');
    bar.dataset.sig = '';
    S.actionSig = '';
    toast('已切到成员视角：界面与正式玩家一致；长按右上角 📜 可返回测试台', 'good');
  });
  document.body.classList.remove('member-view');
}
/* 当前顶部视角选中的测试角色：切换鼠2/猫2后，操作台与摇杆都跟着这个角色 */
function testViewPlayer(which) {
  const list = (S.persp && S.persp.length ? S.persp : (S.players || []))
    .filter((p) => p && !p.spect && !p.clone && !p.decoy && p.r);
  const vp = S.viewPlayerId ? list.find((p) => p.id === S.viewPlayerId) : null;
  const t = S.testInfo || {};
  const ti = which === 'cat' ? t.cat : t.mouse;
  // 视角条里的玩家只是精简状态（没有蓄力/口袋等字段）；同 id 时用测试台的完整角色数据覆盖，
  // 否则切到激光猫后会显示“蓄力 0/1500”并禁用技能按钮。
  if (vp && vp.r === which) {
    if (ti && ti.id === vp.id) return { ...vp, ...ti };
    const vw = viewInfoNow();
    if (vw && vw.id === vp.id) return { ...vp, ...vw };
    return vp;
  }
  return ti;
}
/* 当前被观察角色（视角条选中的那个）的完整控制信息：优先用服务端下发的 test.view，
   它带 rc / 技能冷却 / 蓄力等整套字段，避免“鼠王被当成小白鼠显示逃生本能”这类错位。 */
function viewInfoNow() {
  const t = S.testInfo || null;
  if (!t || !t.view || !t.view.id) return null;
  if (S.viewPlayerId && t.view.id !== S.viewPlayerId) return null;
  return t.view;
}
function renderPerspectiveBar() {
  let bar = document.getElementById('persp-bar');
  const show = !!(S.screen === 'game' && S.room && S.room.testMode && isHost() && !S.memberView);
  document.body.classList.toggle('persp-live', show);
  if (!show) { if (bar) bar.remove(); return; }
  const rows = (S.persp && S.persp.length ? S.persp : (S.players || [])).filter((p) => !p.spect && !p.clone && !p.decoy && p.lat != null && p.r);
  const cats = rows.filter((p) => p.r === 'cat').slice(0, 2);
  const mice = rows.filter((p) => p.r === 'mouse').slice(0, 2);
  const picks = [
    ...cats.map((p, i) => ({ ...p, label: `猫${i + 1}`, ico: '🐱' })),
    ...mice.map((p, i) => ({ ...p, label: `鼠${i + 1}`, ico: '🐭' })),
    { id: '', label: '观战', ico: '👁', r: 'spectator', rc: '' }
  ];
  if (!bar) {
    bar = document.createElement('div');
    bar.id = 'persp-bar';
    document.body.appendChild(bar);
  }
  const sig = picks.map((p) => `${p.id}:${p.label}:${p.rc}`).join('|') + `#${S.viewPlayerId || ''}#${S.viewAs || ''}`;
  if (bar._sig === sig) return;
  bar._sig = sig;
  bar.innerHTML = `<span class="pb-cap">视角</span>${picks.map((p) => `<button class="pb-btn ${(p.r === 'spectator' ? S.viewAs === 'spectator' : S.viewPlayerId === p.id) ? 'on' : ''}" data-pid="${p.id}" data-role="${p.r}" title="${p.r === 'spectator' ? '真实观战视角' : (ROLE_NAMES[p.rc] || roleName(p.r))}">${p.ico} ${p.label}</button>`).join('')}`;
  $$('#persp-bar .pb-btn').forEach((b) => b.addEventListener('click', () => {
    S.viewPlayerId = b.dataset.pid;
    S.viewAs = b.dataset.role;
    // 换了被观察的猫/鼠后，旧摇杆坐标不能沿用到新角色，下一次推杆从新角色当前位置起算。
    S.testPos = null;
    S.testCatPos = null;
    S.testMousePos = null;
    S.actionSig = ''; S.markerSig = ''; S.mapFollow = true; S.mapSelfCentered = false; S.lastFollowPos = null;
    try { S.es && S.es.close(); } catch (e) {}
    S.es = null; openStream();
    toast(b.dataset.role === 'spectator' ? '已切到真实观战视角（全场，只读）' : `已切到${b.textContent.trim()}，摇杆将操控该角色`, 'good');
  }));
}
function updateGame() {
  const r = S.room;
  if (!r) return;
  if (!S.map) initMap();
  drawBoundary();
  // 管理员可调视野缩放；玩家只能拖动，不能自己缩放
  if (S.map && !S.laserAimZoomLock && Math.abs(Number(S.map.getZoom()) - mapZoom()) > 0.01) { try { S.map.setZoom(mapZoom()); } catch (e) {} }
  layoutNoticeStack();
  updateTestToolbar();
  renderPerspectiveBar();

  $('#btn-host').style.display = (isHost() && !S.memberView) ? 'flex' : 'none';
  const testHost = !!(r.testMode && isHost() && !S.memberView);
  const viewBtn = $('#btn-view');
  if (viewBtn) {
    viewBtn.style.display = (testHost && !!adminToken()) ? 'flex' : 'none';
    viewBtn.classList.toggle('on', !!S.enemyView || (S.viewAs !== 'both' && S.viewAs !== myTestRole()));
    viewBtn.title = '切换视角：猫视角 / 鼠视角 / 双人台';
  }
  initTestJoystick();
  initDualJoysticks();
  const joy = $('#test-joystick');
  if (joy) joy.classList.toggle('hidden', !testHost);
  const dual = !!(testHost && r.testDual);
  const joy2 = $('#test-joystick2');
  if (joy2) joy2.classList.toggle('hidden', !dual);
  const roleBar = $('#test-role-bar');
  const singleTestView = !!(testHost && r.testDual && (S.viewAs === 'cat' || S.viewAs === 'mouse'));
  if (roleBar) roleBar.classList.toggle('hidden', !testHost || singleTestView);
  if (testHost && !singleTestView) syncDualRoleBar();
  const locateBtn = $('#btn-locate');
  if (locateBtn) locateBtn.style.display = '';
  // 测试双人台也允许拖图，定位按钮始终保留，用来回到当前测试角色中心
  if (S.map && S.map.dragging) { try { S.map.dragging.enable(); } catch (e) {} }
  // 总测试不加载导航：隐藏 Leaflet 缩放/图层控件
  $$('.leaflet-control-zoom, .leaflet-control-layers').forEach((el) => { el.style.display = dual ? 'none' : ''; });
  const adminGameBtn = $('#btn-admin-game');
  if (adminGameBtn) adminGameBtn.style.display = (adminToken() && (r.phase === 'run' || r.phase === 'hide')) ? 'flex' : 'none';
  const catEl = $('#hud-cat'), mouseEl = $('#hud-mouse');
  if (catEl && catEl.textContent !== String(r.cats)) catEl.textContent = r.cats;
  if (mouseEl && mouseEl.textContent !== String(r.mice)) mouseEl.textContent = r.mice;
  document.body.classList.toggle('rage-on', !!(r.rage && r.phase === 'run'));
  updateHudRhythm();

  const meNow = myPlayer();
  const banner = $('#banner');
  const risk = meNow ? (meNow.dz || 0) : 0;
  if (risk > 0 && r.phase !== 'ended') {
    banner.classList.remove('hidden');
    banner.classList.add('danger');
    banner.textContent = {
      1: '⚠️ 你已离开活动范围，请立即回到圈内',
      2: '⚠️ 你正靠近水域，注意脚下安全；可以继续移动',
      3: '⚠️ 你已靠近活动范围边界，再往外就出圈了'
    }[risk];
  } else if (r.phase === 'hide' && myRole() === 'cat') {
    banner.classList.remove('danger');
    banner.classList.remove('hidden');
    banner.textContent = '准备阶段 · 猫不能离开这个区域（圈外全黑），老鼠躲好才能出发';
    ensureHideTicker();
  } else if (r.phase === 'run') {
    banner.classList.remove('danger');
    banner.classList.add('hidden');
  } else if (r.phase === 'hide' && myRole() === 'mouse') {
    banner.classList.remove('danger');
    banner.classList.remove('hidden');
    tickHideBanner();
    ensureHideTicker();
  } else {
    banner.classList.remove('danger');
    banner.classList.add('hidden');
  }


  const me = meNow;
  // 测试房切到“鼠2/猫2”时，底部操作台必须跟着被观察角色走：
  // 否则会拿房主自己的角色去渲染，出现“鼠王显示逃生本能”“换掉陷阱猫还留着回收鼠夹”。
  const viewedInfo = (r.testMode && isHost()) ? viewInfoNow() : null;
  const info = viewedInfo ? { ...(S.meInfo || {}), ...viewedInfo } : (S.meInfo || {});
  const role = viewedInfo && viewedInfo.role ? viewedInfo.role : (me ? me.r : 'mouse');
  const row = $('#action-row');
  const rage = !!(r.rage && r.phase === 'run');
  // 陷阱猫的“回收鼠夹”只在悬浮按钮上出现：总测试双角色台也要能判断到被操控的猫
  const dualCatInfo = (r.testDual && isHost() && !S.memberView) ? ((S.testInfo && S.testInfo.cat) || null) : null;
  const trapInfo = (role === 'cat' && !info.spectator) ? info : (dualCatInfo && dualCatInfo.rc === 'trap' ? dualCatInfo : null);
  const nearTrap = !!trapInfo && trapInfo.rc === 'trap' && trapInfo.lat != null
    && (S.traps || []).some((tp) => tp.mine && haversine(trapInfo.lat, trapInfo.lng, tp.lat, tp.lng) <= 25);
  const trapFab = $('#trap-pick-fab');
  if (trapFab) {
    // nearTrap 已经代表“手上真的有一只可操作的陷阱猫”，这里不再拿 info.spectator 二次否决
    const showFab = !!(nearTrap && S.screen === 'game' && r.phase !== 'ended');
    trapFab.classList.toggle('hidden', !showFab);
  }
  function skillButtonHTML() {
    if (role === 'cat') return skillButtonInner(catSkillView(info, rage), info);
    if (role === 'mouse') return skillButtonInner(mouseSkillView(info), info);
    return '';
  }
  const catView = catSkillView(info, rage), mouseView = mouseSkillView(info);
  const skillReady = role === 'cat' ? catView.ready : mouseView.ready;
  const skillMode = role === 'cat'
    ? ((info.cloneActiveIn || 0) > 0 ? 'effect' : (skillReady ? 'ready' : 'unavailable'))
    : ((info.escapeIn || 0) > 0 ? 'effect' : (skillReady ? 'ready' : 'unavailable'));
  const skillClass = `btn ghost skill-btn ${skillMode}`;
  let actionHtml = '';
  if (info.spectator || S.adminObserver || S.viewAs === 'spectator') {
    actionHtml = '';
  } else if (role === 'cat') {
    const catchCd = info.catchReadyIn || 0;
    const denyIn = info.denyIn || info.deny || 0;
    const denied = denyIn > 0;
    const catchReady = catchCd <= 0 && !denied;
    const catchLabel = denied ? `不能攻击 ${denyIn}s` : (catchCd > 0 ? `抓捕 ${catchCd}s` : '抓捕');
    const inv = Array.isArray(info.inv) ? info.inv : [];
    // 与测试房“成员视角”统一：抓捕/技能同一行等分；“回收鼠夹”是独立悬浮按钮，不占这一行。
    actionHtml = `<div class="solo-wrap cat"><div class="solo-btns">
      <button class="btn primary catch-btn" id="btn-catch" ${catchReady ? '' : 'disabled'}>${catchLabel}</button>
      <button class="${skillClass}" id="btn-skill" ${skillReady ? '' : 'disabled'}>${skillButtonHTML()}</button>
      ${r.testMode && isHost() && !S.memberView && info.rc === 'laser' ? '<button class="btn ghost" id="btn-test-charge">⚡ 补满蓄力</button>' : ''}
    </div>${testItemsHTML(info, 'cat')}</div>`;
  } else if (role === 'mouse') {
    const passiveOnly = !!(mouseView.passive || mouseView.unknown || info.rc === 'shy' || info.rc === 'king');
    const skillHTML = passiveOnly ? '' : `<button class="${skillClass}" id="btn-skill" ${skillReady ? '' : 'disabled'}>${skillButtonHTML()}</button>`;
    const itemHTML = testItemsHTML(info, 'mouse');
    actionHtml = (!skillHTML && !itemHTML) ? '' : `<div class="solo-wrap mouse"><div class="solo-btns">${skillHTML}</div>${itemHTML}</div>`;
  }
  /* 总测试：默认双角色操控台；切到单侧视角或成员视角时显示该角色真实界面 */
  const dualSoloRole = (S.viewAs === 'cat' || S.viewAs === 'mouse') ? S.viewAs : 'cat';
  if (r.testDual && isHost() && !S.memberView) actionHtml = (S.viewAs === 'cat' || S.viewAs === 'mouse') ? soloPanelHTML(S.viewAs) : dualPanelHTML(r);
  if (r.testDual && isHost() && S.memberView) actionHtml = soloPanelHTML(dualSoloRole);
  // 空面板也要有一个明确的签名，否则 '' === '' 会让旧的猫操作台（抓捕 / 假分身）一直留在屏幕上。
  const actionKey = actionHtml || '__empty__';
  if (S.actionSig !== actionKey) {
    S.actionSig = actionKey;
    row.innerHTML = actionHtml;
    $('#btn-catch') && $('#btn-catch').addEventListener('click', catchNearest);
    $('#btn-skill') && $('#btn-skill').addEventListener('click', useSkill);
    $('#btn-trap-pick') && $('#btn-trap-pick').addEventListener('click', pickTrap);
    $('#btn-test-charge') && $('#btn-test-charge').addEventListener('click', () => testCharge('cat'));
    if (r.testDual && isHost() && (S.memberView || S.viewAs === 'cat' || S.viewAs === 'mouse')) bindSoloPanel(dualSoloRole);
    else { bindDualPanel(); if (!(r.testDual && isHost())) bindTestItems(); }
  }
  // 兜底自愈：当前角色本来就不该有操作台（鼠王等被动角色），屏幕上却还留着猫的操作按钮，直接清掉。
  if (!actionHtml && row.querySelector('#btn-catch, #btn-trap-pick, #btn-skill')) {
    S.actionSig = '__empty__';
    row.innerHTML = '';
  }

  const acc = S.gpsAcc;
  const cheeseText = role === 'mouse' ? ` · 🧀 ${info.cheese || 0}/${info.cheeseNeed || 6}` : '';
  const catchText = role === 'cat' && (info.catchReadyIn || 0) > 0 ? ` · ⏳抓捕冷却 ${info.catchReadyIn}s` : '';
  const oil = (S.room && S.room.oil) || { remaining: 0, total: 0, barrelsDone: 0, barrelCount: 0, open: false };
  const finalText = oil.final
    ? ' · 🚨 终局狂暴'
    : ` · 🧈 鼠胜 ${oil.barrelsDone || 0}/${oil.threshold || 0} 块`;
  const oilSlowText = (oil.slowLeft || 0) > 0 ? ` · 👑 偷油 -30% ${fmt(oil.slowLeft)}` : '';
  const dualFine = (r.testDual && isHost() && !S.memberView)
    ? `总测试 · 左摇杆控猫（${ROLE_NAMES[(S.testInfo && S.testInfo.cat && S.testInfo.cat.rc) || ''] || '猫'}） · 右摇杆控鼠（${ROLE_NAMES[(S.testInfo && S.testInfo.mouse && S.testInfo.mouse.rc) || ''] || '鼠'}） · 角色可随时切换 · 不加载导航 · 在线 ${S.room.online}/${S.room.total}`
    : '';
  const singleTestInfo = singleTestView ? ((S.testInfo || {})[S.viewAs]) : null;
  // 结算/底栏不能再出现“待定”：成员视角跟着被查看的角色，房主观战写“观战”
  const fineRole = (r.testDual && isHost())
    ? (S.memberView ? (S.viewAs === 'mouse' ? 'mouse' : 'cat') : (S.viewAs === 'cat' || S.viewAs === 'mouse' ? S.viewAs : 'cat'))
    : (role === 'cat' || role === 'mouse' ? role : 'spectator');
  const fineRoleText = fineRole === 'spectator' ? '观战' : roleName(fineRole);
  const fineHtml = singleTestView && singleTestInfo
    ? `你的定位精度 ±${Math.round(singleTestInfo.acc || 0)}m · ${roleName(S.viewAs)} · 抓捕半径 ${singleTestInfo.catchR || S.room.catchRadius || 20}m · 在线 ${S.room.online}/${S.room.total}`
    : dualFine || (acc == null
    ? '定位未就绪 · 请允许定位'
    : `你的定位精度 ±${Math.round(acc)}m · ${fineRoleText} · 抓捕半径 ${me.hn > 0 ? ((S.room.catchRadius || 20) * 2) : (S.room.catchRadius || 20)}m${rage ? ' · 🔥狂暴' : ''}${catchText}${cheeseText} · 🧈 ${oil.remaining}/${oil.total} · 🧈 ${oil.barrelsDone || 0}/${oil.barrelCount || 0}${finalText}${oilSlowText} · 在线 ${S.room.online}/${S.room.total}`);
  if (S.fineSig !== fineHtml) { S.fineSig = fineHtml; $('#fine-print').innerHTML = fineHtml; }

  updateMarkers();
  updateItemMarkers();
  updateCheeseMarkers();
  updateOilMarkers();
  updateOilAction();
  renderFx();
  updateDangerOverlay();
  updateMaoProgress();
  renderEnemyView();
  renderRevive();
  renderSpectator();
  if (S.adminObserver) renderAdminObserverTip();
  tickTimer();
}

/* 顶部节奏块：前期 / 中后期 / 终局，让玩家一眼知道当前节奏和距离下一阶段还有多久 */
function updateHudRhythm() {
  const el = $('#hud-rhythm');
  if (!el || !S.room) return;
  const r = S.room;
  const mainEl = $('#hud-rhythm-main');
  const subEl = $('#hud-rhythm-sub');
  if (!mainEl || !subEl) return;
  let main = '';
  let sub = '';
  let tone = 'early';
  const remain = Math.max(0, (S.remaining || 0) - (Date.now() - (S.remainingAt || Date.now())) / 1000);
  if (r.phase === 'lobby') {
    main = '准备期'; sub = '等待开局'; tone = 'hide';
  } else if (r.phase === 'hide') {
    main = '躲藏期'; sub = `剩余 ${Math.max(1, Math.ceil(remain / 60))} 分`; tone = 'hide';
  } else if (r.phase === 'ended') {
    main = '已结束'; sub = '本局已结算'; tone = 'final';
  } else if (r.final || r.rage) {
    main = '终局'; sub = `狂暴 · ${fmt(remain)}`; tone = 'final';
  } else if (r.itemStage === 'late') {
    main = '中后期'; sub = `本局剩 ${Math.max(1, Math.ceil(remain / 60))} 分`; tone = 'late';
  } else {
    main = '前期';
    const total = Math.max(5, Number(r.durationMin) || 60) * 60;
    const untilLate = Math.max(0, remain - total * 0.6);
    sub = untilLate > 0 ? `距中后期 ${Math.max(1, Math.ceil(untilLate / 60))} 分` : '即将进入中后期';
    tone = 'early';
  }
  if (el.dataset.stage !== tone) el.dataset.stage = tone;
  if (mainEl.textContent !== main) mainEl.textContent = main;
  if (subEl.textContent !== sub) subEl.textContent = sub;
}

function updateCatchButton() {
  const btn = $('#btn-catch');
  const info = S.meInfo || {};
  if (!btn || info.spectator || ((S.meInfo || {}).rc == null && (S.meInfo || {}).role !== 'cat')) return;
  const nowMs = Date.now();
  const denyLeft = Math.max(0, Math.ceil(((Number(info.denyUntil) || 0) - nowMs) / 1000));
  const catchLeft = Math.max(0, Math.ceil(((Number(info.catchReadyAt) || 0) - nowMs) / 1000));
  if (denyLeft > 0) { btn.disabled = true; btn.textContent = `不能攻击 ${denyLeft}s`; }
  else if (catchLeft > 0) { btn.disabled = true; btn.textContent = `抓捕 ${catchLeft}s`; }
  else { btn.textContent = '抓捕'; }
}

function tickTimer() {
  if (!S.room) return;
  let sec = S.remaining - (Date.now() - S.remainingAt) / 1000 + (S.offset ? 0 : 0);
  const t = $('#timer');
  let txt, cls;
  if (S.room.phase === 'lobby') { txt = fmt(S.room.durationMin * 60); cls = 'timer'; }
  else if (S.room.phase === 'ended') { txt = '00:00'; cls = 'timer'; }
  else { sec = Math.max(0, sec); txt = fmt(sec); cls = 'timer' + (sec < 180 ? ' warn' : ''); }
  const sig = txt + '|' + cls;
  if (S.timerSig !== sig) { S.timerSig = sig; t.textContent = txt; t.className = cls; }
}
setInterval(() => { if (S.screen === 'game' || S.room) { tickTimer(); updateCatchButton(); renderNightmareCount(); if (S.screen === 'game') { updateHudRhythm(); updateMaoProgress(); renderFx(); if (S.map && !S.laserAimZoomLock && Math.abs(Number(S.map.getZoom()) - mapZoom()) > 0.01) { try { S.map.setZoom(mapZoom()); } catch (e) {} } } } }, 1000);

const ITEM_META = {
  cloak: { icon: '👻', img: '/assets/item-cloak.webp', label: '隐身斗篷', roles: ['cat', 'mouse'] },
  life: { icon: '💖', img: '/assets/item-life.webp', label: '额外生命', roles: ['mouse'] },
  hunt: { icon: '🎯', img: '/assets/item-hunt.webp', label: '狩猎本能', roles: ['cat'] }
};

/* 拾取成功后不等下一次全量状态，先把本地地图上这一类道具立刻撤掉 */
function clearPickedItemMarkers(types) {
  if (!types || !types.length) return;
  const gone = new Set(types);
  const ids = [];
  S.items = (S.items || []).filter((it) => {
    if (!gone.has(it.t)) return true;
    ids.push(it.id);
    return false;
  });
  ids.forEach((id) => {
    const m = S.itemMarkers.get(id);
    if (m) { try { S.map.removeLayer(m); } catch (e) {} S.itemMarkers.delete(id); }
  });
}

function updateItemMarkers() {
  if (!S.map) return;
  const seen = new Set();
  // 道具按当前观察角色裁剪：自己的道具只显示自己的，绝不显示别人的私有道具
  const list = S.items || [];
  list.forEach((it) => {
    if (it.lat == null || it.lng == null) return;
    seen.add(it.id);
    const ll = mapLL(it.lat, it.lng);
    let m = S.itemMarkers.get(it.id);
    if (!m) {
      const meta = ITEM_META[it.t] || { icon: '🎁', img: '' };
      const icon = L.divIcon({
        className: 'itm',
        html: `<div class="item-dot t-${it.t}">${meta.img ? `<img src="${meta.img}" alt="${meta.label}"/>` : meta.icon}</div>`,
        iconSize: [30, 30], iconAnchor: [15, 15]
      });
      m = L.marker(ll, { icon, zIndexOffset: 60, interactive: false }).addTo(S.map);
      S.itemMarkers.set(it.id, m);
    } else m.setLatLng(ll);
  });
  S.itemMarkers.forEach((m, id) => {
    if (!seen.has(id)) { try { S.map.removeLayer(m); } catch (e) {} S.itemMarkers.delete(id); }
  });
}

function updateCheeseMarkers() {
  if (!S.map) return;
  const seen = new Set();
  // 奶酪是鼠的个人视角：测试房按当前鼠角色取，不再被“对方视角”开关一刀切清空。
  const testMouse = (isHost() && S.room && S.room.testMode && S.testInfo) ? S.testInfo.mouse : null;
  const viewer = (S.viewAs === 'cat') ? null : (testMouse || S.meInfo);
  const list = (viewer && (viewer.role === 'mouse' || roleCodeOf(viewer) !== '') && viewer.cheeses) ? viewer.cheeses : [];
  list.forEach((c) => {
    seen.add(c.id);
    const ll = mapLL(c.lat, c.lng);
    let m = S.cheeseMarkers.get(c.id);
    if (!m) {
      const icon = L.divIcon({
        className: 'cheese-mark',
        html: '<div class="cheese-dot">🧀</div>',
        iconSize: [24, 24], iconAnchor: [12, 12]
      });
      m = L.marker(ll, { icon, zIndexOffset: 70, interactive: false }).addTo(S.map);
      S.cheeseMarkers.set(c.id, m);
    } else m.setLatLng(ll);
  });
  S.cheeseMarkers.forEach((m, id) => {
    if (!seen.has(id)) { try { S.map.removeLayer(m); } catch (e) {} S.cheeseMarkers.delete(id); }
  });
}

function updateOilMarkers() {
  if (!S.map) return;
  const seen = new Set();
  const points = (S.room && S.room.oil && S.room.oil.points) ? S.room.oil.points : [];
  points.forEach((pt) => {
    seen.add(pt.id);
    const ll = mapLL(pt.lat, pt.lng);
    const pct = pt.complete ? 100 : Math.max(0, Math.min(100, Math.round(Number(pt.percent) || 0)));
    const hot = pct >= 60 && !pt.complete && !pt.broken;
    const sig = `${pt.complete ? 1 : 0}|${pct}|${pt.broken ? 1 : 0}|${Math.round(pt.repairPct || 0)}`;
    const oilInner = pt.broken
      ? `<span class="oi">🧈</span><span class="oil-x">破</span>`
      : `<span class="oi">🧈</span><span class="op">${pt.complete ? '✓' : pct + '%'}</span><span class="obar"><i style="width:${pct}%"></i></span>`;
    let m = S.oilMarkers.get(pt.id);
    if (!m) {
      const icon = L.divIcon({
        className: 'oil-mark',
        html: `<div class="oil-dot ${pt.complete ? 'done' : ''} ${pt.broken ? 'broken' : ''} ${hot ? 'hot' : ''}">${oilInner}</div>`,
        iconSize: [42, 42], iconAnchor: [21, 21]
      });
      m = L.marker(ll, { icon, zIndexOffset: 90, interactive: true }).addTo(S.map);
      m._sig = sig;
      // 地图上的黄油可以点：靠近时直接弹出这块油的“偷/修”面板。
      m.on('click', (e) => { L.DomEvent.stopPropagation(e); pickOilMarker(pt.id); });
      S.oilMarkers.set(pt.id, m);
    } else {
      m.setLatLng(ll);
      if (m._sig !== sig) {
        const icon = L.divIcon({
          className: 'oil-mark',
          html: `<div class="oil-dot ${pt.complete ? 'done' : ''} ${pt.broken ? 'broken' : ''} ${hot ? 'hot' : ''}">${oilInner}</div>`,
          iconSize: [42, 42], iconAnchor: [21, 21]
        });
        m.setIcon(icon); m._sig = sig;
      }
    }
  });
  S.oilMarkers.forEach((m, id) => {
    if (!seen.has(id)) { try { S.map.removeLayer(m); } catch (e) {} S.oilMarkers.delete(id); }
  });
}

function oilActor() {
  if (S.viewAs === 'spectator') return null;
  if (S.room && S.room.testMode && isHost()) {
    if (S.room.testDual) {
      if (S.viewAs === 'mouse') return S.testInfo && S.testInfo.mouse;
      if (S.viewAs === 'both') return S.testInfo && S.testInfo.mouse;
      return null;
    }
    const t = S.testInfo || {};
    if (t.mouse && t.mouse.role === 'mouse') return t.mouse;
  }
  return myPlayer();
}
function oilPointById(id) {
  const points = (S.room && S.room.oil && S.room.oil.points) || [];
  return points.find((pt) => pt && pt.id === id) || null;
}
/* 点击地图上的黄油图标：先判定自己是否真的靠近，再打开指定这块油的面板。 */
function pickOilMarker(pointId) {
  const pt = oilPointById(pointId);
  if (!pt) return;
  if (S.adminObserver) return toast('管理员观察模式只读，不能代替玩家偷油/修油', 'bad');
  const me = oilActor();
  if (!me || (me.r || me.role) !== 'mouse' || me.spect || me.rv) return toast('只有场上的老鼠才能偷油或修油', 'bad');
  if (me.lat == null) return toast('还没有定位，先等定位成功', 'bad');
  const d = haversine(me.lat, me.lng, pt.lat, pt.lng);
  if (d > 25) return toast(`再靠近一点：离这块黄油还有 ${Math.round(d)} 米（25 米内可操作）`, 'bad');
  S.oilClosedFor = null;
  openOilSheet(me, pt.id);
}
function nearestOilToMe() {
  if (!S.room || !S.room.oil || !S.room.oil.points) return null;
  const me = oilActor();
  const role = me && (me.r || me.role);
  if (!me || role !== 'mouse' || me.lat == null || me.spect || me.rv) return null;
  let best = null;
  S.room.oil.points.forEach((pt) => {
    if (pt.complete) return;
    const d = haversine(me.lat, me.lng, pt.lat, pt.lng);
    if (d <= 25 && (!best || d < best.d)) best = { pt, d };
  });
  return best;
}

function updateOilAction() {
  const box = $('#oil-action');
  if (!box) return;
  // 管理员只读观察：不弹偷油/修油面板，避免误操作真实玩家。
  if (S.adminObserver) {
    S.oilNear = null; S.oilClosedFor = null;
    if (S.oilSheetForId) closeOilSheet();
    box.classList.add('hidden');
    return;
  }
  // 底部大弹层打开时（管理员房间数据、道具包等）不要把偷油卡盖在弹层上。
  const sheet = $('#sheet');
  if (sheet && !sheet.classList.contains('hidden')) {
    S.oilNear = null;
    if (S.oilSheetForId) closeOilSheet();
    box.classList.add('hidden');
    return;
  }
  if (S.oilSheetForId) renderOilSheet();
  const near = nearestOilToMe();
  const oil = S.room && S.room.oil;
  const me = oilActor() || {}
  const auto = !!me.oilAuto;
  const enemy = !!(S.enemyView && isHost() && S.room && S.room.testMode);
  // 偷油面板只在自己真正靠近黄油时出现；离开 25 米就整块收起。
  // 自动偷油状态保留在服务端，走回来会直接续上，不显示“暂停中”也不要求重新点。
  const show = !enemy && !!(oil && S.room.phase === 'run' && oil.canSteal !== false && near);
  // 顶部横条彻底删除，只保留靠近黄油时自动弹出的中央偷油/修油面板
  box.classList.add('hidden');
  if (!show) {
    S.oilNear = null;
    S.oilClosedFor = null;
    if (S.oilSheetForId) closeOilSheet();
    return;
  }
  S.oilNear = near;
  if (S.oilSheetForId) return;
  const actor = oilActor();
  const pointId = near && near.pt ? near.pt.id : '';
  if (!actor || (pointId && S.oilClosedFor === pointId)) return;
  openOilSheet(actor, pointId);
}

/* 偷油 / 修油弹窗：显示每块黄油的偷取进度、破坏后的修复进度，所有操作都在弹窗里完成 */
let oilSheetPos = null; // { x, y } 记住用户拖到哪儿，重开/重绘后不跳回去
function clampOilSheet(el, x, y) {
  const w = el.offsetWidth || 0, h = el.offsetHeight || 0;
  return {
    x: Math.max(6, Math.min(Math.max(6, innerWidth - w - 6), x)),
    y: Math.max(6 + (parseInt(getComputedStyle(document.body).getPropertyValue('--safe-t')) || 0), Math.min(innerHeight - h - 6, y))
  };
}
function applyOilSheetPos(el, x, y) {
  const p = clampOilSheet(el, x, y);
  el.style.left = Math.round(p.x) + 'px';
  el.style.top = Math.round(p.y) + 'px';
  el.style.right = 'auto';
  el.style.bottom = 'auto';
  el.style.transform = 'none';
  el.dataset.moved = '1';
}
function placeOilSheet(el) {
  if (!el) return;
  if (oilSheetPos) { applyOilSheetPos(el, oilSheetPos.x, oilSheetPos.y); return; }
  if (el.dataset.moved === '1') return;
  const h = el.offsetHeight;
  const w = el.offsetWidth;
  const bottom = document.querySelector('.hud-bottom');
  const persp = document.querySelector('#persp-bar');
  const joy = document.querySelector('.test-joystick');
  const hudTop = bottom ? bottom.getBoundingClientRect().top : innerHeight - 330;
  const minTop = persp ? persp.getBoundingClientRect().bottom + 8 : 108;
  const joyRight = joy ? joy.getBoundingClientRect().right + 8 : 8;
  let top = Math.min(innerHeight - h - 8, hudTop - h - 10);
  top = Math.max(minTop, top);
  const left = Math.max(8, Math.min(innerWidth - w - 8, joyRight));
  el.style.left = Math.round(left) + 'px';
  el.style.top = Math.round(top) + 'px';
  el.style.right = 'auto';
  el.style.bottom = 'auto';
  el.style.transform = 'none';
}
function bindOilSheetDrag(el) {
  if (el.dataset.dragReady === '1') return;
  el.dataset.dragReady = '1';
  el.addEventListener('pointerdown', (e) => {
    if (e.button != null && e.button !== 0) return;
    // 除了按钮（开始偷/修复/停止/关闭）以外，卡片任何位置按住都能拖
    const t = e.target;
    if (!t || !t.closest) return;
    if (t.closest('button, .os-act, .os-stop, .os-x, input, select, textarea, a')) return;
    e.preventDefault();
    const r = el.getBoundingClientRect();
    const dx = e.clientX - r.left;
    const dy = e.clientY - r.top;
    applyOilSheetPos(el, r.left, r.top);
    el.classList.add('dragging');
    try { el.setPointerCapture(e.pointerId); } catch (err) {}
    let lastX = r.left, lastY = r.top;
    const move = (ev) => {
      lastX = ev.clientX - dx; lastY = ev.clientY - dy;
      applyOilSheetPos(el, lastX, lastY);
    };
    const stop = () => {
      el.classList.remove('dragging');
      const p = clampOilSheet(el, lastX, lastY);
      oilSheetPos = { x: Math.round(p.x), y: Math.round(p.y) };
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', stop);
      window.removeEventListener('pointercancel', stop);
      try { el.releasePointerCapture(e.pointerId); } catch (err) {}
    };
    window.addEventListener('pointermove', move, { passive: false });
    window.addEventListener('pointerup', stop);
    window.addEventListener('pointercancel', stop);
  });
}
function oilSheetPlayer() {
  const id = S.oilSheetForId;
  const pool = [myPlayer(), S.testInfo && S.testInfo.cat, S.testInfo && S.testInfo.mouse, ...(S.players || [])];
  return pool.find((x) => x && x.id === id) || null;
}
function openOilSheet(x, pointId) {
  if (!x || !x.id) return toast('这个角色不在场上', 'bad');
  S.oilSheetForId = x.id;
  S.oilSheetPointId = pointId || '';
  const box = $('#oil-action');
  if (box) box.classList.add('hidden');
  renderOilSheet();
}
function closeOilSheet(manual) {
  S.oilSheetForId = null;
  S.oilSheetPointId = '';
  const el = $('#oil-sheet');
  if (el) el.remove();
  const box = $('#oil-action');
  if (box) box.classList.add('hidden');
  if (manual && S.oilNear && S.oilNear.pt) S.oilClosedFor = S.oilNear.pt.id;
}
function renderOilSheet() {
  if (!S.oilSheetForId) return;
  const x = oilSheetPlayer();
  if (!x) { closeOilSheet(); return; }
  let el = $('#oil-sheet');
  if (!el) {
    el = document.createElement('div');
    el.id = 'oil-sheet';
    (document.body).appendChild(el);
  }
  // 默认显示最近一块；从地图图标点进来时，固定显示被点的那一块。
  const allPts = ((S.room && S.room.oil && S.room.oil.points) || []).slice().sort((a, b) => {
    const da = x.lat == null ? 9e9 : haversine(x.lat, x.lng, a.lat, a.lng);
    const db = x.lat == null ? 9e9 : haversine(x.lat, x.lng, b.lat, b.lng);
    return da - db;
  });
  const pickedPt = S.oilSheetPointId ? allPts.find((p) => p.id === S.oilSheetPointId) : null;
  const pts = (pickedPt ? [pickedPt] : allPts.slice(0, 1));
  const holding = !!(x.oilAuto || x.oilHolding || (S.oilHoldPressing && S.me && x.id === S.me.id));
  const rows = pts.map((pt) => {
    const d = x.lat == null ? null : Math.round(haversine(x.lat, x.lng, pt.lat, pt.lng));
    const pct = Math.max(0, Math.min(100, Math.round(pt.percent || 0)));
    const rpct = Math.max(0, Math.min(100, Math.round(pt.repairPct || 0)));
    let action = '';
    if (pt.complete) action = '<span class="os-done">✓ 已搬空</span>';
    else if (pt.broken) {
      // 修复进度会被服务端累计保存：走开/掉线只暂停，回来点“接着修复”继续
      if (pt.repairing) {
        action = `<div class="os-now">🔧 修复中 ${rpct}% · 还剩 ${pt.repairLeft || 0}s</div><div class="os-bar"><i style="width:${rpct}%"></i></div>`;
      } else if (rpct > 0) {
        action = `<div class="os-now">🔧 已修 ${rpct}% · 还剩 ${pt.repairLeft || 0}s（进度已保存）</div><div class="os-bar"><i style="width:${rpct}%"></i></div>
          <button class="btn ghost os-act" data-os-repair="${pt.id}" ${d != null && d <= 25 ? '' : 'disabled'}>🔧 接着修复</button>`;
      } else {
        action = `<button class="btn ghost os-act" data-os-repair="${pt.id}" ${d != null && d <= 25 ? '' : 'disabled'}>🔧 开始修复</button>`;
      }
    } else {
      action = holding && (pt.id === x.oilPointId || x.oilPointId == null)
        ? '<div class="os-now">🛢 自动偷油中…</div>'
        : `<button class="btn mouse os-act" data-os-steal="${pt.id}" ${d != null && d <= 25 ? '' : 'disabled'}>${holding ? '继续偷这块' : '开始偷黄油'}</button>`;
    }
    return `<div class="os-row ${pt.broken ? 'broken' : ''}">
      <div class="os-top"><b>🧈 ${esc(pt.name || '黄油')}</b><span>${d == null ? '未定位' : d + ' 米'} · ${pt.complete ? '已完成' : pt.broken ? '已破坏' : pct + '%'}</span></div>
      ${pt.broken ? '' : `<div class="os-bar"><i style="width:${pt.complete ? 100 : pct}%"></i></div>`}
      ${action}
    </div>`;
  }).join('');
  el.innerHTML = `<div class="os-head"><b>🛢 偷油 / 修油</b><span>${esc(x.n || '鼠')} · ${holding ? '正在偷' : '待操作'}</span></div>
    <div class="os-list">${rows || '<div class="os-tip" style="margin:2px 0">当前没有黄油</div>'}</div>
    ${holding ? '<button class="btn ghost os-stop" id="os-stop">停止偷油</button>' : ''}`;
  bindOilSheetDrag(el);
  placeOilSheet(el);
  el.querySelectorAll('[data-os-steal]').forEach((b) => b.addEventListener('click', async () => {
    b.disabled = true;
    try { await api('/api/oilhold', { code: S.code, id: x.id, on: true, pointId: b.dataset.osSteal }); toast('已开始自动偷油', 'good'); S.actionSig = ''; }
    catch (e) { toast(e.message, 'bad'); b.disabled = false; }
  }));
  el.querySelectorAll('[data-os-repair]').forEach((b) => b.addEventListener('click', async () => {
    b.disabled = true;
    try {
      const d = await api('/api/repair', { code: S.code, id: x.id, pointId: b.dataset.osRepair });
      toast(d && d.pct > 0 ? `🔧 从 ${d.pct}% 接着修，还要 ${d.sec} 秒` : `🔧 开始修复，还要 ${(d && d.sec) || 25} 秒（走开进度不清零）`, 'good');
      S.actionSig = '';
    }
    catch (e) { toast(e.message, 'bad'); b.disabled = false; }
  }));
  const stop = el.querySelector('#os-stop');
  if (stop) stop.addEventListener('click', async () => {
    try { await api('/api/oilhold', { code: S.code, id: x.id, on: false }); toast('已停止偷油', 'good'); S.oilHoldPressing = false; S.actionSig = ''; }
    catch (e) { toast(e.message, 'bad'); }
  });
}

function renderEnemyView() {
  const panel = $('#enemy-panel');
  if (!panel) return;
  const on = !!(S.room && S.room.testMode && isHost() && adminToken() && S.enemyView);
  panel.classList.toggle('hidden', !on);
  if (!on) return;
  const myRole = (S.meInfo && S.meInfo.role) || 'mouse';
  const enemyRole = myRole === 'cat' ? 'mouse' : 'cat';
  const enemyLabel = enemyRole === 'mouse' ? '鼠方' : '猫方';
  // 敌对视角只显示对方阵营的道具记录；自己的拾取/使用不混进来，方便验证隐身是否真的从对方视角消失
  const items = (S.allItems || []).filter((it) => it.pickedByRole === enemyRole || it.usedByRole === enemyRole)
    .slice().sort((a, b) => (b.usedAt || b.pickedAt || 0) - (a.usedAt || a.pickedAt || 0));
  const roleTag = (t) => (ITEM_META[t] || {}).label || t;
  const rows = items.slice(0, 8).map((it) => {
    if (it.usedAt) return `<div class="ev-row"><span class="ev-badge">用</span><b>${esc(it.usedByName || '?')}</b> 使用 ${esc(roleTag(it.t))}${it.huntHit ? ' · 命中' : ''}${it.lifeSaved ? ' · 挡抓' : ''}</div>`;
    if (it.pickedBy) return `<div class="ev-row"><span class="ev-badge">拾</span><b>${esc(it.pickedByName || '?')}</b> 拾取 ${esc(roleTag(it.t))} · 未使用</div>`;
    return '';
  }).filter(Boolean).join('');
  panel.innerHTML = `<div style="font-weight:900;color:#d9b8ff;margin-bottom:4px">👁️ 对方视角 · 地图已切换为${enemyLabel}视角</div><div class="ev-row">${enemyLabel}看不到隐身中的对方；下方只记录${enemyLabel}道具拾取/使用</div>${rows || `<div class="ev-row">${enemyLabel}还没有拾取/使用道具</div>`}`;
}

/* 陷阱猫拾回自己没触发的夹子：只找 25 米内最近的 */
async function testCharge(which) {
  try {
    const d = await api('/api/testcharge', { code: S.code, id: S.me.id, which });
    toast(`⚡ 激光已补满 ${d.laserM}/${d.need} 米`, 'good');
    // 先把按钮签名清空再应用状态：applyState 内部会立即渲染技能按钮，
    // 若先 applyState 再清签名，会一直停留在旧的 350/1500，直到下一次 SSE。
    S.actionSig = '';
    S.fxSig = '';
    const st = await api('/api/state', { code: S.code, id: S.me.id, view: S.viewAs || 'both', viewId: S.viewPlayerId || '' });
    applyState(st.state);
  } catch (e) { toast(e.message, 'bad'); }
}

async function askTrapPickup(tr) {
  const ok = await askConfirm('回收鼠夹', '确定收回脚下这个还没触发的鼠夹？', '回收', false);
  if (ok) pickTrapById(tr.id);
}
function trapActor() {
  if (S.room && S.room.testMode && isHost() && S.testInfo) {
    if (S.room.testDual) return (S.viewAs === 'mouse') ? S.testInfo.mouse : S.testInfo.cat;
    return S.testInfo.cat || myPlayer();
  }
  return myPlayer();
}
async function pickTrapById(trapId) {
  const actor = trapActor();
  if (!actor || !actor.id) return toast('当前没有可操作的陷阱猫', 'bad');
  try {
    const d = await api('/api/trap-pickup', { code: S.code, id: actor.id, trapId });
    toast(`♻️ 已回收鼠夹 · 还剩 ${d.left}/${d.max} 个`, 'good');
    S.actionSig = '';
  } catch (e) { toast(e.message, 'bad'); }
}
async function pickTrap() {
  const me = trapActor();
  const traps = (S.traps || []).filter((t) => t.mine);
  if (!me || me.lat == null || !traps.length) return toast('附近没有可回收的鼠夹', 'bad');
  let best = null, bd = Infinity;
  traps.forEach((t) => { const d = haversine(me.lat, me.lng, t.lat, t.lng); if (d <= 25 && d < bd) { bd = d; best = t; } });
  if (!best) return toast('走到自己的鼠夹 25 米内才能回收', 'bad');
  return askTrapPickup(best);
}

async function useSkill() {
  const me = myPlayer();
  if (!me) return;
  const info = S.meInfo || {};
  const rc = info.rc || '';
  const btn = $('#btn-skill');
  if (btn) btn.disabled = true;
  try {
    const body = { code: S.code, id: S.me.id };
    if (rc === 'laser') {
      if (!info.laserCharged) throw new Error(`激光还在蓄力：${info.laserM || 0}/${info.laserNeed || 1500} 米`);
      if (info.laserAiming) throw new Error(`正在瞄准，还剩 ${info.laserAimLeft || 0} 秒，请先选择发射方向`);
      if (S.laserAimDeadline && Date.now() < S.laserAimDeadline) throw new Error('方向选择面板已经打开，请不要重复按技能');
      // 第一次按：只启动 30 秒瞄准并全图播报；不在这里提前提交方向，避免按钮被连点。
      const start = await api('/api/skill', body);
      const aimSec = Number(start.aimSec) || 30;
      S.laserAimDeadline = Date.now() + aimSec * 1000;
      toast(`🔺 已全图播报：激光猫要发射激光了 · ${aimSec} 秒内选择方向`, 'good');
      const angle = await pickLaserAngle(me, () => myPlayer());
      if (angle == null) { toast('本次瞄准已自动结束，激光未发射', 'bad'); return; }
      const fired = await api('/api/skill', { code: S.code, id: S.me.id, angle });
      if (fired.type === 'laser-aim') toast(`🔺 激光已锁定 ${fired.angle}° · ${fired.warnSec} 秒后发射（宽 ${fired.width} 米）`, 'good');
      else toast('激光方向已提交', 'good');
      vibrate(70);
      return;
    }
    if (rc === 'toy') {
      const pt = await pickToyPoint(me);
      if (!pt) { if (btn) btn.disabled = false; return; }
      body.lat = pt.lat; body.lng = pt.lng;
    }
    const r = await api('/api/skill', body);
    if (r.type === 'clone') toast(`假分身已放出 · ${r.duration} 秒内可迷惑/抢奶酪`, 'good');
    else if (r.type === 'escape') toast(`逃生本能发动 · 连续跳点 ${r.duration} 秒，剩余奶酪 ${r.cheeseLeft}`, 'good');
    else if (r.type === 'laser-aim') toast(`🔺 激光已锁定 ${r.angle}° · ${r.warnSec} 秒后发射（宽 ${r.width} 米）`, 'good');
    else if (r.type === 'nightmare') toast(`🌑 梦魇笼罩全场 ${r.duration} 秒 · 梦魇本人 ${r.radius} 米视野，其他人 ${r.otherRadius || 100} 米视野`, 'good');
    else if (r.type === 'trap') toast(`🪤 鼠夹已放下 · 还剩 ${r.left}/${r.max || 0} 个名额`, 'good');
    else if (r.type === 'punch') toast(`🥊 鼠鼠拳击命中 ${r.cats} 只猫 · 禁攻 ${r.sec} 秒`, 'good');
    else if (r.type === 'decoy') toast(`🧸 假老鼠已放出 · 存在 ${r.duration} 秒`, 'good');
    else if (r.type === 'shield') toast(`🔧 无敌护盾开启 ${r.duration} 秒`, 'good');
    else if (r.type === 'mao-channel') toast(`🧶 开始破坏黄油 · 持续 ${r.sec} 秒，站在 60 米内别走开`, 'good');
    else toast('技能已释放', 'good');
    vibrate(70);
  } catch (e) { toast(e.message, 'bad'); }
  finally { if (btn) btn.disabled = false; }
}

/* 偷油：点一次进入自动持续，服务端按实际在线时间推进；再点一次停止。多人同时偷同一块有协同增益 */
function oilHoldApi(on) {
  const actor = oilActor();
  if (!actor || !S.code) return Promise.resolve();
  return api('/api/oilhold', { code: S.code, id: actor.id, on: !!on }).catch(() => {});
}
function startOilHold(e) {
  if (e) { try { e.preventDefault(); } catch (err) {} }
  if (!S.oilNear || !S.meInfo || S.meInfo.role !== 'mouse') {
    toast(`靠近黄油 ${20} 米内再点击开始`, 'bad');
    return;
  }
  S.oilHoldPressing = true;
  S.oilHoldStartedAt = Date.now();
  S.oilAutoRelease = false;
  const btn = $('#btn-oil-hold');
  if (btn) { btn.classList.add('holding'); btn.textContent = '正在自动偷黄油…点击停止'; }
  oilHoldApi(true).then((r) => {
    if (r && r.ok) { vibrate(25); if (r.auto) S.meInfo && (S.meInfo.oilAuto = true); }
  });
  // 自动偷油由服务端持续续期；这里只做低频补偿心跳，不因短时离开范围而停止。
  clearInterval(S.oilHoldTimer);
  S.oilHoldTimer = setInterval(() => {
    if (!S.oilHoldPressing) return;
    if (!nearestOilToMe()) return;   // 离开范围由服务端暂停，回来自动继续
    oilHoldApi(true);
  }, 12000);
}
function stopOilHold(e) {
  if (e) { try { e.preventDefault(); } catch (err) {} }
  const wasActive = !!(S.oilHoldPressing || (S.meInfo && S.meInfo.oilAuto) || (S.meInfo && S.meInfo.oilHolding));
  S.oilHoldPressing = false;
  S.oilHoldStartedAt = 0;
  if (S.meInfo) { S.meInfo.oilHolding = false; S.meInfo.oilAuto = false; }
  clearInterval(S.oilHoldTimer);
  S.oilHoldTimer = null;
  const btn = $('#btn-oil-hold');
  if (btn) { btn.classList.remove('holding'); btn.textContent = '点击偷黄油'; }
  // 即使本地状态被刷新清掉，也向服务端确认一次停止
  if (wasActive) oilHoldApi(false);
}
function bindOilHold() {
  const rep = $('#btn-oil-repair');
  if (rep && !rep.dataset.bound) {
    rep.dataset.bound = '1';
    rep.addEventListener('click', async () => {
      const pt = S.oilNear && S.oilNear.pt;
      if (!pt) return toast('靠近被破坏的黄油 25 米内再修', 'bad');
      const actor = oilActor();
      if (!actor) return toast('你还没进入游戏', 'bad');
      try {
        const d = await api('/api/repair', { code: S.code, id: actor.id, pointId: pt.id });
        toast(d.done ? '✅ 黄油修好了，偷油恢复全速'
          : (d.pct > 0 ? `🔧 从 ${d.pct}% 接着修，还要 ${d.sec} 秒` : `🔧 开始修复，还要 ${d.sec || 25} 秒（走开进度不清零）`), 'good');
        const st = await api('/api/state', { code: S.code, id: actor.id });
        applyState(st.state);
      } catch (e) { toast(e.message, 'bad'); }
    });
  }
  const btn = $('#btn-oil-hold');
  if (!btn || btn.dataset.bound) return;
  btn.dataset.bound = '1';
  // 点击只打开弹窗；偷/停/修全部在弹窗里操作，弹窗内实时显示偷油和修复进度
  btn.addEventListener('pointerdown', (e) => { e.preventDefault(); });
  btn.addEventListener('click', (e) => {
    e.preventDefault(); e.stopPropagation();
    const me = oilActor();
    if (!me) return toast('你还没进入游戏', 'bad');
    openOilSheet(me);
  });
  btn.addEventListener('contextmenu', (e) => e.preventDefault());
}

/* 管理员测试摇杆：不改真实 GPS，直接向 /api/testmove 发小步坐标，方便测黄油/终局/技能 */
function initTestJoystick() {
  const base = $('#joy-base');
  const knob = $('#joy-knob');
  if (!base || base.dataset.singleBound) return;
  base.dataset.singleBound = '1';
  const maxR = 30;
  let pointerId = null;
  function setKnob(dx, dy) {
    knob.style.transform = `translate(${dx}px,${dy}px)`;
  }
  function readVector(e) {
    const rect = base.getBoundingClientRect();
    let dx = e.clientX - (rect.left + rect.width / 2);
    let dy = e.clientY - (rect.top + rect.height / 2);
    const len = Math.hypot(dx, dy) || 1;
    if (len > maxR) { dx = dx / len * maxR; dy = dy / len * maxR; }
    setKnob(dx, dy);
    S.joyVec = { x: dx / maxR, y: dy / maxR };
  }
  function tick() {
    if (!S.testJoyActive || !S.me) return;
    const which = S.viewAs === 'cat' ? 'cat' : 'mouse';
    const target = (S.viewAs === 'cat' || S.viewAs === 'mouse') ? testViewPlayer(which) : myPlayer();
    if (!target) return;
    const me = target;
    if (!S.testPos && me && me.lat != null) S.testPos = { lat: me.lat, lng: me.lng };
    if (!S.testPos) return;
    const v = S.joyVec;
    if (!v || (!v.x && !v.y)) return;
    const step = 7; // 每次约 7 米，约 20m/s，足够测地图但不会一步飞出校园
    const lat = S.testPos.lat - v.y * (step / 111132);
    const lng = S.testPos.lng + v.x * (step / (111132 * Math.cos(S.testPos.lat * Math.PI / 180)));
    S.testPos = { lat, lng };
    api('/api/testmove', { code: S.code, id: target.id, targetId: target.id, which, lat, lng, adminToken: adminToken() }).then((r) => {
      if (r && r.lat != null) S.testPos = { lat: r.lat, lng: r.lng };
      if (r && r.holdClamped) warnHoldLeave(r.holdWarn);
      if (r && r.picked && r.picked.length) {
        clearPickedItemMarkers(r.picked);
        const labels = r.picked.map((t) => (ITEM_META[t] || {}).label || t).join('、');
        toast(`🎁 拾取 ${labels}${r.picked.includes('life') ? ' · 已立即装备' : ' · 已进口袋'}`, 'good');
        vibrate(40);
      }
    }).catch(async (e) => {
      // 撞到校园边界/水域时回退到服务端当前位置，避免越走越偏
      toast(e.message || '摇杆移动失败', 'bad');
      try {
        const d = await api('/api/state', { code: S.code, id: target.id });
        const sp = (d.state.players || []).find((p) => p.id === target.id);
        if (sp && sp.lat != null) S.testPos = { lat: sp.lat, lng: sp.lng };
      } catch (err) {}
    });
  }
  function start(e) {
    if (!S.room || !S.room.testMode || !isHost()) return;
    // 总测试时左摇杆归双摇杆处理器，单摇杆这里直接让位，避免两套逻辑抢同一个摇杆
    if (S.room.testDual) return;
    try { e.preventDefault(); } catch (err) {}
    pointerId = e.pointerId;
    S.testJoyActive = true;
    try { base.setPointerCapture(pointerId); } catch (err) {}
    readVector(e);
    clearInterval(S.joyTimer);
    S.joyTimer = setInterval(tick, 180);
  }
  function move(e) {
    if (!S.testJoyActive) return;
    try { e.preventDefault(); } catch (err) {}
    readVector(e);
  }
  function end(e) {
    if (!S.testJoyActive) return;
    S.testJoyActive = false;
    S.joyVec = { x: 0, y: 0 };
    setKnob(0, 0);
    clearInterval(S.joyTimer);
    S.joyTimer = null;
    try { base.releasePointerCapture(pointerId); } catch (err) {}
    pointerId = null;
    // 停手时再同步一次服务端位置，保证 marker 落点准确
    const which = S.viewAs === 'cat' ? 'cat' : 'mouse';
    const target = (S.viewAs === 'cat' || S.viewAs === 'mouse') ? testViewPlayer(which) : myPlayer();
    if (target) api('/api/state', { code: S.code, id: target.id }).then((d) => applyState(d.state)).catch(() => {});
  }
  base.addEventListener('pointerdown', start, { passive: false });
  base.addEventListener('pointermove', move, { passive: false });
  base.addEventListener('pointerup', end);
  base.addEventListener('pointercancel', end);
  base.addEventListener('pointerleave', (e) => { if (S.testJoyActive && e.buttons === 0) end(e); });
}

/* ===== 总测试：双摇杆（左猫 / 右鼠） ===== */
function bindDualJoystick(baseSel, knobSel, which, posKey) {
  const base = $(baseSel), knob = $(knobSel);
  if (!base || !knob || base.dataset.dualBound) return;
  base.dataset.dualBound = '1';
  const maxR = 30;
  let pointerId = null, timer = null, vec = { x: 0, y: 0 };
  function setKnob(dx, dy) { knob.style.transform = `translate(${dx}px,${dy}px)`; }
  function read(e) {
    const rect = base.getBoundingClientRect();
    let dx = e.clientX - (rect.left + rect.width / 2);
    let dy = e.clientY - (rect.top + rect.height / 2);
    const len = Math.hypot(dx, dy) || 1;
    if (len > maxR) { dx = dx / len * maxR; dy = dy / len * maxR; }
    setKnob(dx, dy);
    vec = { x: dx / maxR, y: dy / maxR };
  }
  function tick() {
    if (!S.room || !S.room.testMode || !isHost()) return;
    // 单角色视角下屏幕只保留一套操作台，无论推哪根杆都操控当前被观察的猫/鼠。
    const singleRole = (S.viewAs === 'cat' || S.viewAs === 'mouse') ? S.viewAs : null;
    const controlWhich = singleRole || which;
    const info = testViewPlayer(controlWhich);
    let pos = S[posKey];
    if (!pos && info && info.lat != null) pos = { lat: info.lat, lng: info.lng };
    if (!pos) return;
    if (!vec.x && !vec.y) return;
    const step = 7;
    const lat = pos.lat - vec.y * (step / 111132);
    const lng = pos.lng + vec.x * (step / (111132 * Math.cos(pos.lat * Math.PI / 180)));
    S[posKey] = { lat, lng };
    api('/api/testmove', { code: S.code, id: (info && info.id) || S.me.id, targetId: info && info.id, which: controlWhich, lat, lng, adminToken: adminToken() }).then((r) => {
      if (r && r.lat != null) S[posKey] = { lat: r.lat, lng: r.lng };
      if (r && r.holdClamped) warnHoldLeave(r.holdWarn);
      if (r && r.picked && r.picked.length) {
        clearPickedItemMarkers(r.picked);
        const labels = r.picked.map((x) => (ITEM_META[x] || {}).label || x).join('、');
        toast(`🎁 拾取 ${labels}`, 'good');
      }
    }).catch((e) => toast(e.message || '摇杆移动失败', 'bad'));
  }
  function start(e) {
    if (!S.room || !S.room.testMode || !isHost()) return;
    if (!S.room.testDual) return;
    try { e.preventDefault(); } catch (err) {}
    pointerId = e.pointerId;
    S['joy' + which] = true;
    try { base.setPointerCapture(pointerId); } catch (err) {}
    read(e);
    clearInterval(timer);
    timer = setInterval(tick, 180);
  }
  function move(e) { if (timer || pointerId != null) read(e); }
  function end(e) {
    if (pointerId == null && !timer) return;
    pointerId = null;
    vec = { x: 0, y: 0 };
    setKnob(0, 0);
    clearInterval(timer); timer = null;
    try { base.releasePointerCapture(e.pointerId); } catch (err) {}
  }
  base.addEventListener('pointerdown', start, { passive: false });
  base.addEventListener('pointermove', move, { passive: false });
  base.addEventListener('pointerup', end);
  base.addEventListener('pointercancel', end);
  base.addEventListener('pointerleave', (e) => { if (e.buttons === 0) end(e); });
}

function initDualJoysticks() {
  bindDualJoystick('#joy-base', '#joy-knob', 'cat', 'testCatPos');
  bindDualJoystick('#joy-base2', '#joy-knob2', 'mouse', 'testMousePos');
  const bar = $('#test-role-bar');
  if (bar && !bar.dataset.bound) {
    bar.dataset.bound = '1';
    const fill = (sel, list) => {
      if (!sel) return;
      sel.innerHTML = list.map((x) => `<option value="${x.code}">${x.icon}${x.name}</option>`).join('');
    };
    fill($('#tr-cat'), ROLE_UI.cat);
    fill($('#tr-mouse'), ROLE_UI.mouse);
    $('#tr-cat').addEventListener('change', () => switchTestRole('cat', $('#tr-cat').value));
    $('#tr-mouse').addEventListener('change', () => switchTestRole('mouse', $('#tr-mouse').value));
  }
}

async function switchTestRole(which, rc) {
  try {
    const d = await api('/api/testrole', { code: S.code, id: S.me.id, which, rc });
    toast(`测试${which === 'cat' ? '猫' : '鼠'}已切换为「${d.name}」`, 'good');
    S.actionSig = '';
    // 测试台切角色时同时切“看到的视角”：切小白鼠后必须按鼠视角取奶酪/鼠夹，否则地图上永远没有奶酪。
    if (S.room && S.room.testMode) {
      S.viewAs = which === 'mouse' ? 'mouse' : 'cat';
      S.enemyView = S.viewAs === 'cat';
      S.oilSheetForId = null;
      S.laserAimDeadline = 0;
      S.lastCamKey = '';
      // 切测试角色后必须按新角色重连 SSE；否则服务端仍按旧视角裁剪地图道具/爱心。
      if (S.room.testDual && S.es) { try { S.es.close(); } catch (e) {} S.es = null; openStream(); }
    }
    const st = await api('/api/state', { code: S.code, id: S.me.id, view: S.viewAs || 'both', viewId: S.viewPlayerId || '' });
    applyState(st.state);
  } catch (e) { toast(e.message, 'bad'); }
}

function syncDualRoleBar() {
  const bar = $('#test-role-bar');
  if (!bar) return;
  const t = S.testInfo || {};
  if ($('#tr-cat') && t.cat) $('#tr-cat').value = t.cat.rc || 'clone';
  if ($('#tr-mouse') && t.mouse) $('#tr-mouse').value = t.mouse.rc || 'white';
}

/* 首页测试阵容：点一次角色卡加一只，重复点叠加；点「−」减一只，不再单独填数量 */
function initTestLineup() {
  if (!S.testLineup) S.testLineup = { cat: ['clone'], mouse: ['white', 'white', 'white'] };
  const render = (faction) => {
    const box = $(faction === 'cat' ? '#tl-cats' : '#tl-mice');
    if (!box) return;
    const list = faction === 'cat' ? ROLE_UI.cat : ROLE_UI.mouse;
    const on = S.testLineup[faction];
    box.innerHTML = list.map((x) => {
      const n = on.filter((c) => c === x.code).length;
      return `<div class="tl-item"><button class="tl-chip ${n ? 'on' : ''}" data-faction="${faction}" data-rc="${x.code}">${x.icon} ${x.name}${n ? ` ×${n}` : ''}</button>${n ? `<button class="tl-minus" data-faction="${faction}" data-rc="${x.code}" title="减一只">−</button>` : ''}</div>`;
    }).join('');
    if (!box.dataset.bound) {
      box.dataset.bound = '1';
      box.addEventListener('click', (e) => {
        const plus = e.target.closest('.tl-chip'), minus = e.target.closest('.tl-minus');
        if (!plus && !minus) return;
        const f = (plus || minus).dataset.faction, rc = (plus || minus).dataset.rc, arr = S.testLineup[f];
        if (minus) {
          const i = arr.lastIndexOf(rc);
          if (i >= 0) arr.splice(i, 1);
        } else {
          const cap = f === 'cat' ? 12 : 30;
          if (arr.length >= cap) return toast(`测试${f === 'cat' ? '猫' : '鼠'}最多 ${cap} 只`, 'bad');
          arr.push(rc);
        }
        initTestLineup();
      });
    }
  };
  render('cat'); render('mouse');
}

/* 首页下拉：总测试可选的两只角色 */
function fillTestRoleSelects() {
  const c = $('#test-cat-role'), m = $('#test-mouse-role');
  if (c && !c.options.length) c.innerHTML = ROLE_UI.cat.map((x) => `<option value="${x.code}">${x.icon} ${x.name}</option>`).join('');
  if (m && !m.options.length) m.innerHTML = ROLE_UI.mouse.map((x) => `<option value="${x.code}">${x.icon} ${x.name}</option>`).join('');
}

/* 管理员测试局的“老鼠先躲 N 秒”：0 表示不躲、开局直接跑 */
function testHideSec() {
  const el = document.getElementById('test-hide-sec');
  const n = Math.round(Number(el && el.value));
  return isFinite(n) ? Math.max(0, Math.min(900, n)) : 0;
}

async function startDualTest() {
  await ACCOUNT.ready;
  if (!(await ensureRealName())) return;
  let token = adminToken();
  if (!token) { token = await adminLogin(); if (!token) return; }
  const pos = S.lastPos || null;
  const catRc = ($('#test-cat-role') || {}).value || 'clone';
  const mouseRc = ($('#test-mouse-role') || {}).value || 'white';
  try {
    const d = await api('/api/testroom', {
      mode: 'dual', name: myName(), emoji: S.emoji, uid: myUid(), adminToken: token,
      lat: pos ? pos.lat : null, lng: pos ? pos.lng : null, acc: pos ? pos.acc : null,
      catRc, mouseRc,
      cats: Math.max(1, (S.testLineup && S.testLineup.cat.length) || 1),
      mice: Math.max(1, (S.testLineup && S.testLineup.mouse.length) || 1),
      catRcs: (S.testLineup && S.testLineup.cat) || [],
      mouseRcs: (S.testLineup && S.testLineup.mouse) || [],
      hideSec: testHideSec()
    });
    await enterRoom(d.code, d.id, true);
    renderQR();
    toast(`总测试已开始：左摇杆控猫（${ROLE_NAMES[catRc] || ''}），右摇杆控鼠（${ROLE_NAMES[mouseRc] || ''}）`, 'good');
  } catch (e) {
    if (/管理员/.test(e.message)) { localStorage.removeItem('cm_admin'); S.admin = ''; }
    toast(e.message, 'bad');
  }
}

function openItemBag() {
  const me = myPlayer();
  const inv = (me && me.inv) || [];
  const rows = inv.length ? inv.map((it) => {
    const meta = ITEM_META[it.t] || { icon: '🎁', label: '道具' };
    const late = it.stage ? it.stage === 'late' : !!(S.room && S.room.itemStage === 'late');
    const sec = it.t === 'cloak' ? (late ? 10 : 8) : it.t === 'hunt' ? (late ? 20 : 15) : 0;
    return `<button class="btn primary bag-use" onclick="useItem('${esc(it.id)}','${esc(it.t)}')">${meta.icon} 释放 ${esc(meta.label)}${sec ? ` · ${sec}s` : ''}</button>`;
  }).join('') : '<div class="mini" style="padding:12px 0">口袋暂无道具。走近道具 25 米会自动拾取；额外生命拾取后立即生效，不进口袋。</div>';
  showSheet(`<div class="handle"></div><button class="close" onclick="hideSheet()">✕</button>
    <h3>🎒 释放道具</h3>
    <div class="sh-sub">当前口袋 ${inv.length} 个 · 点击立即释放</div>
    <div class="bag-list">${rows}</div>`);
}

async function useItem(itemId, type) {
  const meta = ITEM_META[type] || { label: '道具' };
  try {
    const r = await api('/api/useitem', { code: S.code, id: S.me.id, itemId });
    toast(`已使用 ${meta.label}`, 'good');
    vibrate(60);
  } catch (e) { toast(e.message, 'bad'); }
}

async function catchNearest() {
  const me = myPlayer();
  if (!me || me.r !== 'cat') return toast('只有猫能抓捕', 'bad');
  if ((S.meInfo && S.meInfo.denyIn || 0) > 0) return toast('你被鼠鼠拳击打中了，暂时不能攻击', 'bad');
  if ((S.meInfo && S.meInfo.catchReadyIn || 0) > 0) return toast(`抓捕冷却中，还要 ${S.meInfo.catchReadyIn} 秒`, 'bad');
  const btn = $('#btn-catch');
  if (btn) btn.disabled = true;
  try {
    const r = await api('/api/catch-nearest', { code: S.code, id: S.me.id });
    if (r.fake) {
      toast(`🧸 这是一只假老鼠（${r.owner || '对手'}放的），已经消失 · 抓捕进入冷却`, 'bad');
      vibrate([60, 40, 60]);
    } else if (r.usedLife) {
      toast(`💖 抓到 ${r.name} 的额外生命 · ${r.dist}m · 进入抓捕冷却`, 'good');
      vibrate(80);
    } else if (!r.captured) {
      // 没抓到不弹任何提醒；抓捕已经进入冷却，避免刷屏和遮挡视野。
    } else {
      toast(`抓到 ${r.name} · ${r.dist}m · 本局已抓 ${r.captures} 只`, 'good');
      vibrate(80);
    }
  } catch (e) {
    toast(e.message, 'bad');
    vibrate(30);
  } finally {
    if (btn) btn.disabled = false;
  }
}

function renderNightmareCount() {
  const el = $('#nightmare-count');
  if (!el) return;
  const v = S.room && S.room.vision;
  const until = Number(v && v.until) || 0;
  const left = Math.max(0, Math.ceil((until - Date.now()) / 1000));
  if (S.screen !== 'game' || !v || until <= Date.now() || left <= 0) {
    el.classList.add('hidden');
    return;
  }
  const totalEl = $('#nc-total');
  const leftEl = $('#nightmare-left');
  if (totalEl) totalEl.textContent = String(Math.max(1, Math.round(Number(v.duration) || 0)) || '—');
  if (leftEl) leftEl.textContent = fmt(left);
  el.classList.remove('hidden');
}

function renderFx() {
  const me = myPlayer();
  if (!me) { if (S.fxSig !== '') { S.fxSig = ''; $('#fx-row').innerHTML = ''; } return; }
  // 死亡观战：底部只保留观战卡和定位条，避免战报块与状态条重叠
  if (S.meInfo && S.meInfo.spectator) {
    if (S.fxSig !== 'spect') { S.fxSig = 'spect'; $('#fx-row').innerHTML = ''; }
    return;
  }
  const chips = [];
  {
    if (S.room && S.room.oil && (S.room.oil.slowLeft || 0) > 0) {
      chips.push(`<span class="chipx void">👑 鼠王陨落 · 全鼠偷油 -30% · ${fmt(S.room.oil.slowLeft)}</span>`);
    }
    if (me.gh > 0) chips.push(`<span class="chipx ghost">👻 隐身 ${me.gh}s</span>`);
    if (me.hn > 0) chips.push(`<span class="chipx radar">🎯 狩猎 ${((S.room && S.room.catchRadius) || 20) * 2}m ${me.hn}s</span>`);
    const shelterReady = !!(S.meInfo && S.meInfo.shelterReady)
      || !!(S.room && S.room.testDual && isHost() && S.viewAs === 'mouse' && S.testInfo && S.testInfo.mouse && S.testInfo.mouse.shelterReady);
    if (me.r === 'mouse' && shelterReady) chips.push(`<span class="chipx shelter">🛡 鼠王庇护闪避 ×1</span>`);
    // 额外生命只显示在自己头像的生命角标上，不在操作台附近重复悬浮“生命 ×N”。
    // 工程鼠本人（以及测试台正在操控的工程鼠）能清楚看到护盾剩余秒数
    const shieldLeft = Number((S.meInfo && (S.meInfo.shieldIn != null ? S.meInfo.shieldIn : S.meInfo.shield)) || (me && me.sh) || 0);
    if (me.r === 'mouse' && me.rc === 'engineer' && shieldLeft > 0) {
      chips.push(`<span class="chipx shield">🛡 无敌护盾 ${Math.ceil(shieldLeft)}s</span>`);
    }
    if (me.r === 'mouse' && S.room && S.room.phase === 'run' && ((S.room.oil && S.room.oil.final) || S.room.rage)) {
      chips.push(`<span class="chipx void">⏳ 狂暴终局额外生命值失效</span>`);
    }
  }
  const html = chips.join('');
  if (S.fxSig !== html) { S.fxSig = html; $('#fx-row').innerHTML = html; }
}

function renderSpectator() {
  const card = $('#spect-card');
  if (!card) return;
  if (S.room && S.room.testDual && isHost()) { card.classList.add('hidden'); return; }
  const me = myPlayer();
  const info = S.meInfo || {};
  if (!me || !info.spectator) { card.classList.add('hidden'); S.spectDismissed = false; return; }
  if (S.spectDismissed) { card.classList.add('hidden'); return; }
  card.classList.remove('hidden');
  card.classList.remove('collapsed');
  const d = info.death;
  const when = d && d.t ? new Date(d.t).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }) : '';
  const title = $('#spect-title');
  if (title) {
    title.textContent = d
      ? '☠️ 你已被抓 · 进入观战'
      : (S.room && S.room.testMode && isHost() ? '👀 管理员观战' : '👀 你正在观战');
  }
  $('#spect-sub').textContent = d
    ? `被 ${d.by || '猫'} 在 ${when} 抓住 · 当时相距 ${d.d == null ? '?' : d.d}m · 地图红叉就是你被抓的位置，虚线连到猫当时的位置。`
    : (S.room && S.room.testMode && isHost()
      ? '测试局观战：你不在猫鼠名单里，可以查看全场，不参与抓捕、偷油和分钱。'
      : '本局已经开始，你以观战者身份进入；不能参与抓捕/偷油，也不参与分钱。');
  $('#spect-rank').onclick = openRank;
}

function renderRevive() {
  const me = myPlayer();
  const card = $('#revive-card');
  if (!card) return;
  if (!me || !me.rv) { card.classList.add('hidden'); return; }
  card.classList.remove('hidden');
  const cats = S.players.filter((p) => p.r === 'cat' && p.lat != null && p.id !== meId());
  const d = cats.length && me.lat != null ? Math.min(...cats.map((c) => haversine(me.lat, me.lng, c.lat, c.lng))) : Infinity;
  const wait = me.rvl == null ? 0 : me.rvl;
  $('#rv-sub').textContent = `地图上隐身中 · 还有 ${wait} 秒自动原地复活 · 复活后无敌 8 秒，只剩 1 条命`;
}

/* ================= 附近 / 抓捕 ================= */
function distText(me, p) {
  const d = haversine(me.lat, me.lng, p.lat, p.lng);
  return isFinite(d) ? d : Infinity;
}
function mText(d) { return d < 10 ? d.toFixed(1) + 'm' : Math.round(d) + 'm'; }

function nearbySheet(catMode) {
  const me = myPlayer();
  if (!me) return;
  const R = ((S.room && S.room.catchRadius) || 20) * (me.hn > 0 ? 2 : 1);
  const list = S.players
    .filter((p) => p.id !== meId() && p.lat != null)
    .map((p) => ({ ...p, d: distText(me, p) }))
    .sort((a, b) => a.d - b.d);
  const filtered = catMode ? list.filter((p) => p.r === 'mouse') : list;

  const html = `<div class="handle"></div><button class="close" onclick="hideSheet()">✕</button>
    <h3>${catMode ? '可抓捕的老鼠' : '附近的人'}</h3>
    <div class="sh-sub">按距离排序 · 抓捕半径 ${R}m${me.hn > 0 ? `（狩猎本能已翻倍）` : ''} · GPS 有 5–10m 误差，面对面再点更稳</div>
    <div class="list">${filtered.length ? filtered.map((p) => {
      const ok = p.d <= R;
      return `<div class="person">
        <div class="av">${esc(p.e)}</div>
        <div class="nm">${esc(p.n)} ${roleChip(p.r)}</div>
        <div class="mini" style="min-width:66px;text-align:right">${mText(p.d)}${catMode ? (ok ? ' · 可抓' : ' · 太远') : ''}</div>
        ${catMode ? `<button class="btn ${ok ? 'primary' : 'ghost'}" style="padding:8px 14px;font-size:13px" data-catch="${p.id}">${ok ? '抓' : '试抓'}</button>` : ''}
      </div>`;
    }).join('') : '<div class="mini">附近暂时没有可见的人</div>'}
    </div>
    <button class="btn ghost wide" id="near-refresh" style="margin-top:10px">🔄 刷新距离</button>
    <div class="spacer"></div>`;
  showSheet(html);
  $('#near-refresh').addEventListener('click', () => nearbySheet(catMode));
  $$('[data-catch]').forEach((b) => b.addEventListener('click', () => captureSheet(b.dataset.catch)));
}

function captureSheet(target) {
  const id = typeof target === 'string' ? target : target.id;
  const p = S.players.find((x) => x.id === id);
  if (!p) { toast('这个人已经不在房间了', 'bad'); return; }
  const me = myPlayer();
  if (!me) return;
  const R = ((S.room && S.room.catchRadius) || 20) * (me.hn > 0 ? 2 : 1);
  const d = distText(me, p);
  const ok = isFinite(d) && d <= R;
  showSheet(`<div class="handle"></div><button class="close" onclick="hideSheet()">✕</button>
    <h3>抓 ${esc(p.n)}</h3>
    <div class="sh-sub">当前距离 <b>${isFinite(d) ? mText(d) : '未知'}</b> · 抓捕半径 ${R}m${ok ? ' · 在范围内' : isFinite(d) ? ' · 再靠近 ' + (d - R).toFixed(1) + 'm' : ''}</div>
    <div class="row"><button class="btn ghost" id="cap-refresh">重新测距</button>
    <button class="btn primary" id="do-catch">确认抓捕</button></div>
    <div class="hint center">${ok ? `在 ${R} 米范围内，点下去就抓到。` : '距离不够也能点，但会抓空——再靠近几米。'} GPS 有 5–10 米误差，两人贴在一起还失败的话，让房主把半径调大一点。<br>💰 他出局后，身上 ¥${p.pz == null ? 0 : p.pz} 会平分给房间里其他人。</div>
    <div class="spacer"></div>`);
  $('#cap-refresh').addEventListener('click', () => captureSheet(id));
  $('#do-catch').addEventListener('click', async () => {
    try {
      const r = await api('/api/capture', { code: S.code, id: S.me.id, target: id });
      hideSheet();
      if (r.usedLife) {
        toast(`${p.n} 用了额外生命，正在换点复活`, 'bad');
        
      } else {
        toast(`抓到 ${p.n}！他变成猫了`, 'good');
         vibrate(80);
      }
    } catch (e) { toast(e.message + '，抓空了', 'bad'); vibrate(30); }
  });
}

/* ================= 喊话 / 榜单 / 房主 ================= */
async function say(text) {
  try { await api('/api/say', { code: S.code, id: S.me.id, text }); } catch (e) { toast(e.message, 'bad'); }
}

function openRank() {
  const cats = S.players.filter((p) => p.r === 'cat' && !p.spect).sort((a, b) => b.c - a.c);
  const mice = S.players.filter((p) => p.r === 'mouse' && !p.spect);
  const spect = S.players.filter((p) => p.spect);
  const caps = S.captures || [];
  showSheet(`<div class="handle"></div><button class="close" onclick="hideSheet()">✕</button>
    <h3>实时战报</h3><div class="sh-sub">猫按抓捕数，鼠按存活 · 被抓的鼠进入观战，不再变猫</div>
    <div class="sub-title">🐱 猫队</div>
    ${cats.length ? cats.map((p, i) => `<div class="rank"><div class="i">${i + 1}</div><div class="av cat">${roleAvatarP(p)}</div><div class="n">${esc(p.n)}${p.id === meId() ? '（你）' : ''}</div><div class="v">抓 ${p.c} · ¥${p.pz == null ? 0 : p.pz}${p.bn > 0 ? ` + 🎁${p.bn}` : ''}</div></div>`).join('') : '<div class="mini">还没有猫</div>'}
    <div class="sub-title">🐭 场上鼠队（存活 ${mice.length}）</div>
    ${mice.slice(0, 16).map((p) => `<div class="rank"><div class="i">·</div><div class="av mouse">${roleAvatarP(p)}</div><div class="n">${esc(p.n)}${p.id === meId() ? '（你）' : ''}</div><div class="v">${p.on ? '存活' : '离线'} · ¥${p.pz == null ? 0 : p.pz}${p.bn > 0 ? ` + 🎁${p.bn}` : ''}</div></div>`).join('') || '<div class="mini">鼠已全部落网</div>'}
    <div class="sub-title">☠️ 公开抓捕名单（${caps.length}）</div>
    ${caps.length ? caps.slice().reverse().slice(0, 14).map((c) => `<div class="rank"><div class="i">☠️</div><div class="n">${esc(c.n)} 被抓</div><div class="v">${esc(c.by)} · ${c.d}m</div></div>`).join('') : '<div class="mini">还没有鼠被抓</div>'}
    ${spect.length ? `<div class="hint" style="margin-top:8px">观众 ${spect.length} 人：${spect.map((p) => esc(p.n)).join('、')}。他们可以继续看对局，但本局不能再参与。</div>` : ''}
    <div class="spacer"></div>`);
}

function maybeAutoGameGuide() {
  const r = S.room;
  if (!r || r.phase !== 'hide' || S.screen !== 'game') return;
  if (S.lastAutoGuideRound === r.roundStartedAt) return;
  S.lastAutoGuideRound = r.roundStartedAt;
  const sh = document.querySelector('#sheet');
  if (sh && !sh.classList.contains('hidden')) return;
  setTimeout(() => {
    const sh2 = document.querySelector('#sheet');
    if (S.screen === 'game' && (!sh2 || sh2.classList.contains('hidden'))) openGameGuide(false);
  }, 180);
}

function itemQuickHTML() {
  return `
    <div class="gg-items">
      <div class="gg-item item-cloak">
        <div class="gg-item-head"><span class="ggi-ic"><img src="/assets/item-cloak.webp" alt=""></span><span class="ggi-name">隐身斗篷</span><span class="ggi-role">猫 / 鼠</span></div>
        <div class="ggi-stats"><span><b>8 / 10 秒</b>隐身</span><span><b>鼠 2 次</b>可存 2 个</span><span><b>猫 3 次</b></span></div>
        <div class="ggi-text">捡到后直接出现在下方道具行，手动使用；隐身期间不出现在敌对方地图。</div>
      </div>
      <div class="gg-item item-life">
        <div class="gg-item-head"><span class="ggi-ic"><img src="/assets/item-life.webp" alt=""></span><span class="ggi-name">额外生命</span><span class="ggi-role">仅鼠</span></div>
        <div class="ggi-stats"><span><b>拾取 +1 命</b>自动装备</span><span><b>最多 2 条</b>狂暴失效</span></div>
        <div class="ggi-text">全图唯一：前期只刷 1 个、中后期只补 1 个；前期没捡进入中后期会消失。整局最多只能被捡 1 次，鼠王和工程鼠不刷生命；拾取后不加进背包。</div>
      </div>
      <div class="gg-item item-hunt">
        <div class="gg-item-head"><span class="ggi-ic"><img src="/assets/item-hunt.webp" alt=""></span><span class="ggi-name">狩猎本能</span><span class="ggi-role">仅猫</span></div>
        <div class="ggi-stats"><span><b>15 / 20 秒</b>持续</span><span><b>20 → 40 米</b>抓捕</span></div>
        <div class="ggi-text">追近鼠再开；使用期间抓捕冷却固定 2 秒，猫可反复捡、无限用。</div>
      </div>
    </div>`;
}

function openGameGuide(manual, focus) {
  const isSpec = !!(S.meInfo && S.meInfo.spectator);
  showSheet(`<div class="handle"></div><button class="close" onclick="hideSheet()">✕</button>
    <div class="gg-hero">
      <div class="gg-kicker">开局前规则讲解</div>
      <div class="gg-title">黄油 / 狂暴 / 技能</div>
      <div class="gg-sub">${manual ? '随时可看 · 一页看完' : '本局开始 · 花 30 秒看完再出发'} · ${isSpec ? '你当前是观战者' : '你当前参战'}</div>
      <div class="gg-pills"><span>🧈 20m 偷油</span><span>🎁 25m 拾取</span><span>🐭 终场至少 1 只存活</span></div>
    </div>

    <section class="gg-sec">
      <div class="gg-stitle"><span class="gg-no">01</span><div class="gg-sh"><b>流程与胜负</b><small>先躲，再跑；猫抓光，鼠偷满</small></div></div>
      <div class="gg-line"><b>准备阶段</b><span>鼠先散开，倒计时结束前不能偷黄油。</span></div>
      <div class="gg-line"><b>进行阶段</b><span>猫抓鼠、鼠偷油；被抓立即进观战，不能复活。</span></div>
      <div class="gg-facts">
        <div class="gg-fact"><b>猫胜</b><span>抓完所有鼠，或终场油量没达标</span></div>
        <div class="gg-fact"><b>鼠胜</b><span>偷满油量，且终场至少 1 只鼠存活</span></div>
      </div>
      <div class="gg-note">🐱 猫抓捕冷却：普通 6 秒；狂暴终局缩短到 2 秒。没有大门逃脱。</div>
    </section>

    <section class="gg-sec">
      <div class="gg-stitle"><span class="gg-no">02</span><div class="gg-sh"><b>偷黄油 / 狂暴终局</b><small>靠近就偷，偷满就狂暴</small></div></div>
      <div class="gg-facts">
        <div class="gg-fact"><b>25 米</b><span>点一次自动持续偷；再点一次停止</span></div>
        <div class="gg-fact"><b>2.6 倍</b><span>多鼠同块协同上限，不按人头翻倍</span></div>
        <div class="gg-fact"><b>5–10 分钟</b><span>提前偷满：5 分钟 + 触发时剩余分钟 ÷4</span></div>
        <div class="gg-fact"><b>+10 米</b><span>狂暴期猫抓捕半径；抓捕无冷却</span></div>
      </div>
      <div class="gg-note">🧈 黄油只铺在步道/路边；走出 25 米界面自动收起，回到范围继续，不用重新点。终场判定必须同时满足“油量达标 + 至少 1 只鼠存活”。</div>
    </section>

    <section class="gg-sec" id="gg-items-sec">
      <div class="gg-stitle"><span class="gg-no">03</span><div class="gg-sh"><b>道具速览</b><small>25 米自动拾取，直接出现在下方道具行</small></div><span class="gg-badge">本局重点</span></div>
      <div class="gg-itembar">🎁 个人独立刷新 · 地图最多同时 3 个 · 任意两个至少相距 200 米 · 刷新距离管理员可调</div>
      ${itemQuickHTML()}
    </section>

    <section class="gg-sec">
      <div class="gg-stitle"><span class="gg-no">04</span><div class="gg-sh"><b>角色图鉴</b><small>猫 5 种 / 鼠 6 种，开局前先认清对手</small></div></div>
      <div class="gg-roles">
        <div class="gg-role-cap cat">🐱 猫阵营 · 5 种</div>
        <div class="gg-role-grid">${ROLE_UI.cat.map((x) => `<div class="gg-role-card cat"><img src="/assets/roles/${x.code}.webp" alt="${x.name}" loading="lazy"><div><b>${x.icon} ${x.name}</b><span>${ROLE_GUIDE_DESC[x.code] || x.tag}</span></div></div>`).join('')}</div>
        <div class="gg-role-cap mouse">🐭 鼠阵营 · 6 种</div>
        <div class="gg-role-grid">${ROLE_UI.mouse.map((x) => `<div class="gg-role-card mouse"><img src="/assets/roles/${x.code}.webp" alt="${x.name}" loading="lazy"><div><b>${x.icon} ${x.name}</b><span>${ROLE_GUIDE_DESC[x.code] || x.tag}</span></div></div>`).join('')}</div>
      </div>
    </section>

    <section class="gg-sec">
      <div class="gg-stitle"><span class="gg-no">05</span><div class="gg-sh"><b>角色技能</b><small>猫有分身，鼠有逃生</small></div></div>
      <div class="gg-items">
        <div class="gg-item item-cat">
          <div class="gg-item-head"><span class="ggi-ic emoji">🐱</span><span class="ggi-name">猫 · 假分身</span><span class="ggi-role">追最近鼠</span></div>
          <div class="ggi-stats"><span><b>20 / 25 秒</b>持续</span><span><b>14 米</b>抢光奶酪</span><span><b>3 次</b>耗 1 条命</span></div>
          <div class="ggi-text">同名假猫不淘汰鼠；分身结束后才冷却：前期 60 / 中后期 50 / 狂暴 20 秒。</div>
        </div>
        <div class="gg-item item-mouse">
          <div class="gg-item-head"><span class="ggi-ic emoji">🐭</span><span class="ggi-name">鼠 · 逃生本能</span><span class="ggi-role">吃满奶酪解锁</span></div>
          <div class="ggi-stats"><span><b>6 / 5 块</b>门槛</span><span><b>5 / 6 跳</b>持续</span><span><b>55 / 45 秒</b>冷却</span></div>
          <div class="ggi-text">发动时消耗当前阶段全部奶酪，自动乱跳并避开猫 22 米，跳完再进冷却。</div>
        </div>
      </div>
    </section>

    <section class="gg-sec">
      <div class="gg-stitle"><span class="gg-no">06</span><div class="gg-sh"><b>结算</b><small>奖池按分数占比</small></div></div>
      <div class="gg-facts">
        <div class="gg-fact"><b>猫队 22/84</b><span>鼠队 62/84</span></div>
        <div class="gg-fact"><b>活鼠 46/62</b><span>出局鼠 16/62</span></div>
      </div>
      <div class="gg-note">📊 评分 = 基础 20 + 表现分 × 角色权重 + 胜方加成 30；基础 20 不参与权重。猫：梦魇 ×1.50 ＞ 破坏 ×1.35 ＞ 陷阱 ×1.20 ＞ 激光 ×1.10 ＞ 分身 ×1.00。鼠：工程 ×1.50 ＞ 拳击 ×1.35 ＞ 玩具 ×1.20 ＞ 鼠王 ×1.10 ＞ 小白 ×1.05 ＞ 胆小 ×1.00。</div>
      <div class="gg-note">猫每抓 1 只 +10 分、不封顶；奖金按总分占比分配（你的分 ÷ 全场分 × 奖池），嘉宾照常玩但不参与分钱。</div>
    </section>

    <div class="row" style="margin-top:12px"><button class="btn primary" id="gg-ok">知道了，开始</button></div>
    <div class="hint">房主可在准备阶段选“观战”：不占猫鼠人数、不参与抓捕和分钱；开局后房主不能退出，但可以观战。</div>
    <div class="spacer"></div>`);
  $('#gg-ok') && $('#gg-ok').addEventListener('click', hideSheet);
  if (focus === 'items') setTimeout(() => {
    const sec = $('#gg-items-sec');
    if (sec && sec.scrollIntoView) sec.scrollIntoView({ block: 'start', behavior: 'smooth' });
  }, 120);
}

function openItemHelp() {
  const stage = (S.room && S.room.itemStage === 'late') ? '中后期' : '前期';
  const mine = (S.items || []).length;
  showSheet(`<div class="handle"></div><button class="close" onclick="hideSheet()">✕</button>
    <h3>🎁 我的道具</h3>
    <div class="sh-sub">${stage} · 口袋 ${mine} 个 · 25 米内自动拾取 · 隐身/狩猎直接在下方道具行手动使用</div>
    <div class="gg-itembar">💡 额外生命拾取即装备；同种道具地图上最多显示 3 个，个人独立刷新</div>
    ${itemQuickHTML()}
    <div class="row" style="margin-top:12px"><button class="btn ghost" id="ih-guide">📜 查看完整开局规则</button><button class="btn primary" id="ih-ok">知道了</button></div>
    <div class="spacer"></div>`);
  $('#ih-ok') && $('#ih-ok').addEventListener('click', hideSheet);
  $('#ih-guide') && $('#ih-guide').addEventListener('click', () => openGameGuide(true, 'items'));
}

function openExtendPanel() {
  if (!isHost()) { toast('只有房主能加时', 'bad'); return; }
  if (!S.room || S.room.phase !== 'run') { toast('游戏开始后才能加时', 'bad'); return; }
  showSheet(`<div class="handle"></div><button class="close" onclick="hideSheet()">✕</button>
    <h3>⏱ 加时多久</h3><div class="sh-sub">选择常用时长，或直接输入分钟数（1–240）</div>
    <div style="display:flex;gap:6px;margin-top:4px">
      ${[5,10,15,20,30].map((m) => `<button class="btn ghost" data-ext="${m}" style="flex:1;min-width:0;padding:10px 2px;font-size:12px;white-space:nowrap">${m}分钟</button>`).join('')}
    </div>
    <div class="counter" style="justify-content:center;margin:16px 0 6px">
      <input class="numinput" id="ext-min" type="number" inputmode="numeric" min="1" max="240" step="1" value="10">
      <span style="color:#6d3f24;font-size:13px;font-weight:800">分钟</span>
    </div>
    <div class="row" style="margin-top:14px"><button class="btn ghost" id="ext-cancel">取消</button><button class="btn primary" id="ext-ok">确认加时</button></div>
    <div class="spacer"></div>`);
  $$('[data-ext]').forEach((b) => b.addEventListener('click', () => { $('#ext-min').value = b.dataset.ext; }));
  $('#ext-cancel') && $('#ext-cancel').addEventListener('click', hideSheet);
  $('#ext-ok') && $('#ext-ok').addEventListener('click', async () => {
    const min = Math.max(1, Math.min(240, Math.round(Number($('#ext-min').value) || 0)));
    if (!min) return toast('请输入加时分钟数', 'bad');
    if (!(await askConfirm('确认加时', `本局将延长 ${min} 分钟，所有玩家都会看到加时提示。`, '确认加时'))) return;
    try {
      await api('/api/extend', { code: S.code, id: S.me.id, minutes: min });
      toast(`已加时 ${min} 分钟`, 'good');
      hideSheet();
    } catch (e) { toast(e.message, 'bad'); }
  });
}

function openHostPanel() {
  if (!isHost()) { toast('只有房主能打开控制台', 'bad'); return; }
  const r = S.room;
  const warned = S.players.filter((p) => p.id !== r.hostId && (p.wn || 0) > 0);
  const latest = {};
  (S.notices || []).forEach((n) => { if (n && n.pid) latest[n.pid] = n; });
  showSheet(`<div class="handle"></div><button class="close" onclick="hideSheet()">✕</button>
    <h3>房主控制台${r.phase === 'lobby' ? ' · 准备阶段' : ''}</h3><div class="sh-sub">房间 ${r.code} · 在线 ${r.online}/${r.total}</div>
    <div class="statgrid" style="grid-template-columns:repeat(3,1fr)">
      ${r.phase === 'lobby'
        ? `<div class="stat"><div class="n">${S.players.length}</div><div class="k">房间人数</div></div>
           <div class="stat"><div class="n">${r.online}</div><div class="k">在线</div></div>
           <div class="stat mouse"><div class="n">${r.pot || 0}</div><div class="k">奖池 / 元</div></div>`
        : `<div class="stat cat"><div class="n">${r.cats}</div><div class="k">猫</div></div>
           <div class="stat mouse"><div class="n">${r.mice}</div><div class="k">鼠</div></div>
           <div class="stat"><div class="n">${fmt(Math.max(0, S.remaining))}</div><div class="k">剩余</div></div>`}
    </div>
    ${r.phase === 'lobby'
      ? '<div class="hint">准备阶段：可在下方直接移出成员、把成员设为嘉宾；嘉宾照常交入场费、资金留在奖池，但不参与本局分钱。</div>'
      : '<div class="row"><button class="btn ghost" id="h-ext">⏱ 选择加时</button><button class="btn ghost" id="h-end">🏁 结束本局</button></div>'}
    <div class="sub-title">全部成员（${S.players.length} 人 · 准备阶段也可移出 · 嘉宾照常交 ¥${r.prize} 入场费、不参与分钱）</div>
    <div class="notice-list">
      ${S.players.map((p) => `<div class="notice">
        <div class="nt-main"><b>${esc(p.n)}</b><span style="display:block">${roleName(p.r)} · ${p.spect ? '已出局' : (p.on ? '在线' : '离线')}${p.gst ? ' · 嘉宾' : ''} · ¥${p.pz == null ? 0 : p.pz}</span></div>
        ${p.id === r.hostId ? '<span class="chip pending">房主</span>' : `<button class="btn ghost" data-guestall="${esc(p.id)}">${p.gst ? '取消嘉宾' : '设为嘉宾'}</button><button class="btn ghost" data-kickall="${esc(p.id)}">移出</button>`}
      </div>`).join('')}
    </div>
    <div id="h-admin-extra">
    <div class="sub-title">⚠️ 离线 / 定位警告${warned.length ? `（${warned.length} 人）` : ''}</div>
    <div class="notice-list">
      ${warned.length ? warned.map((p) => {
        const n = latest[p.id];
        return `<div class="notice ${p.wn >= 3 ? 'critical' : ''}">
          <div class="nt-main"><b>${esc(p.n)}</b><span style="display:block">${p.on ? '在线' : '已离线'} · 已警告 ${p.wn}/3 次</span><span style="display:block">${n ? esc(n.text) : ''}</span></div>
          <button class="btn ghost" data-kicknot="${esc(p.id)}">移出</button>
        </div>`;
      }).join('') : '<div class="mini">暂时没有被警告的人。玩家退出重进位置偏移超过 30 米、反复关闭定位时会记录在这里。</div>'}
    </div>
    <div class="hint">中途加入已改为观战：游戏开始后新加入的人只能观战，不参与抓捕/偷油/分钱；已经在局中的普通玩家不能中途退出，被抓后自动观战。警告满 3 次不会自动踢人，由房主在这里确认后移出。</div>
    </div>
    <div class="spacer"></div>`);
  $$('[data-kickall]').forEach((b) => b.addEventListener('click', async () => {
    const p = S.players.find((x) => x.id === b.dataset.kickall);
    if (!p) return;
    if (!(await askConfirm('移出玩家', `确定把 ${p.n} 移出本局？该玩家角色会被释放，已交的奖金回到奖池。`, '确认移出', true))) return;
    try { await api('/api/kick', { code: S.code, id: S.me.id, target: p.id }); toast('已移出', 'good'); hideSheet(); } catch (e) { toast(e.message, 'bad'); }
  }));
  $$('[data-guestall]').forEach((b) => b.addEventListener('click', async () => {
    const p = S.players.find((x) => x.id === b.dataset.guestall);
    if (!p) return;
    const make = !p.gst;
    if (!(await askConfirm(make ? '设为嘉宾' : '取消嘉宾',
      make ? `确定把 ${p.n} 设为嘉宾？嘉宾照常交 ¥${S.room.prize} 入场费，资金留在奖池，但本局不参与分钱，奖金分给其他玩家。` : `确定取消 ${p.n} 的嘉宾身份？取消后重新参与本局分钱。`,
      make ? '设为嘉宾' : '取消', false))) return;
    try {
      await api('/api/guest', { code: S.code, id: S.me.id, target: p.id, guest: make });
      toast(make ? `${p.n} 已设为嘉宾` : `${p.n} 已取消嘉宾`, 'good');
      hideSheet();
      setTimeout(() => { if (S.room && S.room.phase !== 'ended') openHostPanel(); }, 350);
    } catch (e) { toast(e.message, 'bad'); }
  }));
  $$('[data-kicknot]').forEach((b) => b.addEventListener('click', async () => {
    const p = S.players.find((x) => x.id === b.dataset.kicknot);
    if (!p) return;
    if (!(await askConfirm('移出玩家', `确定把 ${p.n} 移出本局？该玩家角色会被释放，重新加入需要重新进入房间。`, '确认移出', true))) return;
    try { await api('/api/kick', { code: S.code, id: S.me.id, target: p.id }); toast('已移出', 'good'); hideSheet(); } catch (e) { toast(e.message, 'bad'); }
  }));
  $('#h-ext') && $('#h-ext').addEventListener('click', openExtendPanel);
  $('#h-end') && $('#h-end').addEventListener('click', async () => {
    if (!(await askConfirm('结束本局', '结束后会立即公布胜负，所有人进入结算页，且本局不能继续。请确认不是误触。', '确认结束', true))) return;
    try { await api('/api/end', { code: S.code, id: S.me.id }); hideSheet(); } catch (e) { toast(e.message, 'bad'); }
  });
}

async function openHostKick(pid) {
  if (!isHost()) return;
  const p = S.players.find((x) => x.id === pid);
  if (!p) return;
  if (p.id === meId()) return toast('不能移出自己', 'bad');
  if (p.id === (S.room && S.room.hostId)) return toast('不能移出房主', 'bad');
  if (!(await askConfirm('移出玩家', `长按移出：确定把 ${p.n} 移出本局？该玩家角色会被释放，已交的奖金回到奖池。`, '确认移出', true))) return;
  try {
    await api('/api/kick', { code: S.code, id: S.me.id, target: p.id });
    toast(`已移出 ${p.n}`, 'good');
  } catch (e) { toast(e.message, 'bad'); }
}

/* ================= 结算 ================= */
function showEnd() {
  if (S.screen === 'end') return;
  // 结算页没有独立历史时补一条，保证手机返回键至少能退回大厅，不会直接把页面退出。
  if (!S.navDepth) {
    try { history.pushState({ cmScreen: 'end', cmLayer: 0, cmEndGuard: 1 }, '', location.href); S.navDepth = 1; } catch (e) {}
  }
  S.screen = 'end';
  const pb = document.getElementById('persp-bar');
  if (pb) pb.remove();
  ['home', 'lobby', 'game'].forEach((s) => $('#scr-' + s).classList.add('hidden'));
  const el = $('#scr-end');
  el.classList.remove('hidden');
  const winner = S.room.winner || 'mouse';
  const scores = (S.room.scores || []).slice().sort((a, b) => b.total - a.total);
  const scoreMap = new Map(scores.map((s) => [s.id, s]));
  const cats = S.players.filter((p) => p.r === 'cat' && !p.spect)
    .sort((a, b) => (scoreMap.get(b.id)?.total || 0) - (scoreMap.get(a.id)?.total || 0) || b.c - a.c);
  const mice = S.players.filter((p) => p.r === 'mouse' && !p.spect)
    .sort((a, b) => (scoreMap.get(b.id)?.total || 0) - (scoreMap.get(a.id)?.total || 0));
  const oil = S.room.oil || {};
  const endReason = S.room.winReason === 'final'
    ? `偷满 ${oil.threshold || 0} 块油，终场还有 ${mice.length} 只鼠存活，鼠队胜利`
    : S.room.winReason === 'oil-unmet'
      ? `终场油量未达标（${oil.barrelsDone || 0}/${oil.threshold || 0} 块），猫队胜利`
      : S.room.winReason === 'all-caught'
        ? '场上老鼠全部被抓，进入观战'
        : `时间到，还有 ${mice.length} 只老鼠活到最后，鼠队胜利`;

  el.innerHTML = `<div class="end-top">
      <button class="end-back" id="e-lobby" type="button">‹ 返回大厅</button>
      <span class="end-top-t">本局结算</span>
    </div>
    <div class="end-hero">
      <div class="t">GAME OVER</div>
      <div class="w ${winner}"><img class="end-win-img" src="/assets/avatar-${winner}.webp" alt="${winner === 'cat' ? '猫' : '鼠'}" decoding="async">${winner === 'cat' ? '猫队胜利' : '鼠队胜利'}</div>
      <div class="t">${endReason}</div>
    </div>
    <div class="card">
      <div class="sub-title" style="margin-top:0">⭐ 玩家评分 <span class="mini">本局 ${S.room.itemTotal || 0} 个道具 · 使用 ${S.room.itemUsed || 0} 次</span></div>
      ${scores.length ? scores.slice(0, 10).map((s, i) => rankRow({
        i: i + 1,
        av: roleAvatar(s.role, s.rc),
        name: s.name,
        me: isMine(s),
        chip: roleChip(s.role),
        sub: `<span class="rk-role">${esc(ROLE_NAMES[s.rc] || '')}</span>${s.detail ? `<span class="rk-detail">${esc(s.detail)}</span>` : ''}`,
        value: `<span class="rk-big">${s.total}</span><small>分</small>`,
        big: true
      })).join('') : '<div class="mini">本局还没有评分</div>'}
      <div class="hint" style="margin-top:8px">v4 评分 = 基础 20 +（生存/抓捕 + 躲避 + 道具 + 奶酪 + 偷油/守油 + 终局 + 奖励 - 警告）× 角色权重 + 胜方加成 30。猫：梦魇 ×1.50 ＞ 破坏 ×1.35 ＞ 陷阱 ×1.20 ＞ 激光 ×1.10 ＞ 分身 ×1.00；鼠：工程 ×1.50 ＞ 拳击 ×1.35 ＞ 玩具 ×1.20 ＞ 鼠王 ×1.10 ＞ 小白 ×1.05 ＞ 胆小 ×1.00。完整明细见导出的 Excel「评分」表。</div>
    </div>
    <div class="card">
      <div class="sub-title" style="margin-top:0">💰 奖金结算 · 奖池 ¥${S.room.prizePool || S.room.pot || 0}</div>
      ${S.players.slice().sort((a, b) => (b.pz || 0) - (a.pz || 0)).slice(0, 8).map((p, i) => rankRow({
        i: i + 1,
        av: rankAvOf(p),
        name: p.n,
        me: isMine(p),
        chip: rankChipOf(p),
        sub: `${esc(rankRoleText(p) || '玩家')}${p.pct != null ? ` · 占比 ${p.pct}%` : ''}`,
        value: `¥${(p.pz || 0).toFixed(2)}`
      })).join('')}
      <div class="hint" style="margin-top:8px">分钱规则：奖池 ÷ 全场总分 × 你自己的总分 = 你的奖金。分数里的生存/抓捕/道具/偷油都由系统实时统计，谁分数高谁拿得多，不再乘任何系数；嘉宾和观战不参与分钱。</div>
    </div>
    <div class="card">
      <div class="sub-title" style="margin-top:0">猫队战绩</div>
      ${cats.map((p, i) => rankRow({
        i: i + 1,
        av: rankAvOf(p),
        name: p.n,
        me: isMine(p),
        chip: '<span class="chip cat">猫</span>',
        sub: `${esc(ROLE_NAMES[roleCodeOf(p)] || '猫')} · 抓到 ${p.c || 0} 只`,
        value: `¥${(p.pz || 0) + (p.bn || 0)}`
      })).join('') || '<div class="mini">无</div>'}
    </div>
    <div class="card">
      <div class="sub-title" style="margin-top:0">鼠队战绩</div>
      ${mice.map((p, i) => rankRow({
        i: i + 1,
        av: rankAvOf(p),
        name: p.n,
        me: isMine(p),
        chip: '<span class="chip mouse">鼠</span>',
        sub: `${esc(ROLE_NAMES[roleCodeOf(p)] || '鼠')} · ${p.ch || 0} 块奶酪 · 剩 ${p.lv || 0} 命`,
        value: `¥${(p.pz || 0) + (p.bn || 0)}`
      })).join('') || '<div class="mini">无</div>'}
    </div>
    ${adminToken() ? `<button class="btn ghost wide" id="e-export" style="margin-top:8px">📊 导出 Excel 战绩（管理员）</button>` : ''}
    <div class="row" style="margin-top:6px">
      <button class="btn ghost" id="e-home">返回首页</button>
      ${isHost() ? '<button class="btn ghost" id="e-again">再来一局</button>' : ''}
    </div>
    <div class="hint center" style="margin-top:14px">截图留念 · 退出页面后位置不再共享</div>`;

  $('#e-export') && $('#e-export').addEventListener('click', async () => {
    const token = adminToken();
    if (!token) return toast('只有管理员可以导出 Excel', 'bad');
    const d = new Date();
    const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const fallback = `猫鼠游戏-${S.code}-${day}`;
    let name = await askInput('给战绩起个名字', '这个名字会作为 Excel 文件名，也写在汇总页里，方便以后查。', '例如：11月25日猫鼠大战', fallback, 40);
    if (name == null) return;
    name = String(name).trim().replace(/[\\/:*?"<>|]/g, '_').replace(/\.xlsx$/i, '').slice(0, 40) || fallback;
    const url = `/api/export/xlsx?code=${encodeURIComponent(S.code)}&adminToken=${encodeURIComponent(token)}&name=${encodeURIComponent(name)}`;
    const a = document.createElement('a');
    a.href = url; a.download = `${name}.xlsx`;
    document.body.appendChild(a); a.click(); a.remove();
    toast('正在导出 Excel，请稍候', 'good');
  });
  $('#e-lobby').addEventListener('click', () => {
    // 结算 -> 大厅：保留房间和实时连接，房主可直接再来一局，其他人等房主重开。
    S.stayLobby = true;
    go('lobby');
  });
  $('#e-home').addEventListener('click', () => exitRoomToHome('已返回首页'));
  $('#e-again') && $('#e-again').addEventListener('click', async () => {
    try {
      await api('/api/reset', { code: S.code, id: S.me.id });
      toast('已回到大厅，可以重新开局', 'good');
      go('lobby');
    } catch (e) { toast(e.message, 'bad'); }
  });
}

/* 结算/大厅回首页：先离开服务器房间，并锁住结算自动弹回，避免首页又闪回结算页 */
async function exitRoomToHome(msg) {
  if (S.exitingRoom) return;
  S.exitingRoom = true;
  S.endDismissed = true;
  const oldMe = S.me, oldCode = S.code;
  if (S.es) { try { S.es.close(); } catch (e) {} S.es = null; }
  S.stayLobby = false;
  S.chatInited = false;
  store.clear();
  S.me = null; S.room = null; S.code = null;
  go('home');
  if (oldMe && oldCode) {
    try { await api('/api/leave', { code: oldCode, id: oldMe.id }); } catch (e) {}
  }
  refreshMyRoom();
  if (msg) toast(msg, 'good');
  S.exitingRoom = false;
}

/* ================= 面板控制 ================= */
let sheetOpen = false;
function pushLayer(kind) {
  S.layerStack.push(kind);
  try { history.pushState({ cmLayer: S.layerStack.length, cmScreen: S.screen }, '', location.href); } catch (e) {}
}
function showSheet(html) {
  const wasOpen = sheetOpen;
  $('#sheet').innerHTML = html;
  $('#sheet').classList.remove('hidden');
  $('#mask').classList.remove('hidden');
  sheetOpen = true;
  if (!wasOpen) pushLayer('sheet');
}
function hideSheetNow() {
  $('#sheet').classList.add('hidden');
  sheetOpen = false;
  if ($('#ask-modal').classList.contains('hidden')) $('#mask').classList.add('hidden');
}
function hideSheet() {
  // 手机返回键 / 右上角关闭：先退掉这一层历史，再关闭弹层，避免直接退出 App 或浏览器
  if (!sheetOpen) return hideSheetNow();
  if (S.layerStack[S.layerStack.length - 1] !== 'sheet') return hideSheetNow();
  S.layerBackPending = true;
  try { history.back(); } catch (e) { S.layerStack.pop(); hideSheetNow(); S.layerBackPending = false; return; }
  setTimeout(() => {
    if (S.layerBackPending && S.layerStack[S.layerStack.length - 1] === 'sheet') {
      S.layerStack.pop(); hideSheetNow(); S.layerBackPending = false;
    }
  }, 350);
}
function showModal(html) {
  const wasOpen = !$('#ask-modal').classList.contains('hidden');
  $('#ask-modal').innerHTML = html;
  $('#ask-modal').classList.remove('hidden');
  $('#mask').classList.remove('hidden');
  if (!wasOpen) pushLayer('modal');
}
function hideModalNow() {
  $('#ask-modal').classList.add('hidden');
  if (!sheetOpen) $('#mask').classList.add('hidden');
}
function hideModal() {
  if ($('#ask-modal').classList.contains('hidden')) return hideModalNow();
  if (S.layerStack[S.layerStack.length - 1] !== 'modal') return hideModalNow();
  S.layerBackPending = true;
  try { history.back(); } catch (e) { S.layerStack.pop(); hideModalNow(); S.layerBackPending = false; return; }
  setTimeout(() => {
    if (S.layerBackPending && S.layerStack[S.layerStack.length - 1] === 'modal') {
      S.layerStack.pop(); hideModalNow(); S.layerBackPending = false;
    }
  }, 350);
}
let modalResolve = null;
function dlgClose(val) {
  const r = modalResolve;
  modalResolve = null;
  hideModal();
  if (r) r(val);
}
window.addEventListener('popstate', (ev) => {
  S.layerBackPending = false;

  // 回首页时正在清理屏幕历史，忽略这批 popstate。
  if (S.navReset) {
    S.navReset = Math.max(0, S.navReset - 1);
    return;
  }

  // 弹层优先：先退弹层，再退屏幕。
  if (S.layerStack.length) {
    const kind = S.layerStack.pop();
    if (kind === 'modal') {
      const r = modalResolve;
      modalResolve = null;
      $('#ask-modal').classList.add('hidden');
      if (!sheetOpen) $('#mask').classList.add('hidden');
      if (r) r(null);
      return;
    }
    hideSheetNow();
    return;
  }

  // 由 go('lobby') 主动发起的回退，不再重复确认。
  if (S.allowScreenBack) {
    const target = S.allowScreenBack;
    S.allowScreenBack = null;
    S.screen = target;
    renderScreen(target);
    return;
  }

  const current = S.screen;
  // 首页不拦截：交给系统/浏览器返回，才会真正退出 App。
  if (!current || current === 'home') return;

  // 浏览器已经退掉一条屏幕历史；同步内部深度。
  S.navDepth = Math.max(0, (S.navDepth || 0) - 1);

  // 选点/圈界中按返回：直接收起编辑状态并回大厅，不再弹确认框吃掉第二次返回。
  if (S.oilPick) closeOilPicker(false);
  if (S.boundaryEdit) closeBoundaryEditor(false);

  // 游戏/结算 -> 大厅：历史已经退到大厅这一层，直接渲染大厅，绝不再次 history.back()。
  if (current === 'game' || current === 'end') {
    S.stayLobby = true;
    S.screen = 'lobby';
    renderScreen('lobby');
    toast('已返回房间大厅', 'good');
    return;
  }

  // 结算后从房间再退一次：离开结算流程并真正退出房间，不能又被状态拉回结算。
  if (S.room && S.room.phase === 'ended') {
    S.endDismissed = true;
    exitRoomToHome('已退出本局，返回首页');
    return;
  }
  // 普通大厅 -> 首页：不确认，直接回首页；首页再按返回才退出 App。
  S.screen = 'home';
  renderScreen('home');
});
function askConfirm(title, text, okText, danger) {
  return new Promise((resolve) => {
    modalResolve = resolve;
    showModal(`<div class="dlg-ico ${danger ? '' : 'gold'}">${danger ? '!' : '?'}</div>
      <h3>${esc(title)}</h3>
      <p>${esc(text)}</p>
      <div class="row">
        <button class="btn ghost" id="dlg-no">取消</button>
        <button class="btn ghost" id="dlg-yes">${esc(okText || '确定')}</button>
      </div>`);
    $('#dlg-no').addEventListener('click', () => dlgClose(false));
    $('#dlg-yes').addEventListener('click', () => dlgClose(true));
  });
}
function askInput(title, text, placeholder, value, maxLen) {
  return new Promise((resolve) => {
    modalResolve = resolve;
    showModal(`<div class="dlg-ico gold">✎</div>
      <h3>${esc(title)}</h3>
      <p>${esc(text)}</p>
      <input class="txt" id="dlg-input" maxlength="${Number(maxLen) || 14}" placeholder="${esc(placeholder || '')}" value="${esc(value || '')}" style="margin-bottom:14px" />
      <div class="row">
        <button class="btn ghost" id="dlg-no">取消</button>
        <button class="btn ghost" id="dlg-yes">发送</button>
      </div>`);
    const input = $('#dlg-input');
    setTimeout(() => { try { input.focus(); } catch (e) {} }, 120);
    $('#dlg-no').addEventListener('click', () => dlgClose(null));
    $('#dlg-yes').addEventListener('click', () => dlgClose(input.value.trim()));
  });
}
window.hideSheet = hideSheet;
$('#mask').addEventListener('click', () => {
  if (!$('#ask-modal').classList.contains('hidden')) { dlgClose(false); return; }
  hideSheet();
});

/* ================= 唤醒锁 ================= */
async function requestWakeLock() {
  try {
    if ('wakeLock' in navigator && !S.wakeLock) {
      S.wakeLock = await navigator.wakeLock.request('screen');
      S.wakeLock.addEventListener('release', () => { S.wakeLock = null; });
    }
  } catch (e) {}
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') {
    requestWakeLock();
    if (S.me && S.code) {
      calibrateGPS();
      maybeSendPos(true);
      if (!S.es) openStream();
      api('/api/state', { code: S.code, id: S.me.id }).then((d) => applyState(d.state)).catch(() => {});
    }
  }
});
window.addEventListener('beforeunload', (e) => {
  if (S.room && (S.room.phase === 'run' || S.room.phase === 'hide')) {
    e.preventDefault();
    e.returnValue = '游戏进行中，退出会断开连接（2 分半没回来会按被抓处理）。确定离开？';
    return e.returnValue;
  }
});

/* ================= 首页交互 ================= */
checkEnv();
startWatch();
loadInfo();
renderQR();
/* 依赖脚本使用 defer 加载，页面解析完再补一次二维码 */
document.addEventListener('DOMContentLoaded', renderQR);
/* 讲解卡展开/收起时同步按钮文案，避免打开后仍写着“点击展开” */
document.addEventListener('toggle', (e) => {
  const d = e.target;
  if (!d || !d.matches || !d.matches('details.guidebox')) return;
  const tag = d.querySelector('.g-tag');
  if (tag) tag.textContent = d.open ? '点击收起' : '点击展开';
}, true);

refreshAdminInbox(true);
setInterval(() => refreshAdminInbox(true), 60000);
ACCOUNT.ready = bootAccount().then((a) => {
  paintAdminCard();
  // 只有在没有已恢复身份时才在首页弹“先改真实姓名”。
  // 恢复房间时 S.me 已存在，弹窗会盖住刚恢复的游戏页；此时让玩家在游戏内点改名即可，
  // 建房/进房入口仍然会走 ensureRealName 门槛。
  if (a && a.needName && !S.me) setTimeout(() => { ensureRealName(); }, 500);
  return a;
});
ACCOUNT.ready.then(() => refreshMyRoom());

function adminToken() {
  return S.admin || localStorage.getItem('cm_admin') || '';
}
function adminUnread() {
  const seen = Number(localStorage.getItem('cm_admin_seen') || 0);
  return (S.adminMsgs || []).filter((m) => m.t > seen).length;
}
function paintAdminCard() {
  const card = $('#admin-msg-card');
  const roomCard = $('#admin-room-card');
  const token = adminToken();
  if (roomCard) roomCard.style.display = token ? '' : 'none';
  if ($('#admin-room-count')) $('#admin-room-count').textContent = token ? `${S.adminRooms.length} 间` : '0 间';
  const n = adminUnread();
  if (card) card.style.display = token ? '' : 'none';
  $$('.admin-mail-btn').forEach((b) => { b.style.display = token ? 'flex' : 'none'; });
  $$('.admin-mail-badge').forEach((b) => {
    b.style.display = token && n ? 'block' : 'none';
    b.textContent = token && n ? (n > 99 ? '99+' : String(n)) : '';
  });
  const c = $('#admin-msg-count');
  if (c) c.textContent = token ? (n ? `${n} 条未读` : `${S.adminMsgs.length} 条`) : '';
  // 管理员模式开关：未登录只显示密码按钮；登录后才显示测试局与管理员工具
  const adminBtn = $('#btn-admin-mode');
  if (adminBtn) adminBtn.textContent = token ? '🛡️ 已进入管理员模式 · 点击退出' : '🔐 账号 + 密码进入管理员模式';
  const adminTag = $('#admin-mode-tag');
  if (adminTag) adminTag.textContent = token ? '已登录' : '未登录';
  const homeState = $('#home-admin-state');
  if (homeState) homeState.textContent = token ? '已登录 · 点击展开工具' : '未登录 · 点击进入';
  const tools = $('#admin-test-tools');
  const testToolsBtn = $('#btn-test-tools');
  if (tools) tools.style.display = (token && !testToolsBtn) ? '' : 'none';
  if (testToolsBtn) {
    testToolsBtn.style.display = token ? '' : 'none';
    testToolsBtn.textContent = '🧪 展开管理员测试工具';
  }
  const createTag = $('#create-tag');
  if (createTag) createTag.textContent = token ? '管理员 · 可建' : '游戏激活码';
  const hostField = $('#host-code-field');
  if (hostField) hostField.style.display = token ? 'none' : '';
  const createHint = $('#create-hint');
  if (createHint) createHint.innerHTML = token
    ? '当前是管理员模式，可直接建房，也可在“最近房间”里点 <b>生成游戏激活码</b> 发给要开房的人。建好后把 6 位房间号发群里，其他人直接输入房间号加入。'
    : '普通玩家必须向管理员要 <b>一次性游戏激活码</b>，一个码只能开一次房；管理员进入管理员模式后可直接建房。建好后把 6 位房间号发群里，其他人直接输入房间号加入，不用登录。';
}
function adminTime(t) {
  if (!t) return '—';
  try { return new Date(t).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }); }
  catch (e) { return '—'; }
}
function adminPhaseText(p) {
  return ({ lobby: '等待中', hide: '躲藏期', run: '游戏中', ended: '已结束' })[p] || p || '—';
}
async function openAdminRooms() {
  const token = adminToken();
  if (!token) return toast('请先进入管理员模式', 'bad');
  try {
    const d = await api('/api/admin/rooms', { adminToken: token });
    S.adminRooms = d.rooms || [];
    const archiveCount = Number(d.archiveCount || 0);
    const closedCount = S.adminRooms.filter((x) => x.closed).length;
    if ($('#admin-room-count')) $('#admin-room-count').textContent = `${S.adminRooms.length} 间`;
    const rows = S.adminRooms.length ? S.adminRooms.map((x) => {
      const ended = x.phase === 'ended' || x.closedBy === 'game-end';
      const badge = ended ? ' · 已结束（自动关闭）' : (x.closed ? ' · 已关闭' : '');
      const closeBtn = (!x.closed && !ended) ? `<button class="btn ghost" data-adclose="${x.code}">关闭</button>` : '';
      return `<div class="notice ${x.closed ? 'critical' : ''}">
      <div class="nt-main"><b>房间 ${x.code} ${badge}</b>
        <span style="display:block">${esc(x.hostName)} · ${adminPhaseText(x.phase)} · ${x.players} 人 · 奖池 ¥${x.prize}</span>
        <span style="display:block">${adminTime(x.createdAt)} 开房${x.captures ? ` · 抓捕 ${x.captures}` : ''}${x.closed ? ` · ${adminTime(x.closedAt)} 关闭` : ''}</span></div>
      <div style="display:flex;gap:6px;flex-direction:column"><button class="btn ghost" data-adroom="${x.code}">数据</button>${closeBtn}</div>
    </div>`;
    }).join('') : '<div class="mini">还没有房间记录。开房后这里会自动出现，最多保留最近 50 间。</div>';
    showSheet(`<div class="handle"></div><button class="close" onclick="hideSheet()">✕</button>
      <h3>🏠 最近房间</h3><div class="sh-sub">最近开过的房间，可按房间号查看评分/奖金，也可强制关闭</div>
      <div class="admin-tools">
        <button class="btn ghost danger" id="ad-clear">🧹 批量清理（${closedCount + archiveCount}）</button>
      </div>
      <div class="hint" style="margin-bottom:9px">不再一键下载全部；点每间房的“数据”，在里面选择“下载本房间 Excel”，只导出你要的那一间（房间汇总、玩家明细、评分与奖金）。批量清理只删除已关闭房间和历史快照，不影响正在运行或等待中的房间。</div>
      <div class="notice-list">${rows}</div>
      <div class="spacer"></div>`);
    $('#ad-clear') && $('#ad-clear').addEventListener('click', async () => {
      if (!(await askConfirm('批量清理房间数据', `将清理 ${closedCount} 个已关闭房间和 ${archiveCount} 条历史快照；正在运行/等待中的房间不受影响。`, '确认清理', true))) return;
      try {
        await api('/api/admin/rooms-clear', { adminToken: token });
        toast(`已清理 ${closedCount} 个已关闭房间、${archiveCount} 条历史数据`, 'good');
        hideSheet(); await openAdminRooms();
      } catch (e) { toast(e.message, 'bad'); }
    });
    $$('[data-adroom]').forEach((b) => b.addEventListener('click', () => openAdminRoomData(b.dataset.adroom)));
    $$('[data-adclose]').forEach((b) => b.addEventListener('click', async () => {
      const code = b.dataset.adclose;
      if (!(await askConfirm('关闭房间', `确定关闭房间 ${code}？关闭后玩家不能再加入，进行中的对局会立即结算。`, '确认关闭', true))) return;
      try {
        await api('/api/admin/room-close', { adminToken: token, code });
        toast(`房间 ${code} 已关闭`, 'good');
        hideSheet(); await openAdminRooms();
      } catch (e) { toast(e.message, 'bad'); }
    }));
  } catch (e) { toast(e.message, 'bad'); }
}
async function enterAdminObserver(code, viewId, label, hostId, spectator) {
  const token = adminToken();
  if (!token) return toast('请先进入管理员模式', 'bad');
  if (!code) return toast('房间号缺失', 'bad');
  if (!spectator && !viewId) return toast('这个玩家没有可查看的视角', 'bad');
  if (spectator && !hostId) return toast('房间缺少房主信息，无法打开观战视角', 'bad');
  const prevMe = S.me;
  S.adminPrevMe = prevMe || S.adminPrevMe;
  S.adminObserver = { code, viewId: viewId || '', label: label || '玩家', spectator: !!spectator };
  S.code = code;
  S.me = { code, id: spectator ? hostId : viewId, host: false };
  S.viewAs = spectator ? 'spectator' : 'both';
  S.viewPlayerId = spectator ? '' : viewId;
  S.enemyView = false;
  S.actionSig = ''; S.fxSig = ''; S.fineSig = ''; S.timerSig = ''; S.markerSig = ''; S.roleSig = '';
  S.lastOilBarrels = -1;
  document.body.classList.add('admin-observer');
  hideSheet();
  try {
    const d = await api('/api/state', {
      code, id: S.me.id, view: S.viewAs, viewId: S.viewPlayerId,
      adminToken: token
    });
    applyState(d.state);
    openStream();
    go('game');
    renderAdminObserverTip();
    toast(spectator ? '已进入真实观战视角（只读）' : `已进入 ${label} 的真实玩家视角（只读）`, 'good');
  } catch (e) {
    S.adminObserver = null;
    S.me = prevMe;
    S.code = prevMe ? prevMe.code : '';
    S.viewAs = 'both';
    document.body.classList.remove('admin-observer');
    renderAdminObserverTip();
    toast(e.message || '打开视角失败', 'bad');
    go('home');
  }
}

function renderAdminObserverTip() {
  let el = $('#admin-observer-tip');
  if (!S.adminObserver) { if (el) el.remove(); return; }
  if (!el) {
    el = document.createElement('div');
    el.id = 'admin-observer-tip';
    document.body.appendChild(el);
  }
  const spect = S.adminObserver.spectator;
  el.innerHTML = `<div class="aot-main">👁 管理员${spect ? '观战' : '观察'} · ${esc(S.adminObserver.label)}${spect ? '' : ' 的真实视角'} <span>只读</span></div>
    <button id="admin-observer-exit">退出观察</button>`;
  const btn = $('#admin-observer-exit');
  if (btn) btn.addEventListener('click', exitAdminObserver);
}

function exitAdminObserver() {
  if (S.es) { try { S.es.close(); } catch (e) {} S.es = null; }
  const prev = S.adminPrevMe;
  S.adminObserver = null;
  S.adminPrevMe = null;
  S.oilSheetForId = null;
  document.body.classList.remove('admin-observer');
  if (S.adminObserverTipTimer) { clearInterval(S.adminObserverTipTimer); S.adminObserverTipTimer = 0; }
  renderAdminObserverTip();
  if (prev) {
    store.set(prev);
    S.me = prev;
    S.code = prev.code;
  } else {
    S.me = null; S.code = '';
  }
  go('home');
  refreshMyRoom();
}

async function openAdminRoomData(code) {
  const token = adminToken();
  if (!token) return toast('请先进入管理员模式', 'bad');
  try {
    const d = await api('/api/admin/room-data', { adminToken: token, code });
    const sm = d.summary || {};
    const scores = (d.scores || []).slice().sort((a, b) => b.total - a.total);
    const rows = scores.slice(0, 12).map((x, i) => `<div class="rank"><div class="i">${i + 1}</div><div class="n">${esc(x.name)} <span class="mini">${roleName(x.role)}${x.guest ? ' · 嘉宾' : ''}</span></div><div class="v">${x.total} 分 · 占比 ${x.pct == null ? 0 : x.pct}% · ¥${x.prize == null ? 0 : x.prize}</div></div>`).join('');
    const playerRows = (d.players || []).map((p) => {
      const pid = p.id || '';
      const stateText = p.spectator ? '观战中' : (p.online ? '在线' : '离线');
      return `<div class="admin-observer-row">
        <div class="ao-name">${esc(p.emoji || '')} <b>${esc(p.name || '玩家')}</b> <span class="mini">${p.spectator ? '观战' : roleName(p.role)} · ${stateText}</span></div>
        <div class="ao-btns">
          ${pid ? `<button class="btn ghost" data-adview="${esc(pid)}" data-adname="${esc(p.name || '')}" data-adcode="${esc(code)}">👁 看TA视角</button>` : ''}
        </div>
      </div>`;
    }).join('') || '<div class="mini">还没有玩家</div>';
    showSheet(`<div class="handle"></div><button class="close" onclick="hideSheet()">✕</button>
      <h3>房间 ${code} 数据</h3>
      <div class="sh-sub">${esc(sm.hostName || '房主')} · ${adminPhaseText(sm.phase)}${sm.closed ? ' · 已关闭' : ''} · ${sm.players || 0} 人${d.archived ? ' · 历史快照' : ''}</div>
      <div class="statgrid" style="grid-template-columns:repeat(3,1fr)">
        <div class="stat"><div class="n">${sm.prize == null ? 0 : sm.prize}</div><div class="k">奖池 / 元</div></div>
        <div class="stat cat"><div class="n">${sm.captures || 0}</div><div class="k">抓捕</div></div>
        <div class="stat mouse"><div class="n">${(sm.oil && sm.oil.barrelsDone) || 0}/${(sm.oil && sm.oil.barrelCount) || 0}</div><div class="k">黄油</div></div>
      </div>
      <div class="hint">开房 ${adminTime(sm.createdAt)} · 结束 ${adminTime(sm.endedAt)} · 胜方 ${sm.winner ? roleName(sm.winner) : '未结束'}</div>
      <div class="sub-title">管理员查看真实视角</div>
      <div class="hint">只读观察，不会移动/抓捕/偷油，也不会把玩家标成在线。选择玩家看“实际玩家视角”，或看全场观战。</div>
      <button class="btn ghost wide" id="ad-spectate" data-adcode="${esc(code)}" data-adhost="${esc(sm.hostId || '')}">👁 看真实观战视角（全场）</button>
      <div class="admin-observer-list">${playerRows}</div>
      <div class="sub-title">评分与分钱</div>
      ${rows || '<div class="mini">还没有评分数据</div>'}
      <button class="btn ghost wide" id="ad-download-one" style="margin-top:12px">⬇️ 下载本房间 Excel</button>
      <div class="hint">只下载房间 ${esc(code)} 这一间的数据；不会再打包全部房间。</div>
      <div class="spacer"></div>`);
    $('#ad-download-one') && $('#ad-download-one').addEventListener('click', () => downloadAdminRoom(code));
    $('#ad-spectate') && $('#ad-spectate').addEventListener('click', (e) => {
      enterAdminObserver(code, '', '全场观战', e.currentTarget.dataset.adhost, true);
    });
    $$('[data-adview]').forEach((b) => b.addEventListener('click', () => {
      enterAdminObserver(code, b.dataset.adview, b.dataset.adname || '玩家', sm.hostId || '', false);
    }));
  } catch (e) { toast(e.message, 'bad'); }
}

async function downloadAdminRoom(code) {
  const token = adminToken();
  if (!token) return toast('请先进入管理员模式', 'bad');
  const btn = $('#ad-download-one');
  const done = setBtnBusy(btn, '正在导出…');
  try {
    const res = await fetch(`/api/export/xlsx?adminToken=${encodeURIComponent(token)}&code=${encodeURIComponent(code)}`, { credentials: 'same-origin' });
    if (!res.ok) {
      let e = {}; try { e = await res.json(); } catch (err) {}
      throw new Error(e.err || '下载失败');
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = `猫鼠游戏-${code}.xlsx`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
    toast('本房间数据已开始下载', 'good');
  } catch (e) { toast(e.message || '下载失败', 'bad'); }
  finally { done(); }
}
async function refreshAdminInbox(silent) {
  const token = adminToken();
  if (!token) { S.adminMsgs = []; paintAdminCard(); return; }
  try {
    const d = await api('/api/admin/messages', { adminToken: token });
    S.adminMsgs = (d && d.messages) || [];
    paintAdminCard();
  } catch (e) {
    if (!silent) toast(e.message || '消息箱读取失败', 'bad');
    if (String(e.message || '').includes('管理员')) {
      S.admin = ''; localStorage.removeItem('cm_admin');
      S.adminMsgs = []; paintAdminCard();
    }
  }
}
function adminMsgTime(t) {
  try {
    return new Date(t).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
  } catch (e) { return ''; }
}
async function openAdminInbox() {
  let token = adminToken();
  if (!token) token = await adminLogin();
  if (!token) return;
  await refreshAdminInbox(false);
  const rows = (S.adminMsgs || []).map((m) => {
    const tag = m.type === 'approx' ? '模糊定位' : m.type === 'weak' ? '信号弱' : m.type === 'jump' ? '位置瞬移' :
      m.type === 'outside' ? '出校' : m.type === 'danger' ? '危险区' : m.type === 'warning' ? '定位警告' : '异常';
    return `<div class="notice ${m.type === 'warning' || m.type === 'outside' ? '' : ''}">
      <div class="nt-main"><b>${esc(m.name || '未知')} · ${tag}</b>
      <span style="display:block">${esc(adminMsgTime(m.t))}${m.room ? ' · 房间 ' + esc(m.room) : ''}${m.acc ? ' · 精度 ±' + Math.round(m.acc) + 'm' : ''}</span>
      <span style="display:block">${esc(m.text || '')}</span></div></div>`;
  }).join('');
  showSheet(`<div class="handle"></div><button class="close" onclick="hideSheet()">✕</button>
    <h3>管理员消息箱</h3>
    <div class="sh-sub">共 ${S.adminMsgs.length} 条 · 定位异常与警告自动汇总</div>
    <div class="notice-list" style="max-height:52vh;overflow-y:auto">
      ${rows || '<div class="mini">暂时没有异常消息。玩家出现模糊定位、位置瞬移、出校或反复关定位时会记到这里。</div>'}
    </div>
    <div class="row" style="margin-top:12px"><button class="btn ghost" id="adm-clear">清空消息箱</button><button class="btn ghost" onclick="hideSheet()">关闭</button></div>
    <div class="hint">消息只保存在服务器内存里，服务重启后会清空。</div>`);
  localStorage.setItem('cm_admin_seen', String(Date.now()));
  paintAdminCard();
  $('#adm-clear') && $('#adm-clear').addEventListener('click', async () => {
    if (!(await askConfirm('清空消息箱', '确定清空全部管理员消息？清空后不能恢复。', '确认清空', true))) return;
    try {
      await api('/api/admin/messages/clear', { adminToken: adminToken() });
      S.adminMsgs = [];
      localStorage.setItem('cm_admin_seen', String(Date.now()));
      paintAdminCard();
      hideSheet();
      toast('消息箱已清空', 'good');
    } catch (e) { toast(e.message, 'bad'); }
  });
}
async function openAdminGamePanel() {
  let token = adminToken();
  if (!token) { token = await adminLogin(); if (!token) return; }
  const r = S.room;
  if (!r) return toast('还没有进入房间', 'bad');
  if (r.phase !== 'run' && r.phase !== 'hide') return toast('只有局中才能宏观调控', 'bad');

  const items = [
    { key: 'mouseCloakUses', label: '鼠隐身次数', hint: '每只鼠本局可用的隐身次数上限；默认 2 次，可同时持有 2 个', cur: r.mouseCloakUses == null ? 2 : r.mouseCloakUses, min: 1, max: 9, step: 1, unit: '次' },
    { key: 'catCloakUses', label: '猫隐身次数', hint: '每只猫本局可用的隐身次数上限；默认 3 次，用完不再刷新', cur: r.catCloakUses == null ? 3 : r.catCloakUses, min: 1, max: 9, step: 1, unit: '次' },
    { key: 'mouseCloakSeconds', label: '鼠隐身时长', hint: '0 = 自动（前期 8 秒 / 中后期 10 秒）', cur: r.mouseCloakSeconds || 0, min: 0, max: 30, step: 1, unit: '秒' },
    { key: 'catCloakSeconds', label: '猫隐身时长', hint: '0 = 自动；只影响之后使用的隐身斗篷', cur: r.catCloakSeconds || 0, min: 0, max: 30, step: 1, unit: '秒' },
    { key: 'catHuntSeconds', label: '猫狩猎本能时长', hint: '0 = 自动（15/20 秒）', cur: r.catHuntSeconds || 0, min: 0, max: 60, step: 1, unit: '秒' },
    { key: 'mouseEscapeJump', label: '鼠逃生跳跃距离', hint: '90–150 米；每次跳跃至少 90 米、最多 150 米，调大更容易甩开猫', cur: r.mouseEscapeJump || 120, min: 90, max: 150, step: 5, unit: '米' },
    { key: 'uiOpacity', label: '游戏 UI 透明度', hint: '0.40–1.00；1 = 完全不透明，越小越透、视野越清楚；会同步到全房间', cur: r.uiOpacity == null ? 0.5 : r.uiOpacity, min: 0.4, max: 1, step: 0.05, unit: '透明度' },
    { key: 'shyRange', label: '胆小鼠 · 前期隐身半径', hint: '只改前期；后期半径在下方「胆小鼠」全变量里单独调，默认前期 160 / 后期 140', cur: (r.tune && r.tune.shy && r.tune.shy.rEarly) || 160, min: 50, max: 2000, step: 10, unit: '米' },
    { key: 'itemIntervalSec', label: '个人道具刷新间隔', hint: '0 = 自动；越小道具越多、节奏越快', cur: r.itemIntervalSec || 0, min: 0, max: 300, step: 1, unit: '秒' },
    { key: 'itemGapM', label: '道具之间最小距离', hint: '同种道具最多同时 2 个、不同种可叠加；彼此至少保持这个距离，默认 200 米', cur: r.itemGapM || 200, min: 100, max: 900, step: 10, unit: '米' },
    { key: 'itemCloakM', label: '隐身斗篷刷新距离', hint: '从玩家当前位置算起的刷新距离，默认 160 米', cur: r.itemCloakM || 160, min: 60, max: 1000, step: 10, unit: '米' },
    { key: 'itemHuntM', label: '狩猎本能刷新距离', hint: '从玩家当前位置算起的刷新距离，默认 200 米', cur: r.itemHuntM || 200, min: 60, max: 1000, step: 10, unit: '米' },
    { key: 'itemLifeM', label: '额外生命刷新距离', hint: '从玩家当前位置算起的刷新距离，默认 240 米', cur: r.itemLifeM || 240, min: 60, max: 1000, step: 10, unit: '米' },
    { key: 'oilSeconds', label: '单块黄油总时长', hint: '0 = 自动；改后会同步重算未完成油点，已偷进度保留', cur: r.oilSeconds || 0, min: 0, max: 12000, step: 10, unit: '秒' },
    { key: 'oilThreshold', label: '鼠胜油量', hint: '偷满多少块才触发狂暴终局；调低可加快终局', cur: (r.oil && r.oil.threshold) || r.oilThresholdSetting || 0, min: 1, max: 24, step: 1, unit: '块' },
    { key: 'catchRadius', label: '猫抓捕半径', hint: '5–60 米；狂暴终局还会额外 +10 米', cur: r.baseCatchRadius || r.catchRadius || 20, min: 5, max: 60, step: 1, unit: '米' },
    { key: 'addMinutes', label: '加时 / 减时', hint: '正数加时、负数减时；0 = 不改结束时间', cur: 0, min: -60, max: 60, step: 1, unit: '分钟' }
  ];
  // 管理员全变量：直接展开 roles.js 的 TUNE_SPEC，包括激光射程、宽度、扣命段、各角色被动/冷却
  const GROUP_LABEL = { map: '地图视野', laser: '激光猫', trap: '陷阱猫', clone: '分身猫', nightmare: '梦魇猫', cat: '猫通用', mao: '破坏猫', shy: '胆小鼠', king: '鼠王', engineer: '工程鼠', southern: '拳击鼠', toy: '玩具鼠', white: '小白鼠', mouse: '鼠通用', oil: '黄油', item: '道具' };
  const tune = r.tuneSpec || {};
  Object.keys(tune).forEach((g) => {
    Object.keys(tune[g] || {}).forEach((k) => {
      const sp = tune[g][k];
      if (!Array.isArray(sp)) return;
      const def = Number(sp[0]);
      items.push({
        key: 'tune', tuneKey: `${g}.${k}`,
        label: `⚙️ ${GROUP_LABEL[g] || g} · ${sp[3] || k}`,
        hint: `${sp[3] || k}；当前房间值 ${(r.tune && r.tune[g] && r.tune[g][k] != null) ? r.tune[g][k] : def}，范围 ${sp[1]}–${sp[2]}（默认 ${def}）`,
        cur: Number((r.tune && r.tune[g] && r.tune[g][k] != null) ? r.tune[g][k] : def),
        min: Number(sp[1]), max: Number(sp[2]), step: Number.isInteger(def) ? 1 : 0.1, unit: '数值'
      });
    });
  });
  const opts = items.map((it, i) => `<option value="${i}">${it.label}</option>`).join('');
  showSheet(`<div class="handle"></div><button class="close" onclick="hideSheet()">✕</button>
    <h3>🎛️ 管理员 · 局中宏观调控</h3>
    <div class="sh-sub">房间 ${esc(r.code)} · ${r.phase === 'hide' ? '准备阶段' : '正式追捕'} · 每次只提交你选中的这一项</div>
    <div style="padding:6px 0 2px">
      <div class="label">选择要调控的项目</div>
      <select class="txt" id="ag-key" style="width:100%;box-sizing:border-box;padding:13px 14px;font-size:15px">${opts}</select>
      <div id="ag-current" style="margin-top:12px;font-size:13px;font-weight:800;color:#3a1a0d"></div>
      <div id="ag-hint" style="margin-top:4px;font-size:11.5px;line-height:1.5;color:#6e4d32"></div>
      <div style="display:flex;align-items:center;gap:10px;margin-top:12px">
        <input class="numinput" id="ag-value" type="number" inputmode="numeric" style="width:120px;flex:none">
        <span id="ag-unit" style="font-size:13px;font-weight:800;color:#5a2a16"></span>
      </div>
    </div>
    <div class="row" style="margin-top:16px"><button class="btn ghost" onclick="hideSheet()">取消</button><button class="btn primary" id="ag-apply">只应用这一项</button></div>
    <div class="hint">只提交当前选中的参数，其它参数保持不变；不会向其他玩家播报。黄油改时长不会清空已经偷到的进度。</div>`);
  const sel = $('#ag-key'), val = $('#ag-value'), cur = $('#ag-current'), hint = $('#ag-hint'), unit = $('#ag-unit');
  const currentItem = () => items[Math.max(0, Math.min(items.length - 1, Number(sel.value) || 0))];
  const sync = () => {
    const it = currentItem();
    val.min = it.min; val.max = it.max; val.step = it.step; val.value = it.cur;
    cur.textContent = `当前：${it.cur} ${it.unit}`;
    hint.textContent = it.hint;
    unit.textContent = it.unit;
  };
  sel.addEventListener('change', sync);
  sync();
  $('#ag-apply').addEventListener('click', async () => {
    const it = currentItem();
    const n = Number(val.value);
    if (!Number.isFinite(n)) return toast('请输入有效数值', 'bad');
    if (n < it.min || n > it.max) return toast(`${it.label}只能填 ${it.min}–${it.max} ${it.unit}`, 'bad');
    if (it.key === 'addMinutes' && n === 0) return toast('加时/减时不能为 0；正数加时，负数减时', 'bad');
    if (!(await askConfirm('只调整这一项', `确认只调整「${it.label}」为 ${n} ${it.unit}？其它参数保持不变，也不会向其他玩家播报。`, '确认调整'))) return;
    try {
      const body = it.tuneKey
        ? { code: S.code, adminToken: token, tuneKey: it.tuneKey, tuneValue: n }
        : { code: S.code, adminToken: token, [it.key]: n };
      const d = await api('/api/admin/gamecfg', body);
      toast(`已调整：${(d.msgs || []).join(' · ') || it.label}`, 'good');
      hideSheet();
    } catch (e) { toast(e.message, 'bad'); }
  });
}
function adminLogin() {
  return new Promise((resolve) => {
    showModal(`<div class="dlg-ico gold">🔐</div>
      <h3>管理员登录</h3>
      <p>必须同时填写管理员账号和密码。只有登录后才会显示测试局、消息箱、房间管理和导出按钮。</p>
      <input class="txt" id="adm-user" placeholder="管理员账号" autocomplete="username" style="margin-bottom:10px" />
      <input class="txt" id="adm-pass" type="password" placeholder="管理员密码" autocomplete="current-password" />
      <div class="dlg-err" id="adm-err"></div>
      <div class="row">
        <button class="btn ghost" id="adm-cancel">取消</button>
        <button class="btn primary" id="adm-go">进入</button>
      </div>`);
    const done = (v) => { modalResolve = null; hideModal(); resolve(v); };
    $('#adm-cancel').addEventListener('click', () => done(null));
    const submit = async () => {
      const user = (($('#adm-user').value || '').trim());
      const pass = $('#adm-pass').value || '';
      if (!user || !pass) { $('#adm-err').textContent = '账号和密码都要填'; return; }
      const btn = $('#adm-go');
      btn.disabled = true; btn.textContent = '验证中…';
      try {
        const d = await api('/api/admin/login', { user, pass });
        S.admin = d.token;
        localStorage.setItem('cm_admin', d.token);
        setTimeout(() => refreshAdminInbox(true), 0);
        done(d.token);
      } catch (e) {
        $('#adm-err').textContent = e.message;
        btn.disabled = false; btn.textContent = '进入';
      }
    };
    $('#adm-go').addEventListener('click', submit);
    $('#adm-user').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#adm-pass').focus(); });
    $('#adm-pass').addEventListener('keydown', (e) => { if (e.key === 'Enter') submit(); });
    setTimeout(() => { const el = $('#adm-user'); el && el.focus(); }, 120);
  });
}

async function openActivationCodes() {
  let token = adminToken();
  if (!token) token = await adminLogin();
  if (!token) return;
  try {
    const d = await api('/api/admin/activation/list', { adminToken: token });
    const unused = (d.codes || []).filter((x) => !x.used);
    const used = (d.codes || []).filter((x) => x.used);
    const row = (x) => `<div class="notice ${x.used ? '' : 'critical'}" style="padding:10px 12px">
      <div class="nt-main"><b style="font-family:ui-monospace,monospace;font-size:17px;letter-spacing:1px">${esc(x.code)}</b>
      <span style="display:block">${x.used ? `已使用 · 房间 ${esc(x.room || '')} · ${adminTime(x.usedAt)}` : `未使用 · 生成于 ${adminTime(x.createdAt)}`}</span></div>
      ${x.used ? '' : `<button class="btn ghost" data-copycode="${esc(x.code)}">复制</button>`}
    </div>`;
    showSheet(`<div class="handle"></div><button class="close" onclick="hideSheet()">✕</button>
      <h3>🎟️ 游戏激活码</h3>
      <div class="sh-sub">未使用 ${unused.length} 个 · 每个码只能开一次房，用过立即失效</div>
      <div class="admin-tools">
        <button class="btn gold" id="ac-gen1">生成 1 个并复制</button>
        <button class="btn ghost" id="ac-gen5">生成 5 个</button>
      </div>
      <div class="hint" style="margin-bottom:9px">生成后直接复制发给要开房的人：让他在首页“创建房间”里粘贴激活码。他开完房后，这个码就会标记为已使用。</div>
      <div class="sub-title">未使用（${unused.length}）</div>
      <div class="notice-list">${unused.length ? unused.map(row).join('') : '<div class="mini">还没有未使用的激活码，点上面按钮生成。</div>'}</div>
      ${used.length ? `<div class="sub-title">最近已使用（${used.length}）</div><div class="notice-list">${used.slice(0, 20).map(row).join('')}</div>` : ''}
      <div class="spacer"></div>`);
    $$('[data-copycode]').forEach((b) => b.addEventListener('click', async () => {
      try { await copyText(b.dataset.copycode); toast('已复制激活码 ' + b.dataset.copycode, 'good'); }
      catch (e) { toast('复制失败，请长按复制：' + b.dataset.copycode, 'bad'); }
    }));
    $('#ac-gen1') && $('#ac-gen1').addEventListener('click', () => generateActivationCodes(1, true));
    $('#ac-gen5') && $('#ac-gen5').addEventListener('click', () => generateActivationCodes(5, false));
  } catch (e) { toast(e.message, 'bad'); }
}
async function generateActivationCodes(count, autoCopy) {
  let token = adminToken();
  if (!token) token = await adminLogin();
  if (!token) return;
  try {
    const d = await api('/api/admin/activation/generate', { adminToken: token, count });
    const codes = (d.codes || []).map((x) => x.code);
    if (!codes.length) return toast('生成失败，请重试', 'bad');
    if (autoCopy && codes.length === 1) {
      try { await copyText(codes[0]); toast(`已生成并复制：${codes[0]}（只能用一次）`, 'good'); }
      catch (e) { toast(`已生成：${codes[0]}（请长按复制）`, 'good'); }
    } else {
      try { await copyText(codes.join('\n')); toast(`已生成 ${codes.length} 个并复制，每个只能用一次`, 'good'); }
      catch (e) { toast(`已生成 ${codes.length} 个：${codes.join('、')}`, 'good'); }
    }
    hideSheet();
    await openActivationCodes();
  } catch (e) { toast(e.message, 'bad'); }
}
$('#btn-admin-msg') && $('#btn-admin-msg').addEventListener('click', openAdminInbox);
$('#btn-admin-rooms') && $('#btn-admin-rooms').addEventListener('click', openAdminRooms);
$('#btn-gen-code') && $('#btn-gen-code').addEventListener('click', () => generateActivationCodes(1, true));
$('#btn-test-tools') && $('#btn-test-tools').addEventListener('click', () => {
  const box = $('#admin-test-tools');
  if (!box) return;
  const open = box.style.display === 'none' || !box.style.display;
  box.style.display = open ? 'block' : 'none';
  $('#btn-test-tools').textContent = open ? '🧪 收起管理员测试工具' : '🧪 展开管理员测试工具';
});
$('#home-admin-toggle') && $('#home-admin-toggle').addEventListener('click', () => {
  const box = $('#home-admin');
  if (!box) return;
  box.classList.add('open');
  document.body.classList.add('home-admin-open');
});
$('#home-admin-close') && $('#home-admin-close').addEventListener('click', () => {
  const box = $('#home-admin');
  if (box) box.classList.remove('open');
  document.body.classList.remove('home-admin-open');
});
$('#home-admin') && $('#home-admin').addEventListener('click', (e) => {
  if (e.target && e.target.id === 'home-admin') {
    e.target.classList.remove('open');
    document.body.classList.remove('home-admin-open');
  }
});
$('#btn-admin-mode') && $('#btn-admin-mode').addEventListener('click', async () => {
  if (adminToken()) {
    if (!(await askConfirm('退出管理员模式', '退出后测试局、消息箱、导出战绩等管理员按钮会隐藏。', '退出管理员模式'))) return;
    S.admin = '';
    localStorage.removeItem('cm_admin');
    S.adminMsgs = [];
    paintAdminCard();
    toast('已退出管理员模式', 'good');
    return;
  }
  const token = await adminLogin();
  if (token) {
    paintAdminCard();
    toast('已进入管理员模式', 'good');
  }
});

async function createTestRoom(role) {
  await ACCOUNT.ready;
  if (!(await ensureRealName())) return;
  let token = adminToken();
  if (!token) {
    token = await adminLogin();
    if (!token) return;
  }
  const pos = S.lastPos || null;
  const wantRole = role === 'cat' || role === 'spectator' ? role : 'mouse';
  const lineup = S.testLineup || { cat: [], mouse: [] };
  const adminRc = wantRole === 'cat'
    ? (($('#test-cat-role') || {}).value || 'clone')
    : (($('#test-mouse-role') || {}).value || 'white');
  try {
    const d = await api('/api/testroom', {
      name: myName(), emoji: S.emoji, uid: myUid(), adminToken: token,
      role: wantRole,
      lat: pos ? pos.lat : null, lng: pos ? pos.lng : null, acc: pos ? pos.acc : null,
      adminRc,
      cats: Math.max(1, lineup.cat.length || 1),
      mice: Math.max(1, lineup.mouse.length || 1),
      catRcs: lineup.cat,
      mouseRcs: lineup.mouse,
      hideSec: testHideSec()
    });
    await enterRoom(d.code, d.id, true);
    renderQR();
    const roleName = wantRole === 'cat' ? '猫' : wantRole === 'mouse' ? '鼠' : '观战者';
    toast(d.fallback
      ? `测试局已开始：你当${roleName}；起点已移到最近的安全步道，方便摇杆测试`
      : `测试局已开始：你当${roleName}，共 ${d.cats} 猫 / ${d.mice} 鼠${wantRole === 'spectator' ? '；丛林观战，不参与抓捕/偷油/分钱' : '；不预发道具，地图正常刷新'}`,
      wantRole === 'spectator' ? 'good' : 'good');
  } catch (e) {
    if (/管理员/.test(e.message)) { localStorage.removeItem('cm_admin'); S.admin = ''; }
    toast(e.message, 'bad');
  }
}
fillTestRoleSelects();
initTestLineup();
$('#btn-test-dual') && $('#btn-test-dual').addEventListener('click', startDualTest);
$('#btn-test-cat') && $('#btn-test-cat').addEventListener('click', () => createTestRoom('cat'));
$('#btn-test-mouse') && $('#btn-test-mouse').addEventListener('click', () => createTestRoom('mouse'));
$('#btn-test-spectate') && $('#btn-test-spectate').addEventListener('click', () => createTestRoom('spectator'));

$('#btn-create').addEventListener('click', async () => {
  await ACCOUNT.ready;
  if (!(await ensureRealName())) return;
  const token = adminToken();
  const activationCode = (($('#host-code') || {}).value || '').trim().toUpperCase();
  if (!token && !activationCode) return toast('请输入管理员发给你的游戏激活码，或先进入管理员模式', 'bad');
  const btn = $('#btn-create');
  const done = setBtnBusy(btn, '正在创建…');
  try {
    const d = await api('/api/create', {
      name: myName(), emoji: S.emoji, uid: myUid(), adminToken: token,
      activationCode, hostRole: (($('#host-role') || {}).value || 'pending'),
      // 还没配置过活动范围时，服务端会用这个位置生成默认方形范围（自己画的范围优先）
      lat: S.lastPos ? S.lastPos.lat : null,
      lng: S.lastPos ? S.lastPos.lng : null
    });
    await enterRoom(d.code, d.id, true);
    renderQR();
    toast(token
      ? (d.hostRole === 'spectator' ? '房间已创建 · 管理员观战' : '房间已创建 · 管理员参战')
      : '房间已创建 · 激活码已使用，这个码不能再用', 'good');
    if (!token && $('#host-code')) $('#host-code').value = '';
  } catch (e) {
    if (/管理员/.test(e.message)) { localStorage.removeItem('cm_admin'); S.admin = ''; paintAdminCard(); }
    if (/已在房间/.test(e.message)) refreshMyRoom();
    toast(e.message, 'bad');
  } finally { done(); }
});

/* ================= 首页：我已有房间 ================= */
function paintMyRoom(info) {
  const card = $('#myroom-card');
  if (!card) return;
  S.myRoom = info || null;
  if (!info) { card.classList.add('hidden'); return; }
  card.classList.remove('hidden');
  if ($('#myroom-code')) $('#myroom-code').textContent = info.code || '------';
  if ($('#myroom-phase')) $('#myroom-phase').textContent = info.phaseText || '房间中';
  if ($('#myroom-title')) $('#myroom-title').textContent = info.isHost ? '你已创建的房间' : '你所在的房间';
  if ($('#myroom-meta')) {
    $('#myroom-meta').textContent = `${info.isHost ? '你是房主' : '你是成员'} · ${info.players || 0} 人参战 · 共 ${info.total || 0} 人`;
  }
  if ($('#myroom-hint')) $('#myroom-hint').textContent = info.isHost
    ? '你已经在这个房间里。直接进入可以继续当房主；不玩了就点“解散房间”，解散后其他人会被结束本局，账号马上可以重新建房。'
    : '你已经在这个房间里。直接进入可以继续玩；要离开请进房间后在大厅退出，退出后账号马上可以加入其他房间。';
  if ($('#btn-myroom-dissolve')) $('#btn-myroom-dissolve').style.display = info.canDissolve ? '' : 'none';
}

async function refreshMyRoom() {
  const card = $('#myroom-card');
  if (!card) return;
  await ACCOUNT.ready;
  const uid = myUid();
  if (!uid) { paintMyRoom(null); return; }
  try {
    const d = await api('/api/myroom', { uid, adminToken: adminToken() });
    paintMyRoom(d.room || null);
  } catch (e) {
    // 首页已有房间提示失败时不打扰用户；建房/加入时仍会给出明确错误
  }
}

$('#btn-myroom-enter').addEventListener('click', async () => {
  const info = S.myRoom;
  if (!info) return;
  await ACCOUNT.ready;
  if (!(await ensureRealName())) return;
  const btn = $('#btn-myroom-enter');
  const done = setBtnBusy(btn, '正在进入…');
  try {
    const d = await api('/api/join', { code: info.code, name: myName(), emoji: S.emoji, uid: myUid() });
    await enterRoom(d.code, d.id, !!info.isHost);
    toast(d.rejoined ? '已回到原来的房间和身份' : '已进入房间', 'good');
  } catch (e) { toast(e.message, 'bad'); await refreshMyRoom(); }
  finally { done(); }
});

$('#btn-myroom-dissolve').addEventListener('click', async () => {
  const info = S.myRoom;
  if (!info) return;
  if (!(await askConfirm('解散房间', `确定解散房间 ${info.code}？其他人会被结束本局，账号马上可以重新建房。`, '解散', true))) return;
  const btn = $('#btn-myroom-dissolve');
  const done = setBtnBusy(btn, '正在解散…');
  try {
    const d = await api('/api/myroom/dissolve', { code: info.code, uid: myUid(), adminToken: adminToken() });
    toast(`房间 ${d.code} 已解散`, 'good');
    await refreshMyRoom();
  } catch (e) { toast(e.message, 'bad'); }
  finally { done(); }
});

$('#btn-join').addEventListener('click', async () => {
  const code = ($('#in-code').value || '').replace(/\D/g, '');
  if (code.length !== 6) return toast('请输入 6 位房间号', 'bad');
  await ACCOUNT.ready;
  if (!(await ensureRealName())) return;
  const btn = $('#btn-join');
  const done = setBtnBusy(btn, '正在加入…');
  try {
    const pass = (($('#in-pass') || {}).value || '').replace(/\D/g, '');
    const d = await api('/api/join', { code, name: myName(), emoji: S.emoji, uid: myUid(), password: pass });
    await enterRoom(d.code, d.id, false);
    if (d.spectator) toast('本局已开始，你以观战者身份进入：不能参与抓捕/偷油，也不参与分钱', 'good');
    else if (d.rejoined) toast('已恢复你原来的角色', 'good');
    
  } catch (e) { toast(e.message, 'bad'); }
  finally { done(); }
});

$('#btn-roompass') && $('#btn-roompass').addEventListener('click', async () => {
  if (!isHost()) return toast('只有房主能设置房间密码', 'bad');
  const raw = (($('#v-roompass') || {}).value || '').replace(/\D/g, '');
  if (raw && (raw.length < 4 || raw.length > 8)) return toast('密码请设置 4–8 位数字，留空取消', 'bad');
  try {
    const d = await api('/api/setpassword', { code: S.code, id: S.me.id, password: raw });
    if (S.room) { S.room.password = d.password || ''; S.room.hasPassword = !!d.password; }
    toast(d.password ? '房间密码已设置' : '房间密码已取消', 'good');
    renderLobby();
  } catch (e) { toast(e.message, 'bad'); }
});

$('#btn-copy').addEventListener('click', async () => {
  const pass = S.room.password ? `\n房间密码：${S.room.password}` : '';
  const text = `猫鼠游戏房间 ${S.room.code}${pass}\n点这里加入：${shareOrigin()}\n打开后输入房间号${S.room.hasPassword ? '和密码' : ''}即可，各用自己流量`;
  try { await navigator.clipboard.writeText(text); toast('已复制，发群里吧', 'good'); }
  catch (e) { toast('复制失败，请手动发房间号'); }
});

$('#btn-boundary-edit') && $('#btn-boundary-edit').addEventListener('click', startBoundaryEditor);
/* 一键生成：以自己当前定位为中心，默认 400×400 米，可在弹窗里改边长 */
$('#btn-area-auto') && $('#btn-area-auto').addEventListener('click', async () => {
  if (!isHost()) return toast('只有房主/管理员能设置活动范围', 'bad');
  if (!S.room || S.room.phase !== 'lobby') return toast('只有开局前能改活动范围', 'bad');
  const pos = S.lastPos;
  if (!pos || !S.gpsOk) return toast('还没拿到你的准确定位：先允许定位，走到空旷处等显示「定位正常」', 'bad');
  const input = await askInput('以我为中心生成范围', '输入边长（米，100–3000），会以你当前位置为中心生成方形范围并保存', '400', '400', 4);
  if (input == null) return;
  const size = Math.max(100, Math.min(3000, Math.round(Number(input) || 400)));
  try {
    const r = await api('/api/area/auto', { code: S.code, id: S.me.id, lat: pos.lat, lng: pos.lng, size });
    if (S.room) S.room.boundary = r.boundary;
    S.boundaryKey = '';
    drawBoundary();
    toast(r.message || '活动范围已生成', 'good');
  } catch (e) { toast(e.message, 'bad'); }
});
$('#be-add') && $('#be-add').addEventListener('click', () => {
  if (!S.map) return;
  const c = S.map.getCenter();
  addBoundaryPoint(c.lat, c.lng);
});
$('#be-undo') && $('#be-undo').addEventListener('click', undoBoundaryPoint);
$('#be-clear') && $('#be-clear').addEventListener('click', clearBoundaryPoints);
$('#be-save') && $('#be-save').addEventListener('click', saveBoundaryPoints);
$('#be-cancel') && $('#be-cancel').addEventListener('click', () => closeBoundaryEditor(true));
$('#btn-oil-edit') && $('#btn-oil-edit').addEventListener('click', startOilPointEditor);
$('#op-add') && $('#op-add').addEventListener('click', () => {
  if (!S.map) return;
  const c = S.map.getCenter();
  addOilPickPoint(c.lat, c.lng);
});
$('#op-undo') && $('#op-undo').addEventListener('click', undoOilPickPoint);
$('#op-clear') && $('#op-clear').addEventListener('click', clearOilPickPoints);
$('#op-save') && $('#op-save').addEventListener('click', saveOilPickPoints);
$('#op-cancel') && $('#op-cancel').addEventListener('click', () => closeOilPicker(true));
$('#spect-close') && $('#spect-close').addEventListener('click', () => {
  S.spectDismissed = true;
  renderSpectator();
});
$('#btn-leave').addEventListener('click', async () => {
  const inGame = !!(S.room && (S.room.phase === 'hide' || S.room.phase === 'run'));
  const spectating = !!(S.meInfo && S.meInfo.spectator);
  if (inGame && !isHost() && !spectating) {
    return toast('游戏进行中不能退出房间；被抓后会自动进入观战，等本局结束再退出。', 'bad');
  }
  if (!(await askConfirm('退出房间', isHost() ? '你是房主，退出后房间会立即关闭，其他成员也会被结束本局。' : (inGame ? '你正在观战，退出后需要重新输入房间号才能回来。' : '退出后角色会被释放，重新加入会重新分配角色。'), '退出', true))) return;
  const oldMe = S.me, oldCode = S.code;
  const leaveBtn = $('#btn-leave');
  const done = setBtnBusy(leaveBtn, '退出中…');
  try {
    if (oldMe && oldCode) await api('/api/leave', { code: oldCode, id: oldMe.id });
  } catch (e) {
    toast(e.message || '退出失败，请稍后再试', 'bad');
    done();
    return;
  }
  if (S.es) { try { S.es.close(); } catch (e) {} S.es = null; }
  store.clear(); S.me = null; S.room = null; go('home');
  done();
});

$('#rv-do').addEventListener('click', async () => {
  try {
    await api('/api/revive', { code: S.code, id: S.me.id });
    toast('复活成功，8 秒保护中', 'good');
     vibrate([60, 40, 60]);
  } catch (e) { toast(e.message, 'bad'); }
});

$('#btn-items') && $('#btn-items').addEventListener('click', openItemHelp);
{
  const guide = $('#btn-game-guide');
  if (guide) {
    let holdTimer = null;
    let holdFired = false;
    const cancelHold = () => { if (holdTimer) { clearTimeout(holdTimer); holdTimer = null; } };
    guide.addEventListener('pointerdown', () => {
      if (!S.memberView) return;
      holdFired = false;
      cancelHold();
      holdTimer = setTimeout(() => {
        holdFired = true;
        S.memberView = false;
        document.body.classList.remove('member-view');
        S.actionSig = '';
        toast('已返回测试台视角', 'good');
      }, 900);
    });
    guide.addEventListener('pointerup', cancelHold);
    guide.addEventListener('pointercancel', cancelHold);
    guide.addEventListener('pointerleave', cancelHold);
    guide.addEventListener('click', (ev) => {
      if (holdFired) { holdFired = false; ev.preventDefault(); ev.stopPropagation(); return; }
      openGameGuide(true);
    });
  }
}
$$('#host-role-seg .segbtn').forEach((b) => b.addEventListener('click', () => {
  $$('#host-role-seg .segbtn').forEach((x) => x.classList.toggle('on', x === b));
  const h = $('#host-role');
  if (h) h.value = b.dataset.hostrole || 'pending';
}));
$$('#lobby-host-role-seg .segbtn').forEach((b) => b.addEventListener('click', () => setHostRole(b.dataset.hostrole, b)));
// 中途加入开关：房主随时可切（大厅里切换只是预置，对局中立即生效）
$$('#latejoin-seg .segbtn').forEach((b) => b.addEventListener('click', async () => {
  if (!isHost() || !S.room) return;
  const on = b.dataset.latejoin === '1';
  if ((S.room.allowLateJoin !== false) === on) return;
  try {
    await api('/api/latejoin', { code: S.code, id: S.me.id, on });
    S.room.allowLateJoin = on;
    $$('#latejoin-seg .segbtn').forEach((x) => x.classList.toggle('on', x === b));
    toast(on ? '已允许中途加入（新人为观战）' : '已关闭本局中途加入', 'good');
  } catch (e) { toast(e.message, 'bad'); }
}));
$('#btn-rank').addEventListener('click', openRank);
$('#btn-host').addEventListener('click', openHostPanel);
$('#btn-host-lobby') && $('#btn-host-lobby').addEventListener('click', openHostPanel);
$$('.admin-mail-btn').forEach((b) => b.addEventListener('click', openAdminInbox));
setInterval(() => {
  if (S.me && S.code && S.screen !== 'home') api('/api/heartbeat', { code: S.code, id: S.me.id }).catch(() => {});
}, 12000);
$('#btn-gps') && $('#btn-gps').addEventListener('click', calibrateGPS);
$('#btn-loc-guide') && $('#btn-loc-guide').addEventListener('click', () => {
  if ((S.bgGuide || S.locApprox || S.locApproxNative) && window.AndroidBridge && window.AndroidBridge.openLocationSettings) {
    try { window.AndroidBridge.openLocationSettings(); return; } catch (e) {}
  }
  calibrateGPS();
});
$('#btn-rename-lobby') && $('#btn-rename-lobby').addEventListener('click', renameMe);
$('#btn-locate').addEventListener('click', () => {
  if (!S.map) return;
  S.mapFollow = true; S.mapSelfCentered = false; S.lastFollowPos = null; S.mapPauseAt = 0;
  const p = mapFocusAnchor();
  if (p && p.lat != null) S.map.setView(mapLL(p.lat, p.lng), mapZoom());
  else if (S.room && S.room.center) S.map.setView(mapLL(S.room.center.lat, S.room.center.lng), mapZoom());
  else toast('还没有定位', 'bad');
});

/* 独立悬浮的“回收鼠夹”按钮：只在陷阱猫身边有自己没触发的夹子时出现，点一下直接进确认弹窗 */
$('#trap-pick-fab') && $('#trap-pick-fab').addEventListener('click', () => pickTrap());

/* 管理员测试：视角切换 + 偷油按住 + 测试摇杆 */
bindOilHold();
$('#btn-view') && $('#btn-view').addEventListener('click', () => {
  if (!S.room || !S.room.testMode || !isHost()) return;
  const sheet = $('#view-sheet');
  if (!sheet) return;
  const dual = !!S.room.testDual;
  const both = $('#vs-both');
  if (both) both.style.display = dual ? '' : 'none';
  $$('#view-sheet [data-view]').forEach((b) => b.classList.toggle('on', b.dataset.view === S.viewAs));
  sheet.classList.remove('hidden');
});
$$('#view-sheet [data-view]').forEach((b) => b.addEventListener('click', () => {
  const v = b.dataset.view;
  if (v === 'both' && !(S.room && S.room.testDual)) return;
  S.viewAs = v;
  S.viewPlayerId = '';
  S.enemyView = (!S.room.testDual && v !== myTestRole());
  S.actionSig = '';
  S.markerSig = '';
  S.mapFollow = true; S.mapSelfCentered = false; S.lastFollowPos = null;
  $('#view-sheet').classList.add('hidden');
  updateGame();
  // 视角变了必须重连流，服务端才能按猫/鼠视角裁剪隐身与视野
  if (S.room && S.room.testDual && S.es) { try { S.es.close(); } catch (e) {} S.es = null; openStream(); }
  const names = { cat: '猫视角', mouse: '鼠视角', both: '双人台' };
  toast(`已切到${names[v] || v}${S.enemyView ? '（敌方视野，隐身中的对方不会出现）' : ''}`, 'good');
}));

$('#btn-admin-game') && $('#btn-admin-game').addEventListener('click', openAdminGamePanel);
/* 根历史记录：打开弹层后按返回键先退弹层，不直接退出页面 */
try { if (!history.state || !history.state.cmRoot) history.replaceState({ cmRoot: 1, cmScreen: 'home' }, '', location.href); } catch (e) {}

/* 恢复上次的房间 */
(async function resume() {
  if (!S.me) return;
  try {
    await enterRoom(S.me.code, S.me.id, S.me.host);
    toast('已回到房间', 'good');
  } catch (e) {
    store.clear(); S.me = null;
    toast('上次的房间已关闭，重新建房吧');
  }
})();

/* 心跳 */
setInterval(() => {
  if (S.me) api('/api/heartbeat', { code: S.me.code, id: S.me.id }).catch(() => {});
}, 20000);
