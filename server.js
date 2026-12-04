#!/usr/bin/env node
'use strict';
/* 猫鼠游戏 · 局域网服务器（零依赖）
 * 用法：node server.js          # 默认 https://本机IP:3443
 *      node server.js --http    # 纯 http://本机IP:3000（无 GPS，仅调试）
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const http = require('http');
const https = require('https');
const crypto = require('crypto');
const zlib = require('zlib');
const { buildXlsx } = require('./xlsx');
const ROLES = require('./roles');
const createAbilities = require('./abilities');
let LANDCOVER = null;
try { LANDCOVER = require('./landcover'); } catch (e) { LANDCOVER = null; }
const LANDCOVER_BITS = LANDCOVER && LANDCOVER.bits ? Buffer.from(LANDCOVER.bits, 'base64') : null;

const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, 'public');
const CERT_DIR = path.join(ROOT, 'certs');
const PUBLIC_MODE = process.argv.includes('--public');
const USE_TLS = !(PUBLIC_MODE || process.argv.includes('--http'));
const PORT = Number(process.env.PORT) || (PUBLIC_MODE ? 3000 : USE_TLS ? 3443 : 3000);
const ROOM_TTL = 8 * 60 * 60 * 1000;
const MAX_PLAYERS = 50;
// 准备阶段（“老鼠先躲”倒计时）猫的出发圈半径：猫不能走出这个圈，圈外视野全黑
const CAT_HOLD_R = 90;

/* ---------------- 管理员 / 游戏激活码 ----------------
   仓库里不写任何账号密码：用环境变量指定，没指定就每次启动随机生成一个并打印到控制台。
   例：ADMIN_USER=host ADMIN_PASS='your-strong-pass' node server.js */
const ADMIN_USER = process.env.ADMIN_USER || 'admin';
const ADMIN_PASS = process.env.ADMIN_PASS || crypto.randomBytes(9).toString('base64url');
if (!process.env.ADMIN_PASS) {
  console.log('==============================================');
  console.log('[管理员] 未设置 ADMIN_PASS，本次启动的随机密码：' + ADMIN_PASS);
  console.log('[管理员] 账号：' + ADMIN_USER + '；重启会变成新密码，想固定请设置环境变量 ADMIN_PASS');
  console.log('==============================================');
}
const ADMIN_TTL_MS = 12 * 3600 * 1000;
const adminSessions = new Map();   // token -> { at, ip }
const loginFails = new Map();      // ip -> { n, until }
const ACTIVATION_FILE = path.join(__dirname, 'data', 'activation-codes.json');
const activationCodes = new Map(); // code -> { code, createdAt, by, usedAt, room, uid }
function loadActivationCodes() {
  try {
    const arr = JSON.parse(fs.readFileSync(ACTIVATION_FILE, 'utf8'));
    if (Array.isArray(arr)) arr.forEach((x) => {
      if (x && /^CM[A-F0-9]{6}$/.test(String(x.code || ''))) activationCodes.set(x.code, x);
    });
  } catch (e) { /* 首次运行没有文件 */ }
}
function saveActivationCodes() {
  try {
    fs.mkdirSync(path.dirname(ACTIVATION_FILE), { recursive: true });
    const arr = [...activationCodes.values()].sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0)).slice(0, 300);
    fs.writeFileSync(ACTIVATION_FILE, JSON.stringify(arr));
  } catch (e) { /* 忽略磁盘错误 */ }
}
function issueActivationCodes(n) {
  n = Math.max(1, Math.min(20, Number(n) || 1));
  const out = [];
  const t = Date.now();
  let guard = 0;
  while (out.length < n && guard++ < 200) {
    const code = 'CM' + crypto.randomBytes(3).toString('hex').toUpperCase();
    if (activationCodes.has(code)) continue;
    const row = { code, createdAt: t, createdBy: 'admin', usedAt: 0, room: '', uid: '' };
    activationCodes.set(code, row);
    out.push(row);
  }
  saveActivationCodes();
  return out;
}
loadActivationCodes();

function adminTokenValid(t) {
  const s = adminSessions.get(t);
  if (!s) return false;
  if (Date.now() - s.at > ADMIN_TTL_MS) { adminSessions.delete(t); return false; }
  return true;
}
function issueAdminToken(ip) {
  const t = 'a' + crypto.randomBytes(16).toString('hex');
  adminSessions.set(t, { at: Date.now(), ip });
  if (adminSessions.size > 200) {
    for (const [k, v] of adminSessions) if (Date.now() - v.at > ADMIN_TTL_MS) adminSessions.delete(k);
  }
  return t;
}

const rooms = new Map();
const roomArchive = [];   // 最近关闭/过期房间的快照，供管理员查看（最多 50 条）

/* ---------------- 管理员消息箱 ---------------- */
const adminMessages = [];
let adminMsgSeq = 0;
function pushAdminMessage(room, p, type, text) {
  if (!p) return null;
  const t = now();
  // 同一玩家最多 60 秒进一条，避免定位抖动刷屏
  if (t - (p.lastAdminMsgAt || 0) < 60000) return null;
  p.lastAdminMsgAt = t;
  const m = {
    id: 'am' + (++adminMsgSeq), t,
    type: String(type || 'other').slice(0, 16),
    room: room ? room.code : '',
    pid: p.id, name: p.name || '', role: p.r || '',
    text: String(text || '').slice(0, 160),
    acc: p.acc == null ? null : Math.round(p.acc),
    lat: p.lat == null ? null : Math.round(p.lat * 1e6) / 1e6,
    lng: p.lng == null ? null : Math.round(p.lng * 1e6) / 1e6
  };
  adminMessages.unshift(m);
  if (adminMessages.length > 120) adminMessages.length = 120;
  return m;
}

/* ---------------- 设备账号（每台手机自动注册） ---------------- */
const DATA_DIR = path.join(ROOT, 'data');
const ACCOUNTS_FILE = path.join(DATA_DIR, 'accounts.json');
const accounts = new Map();   // deviceToken -> { uid, nick, emoji, createdAt, lastSeen }

const NICK_A = ['夜行', '疾风', '轻羽', '银尾', '橘光', '暗影', '闪电', '薄荷', '焦糖', '星尘',
  '雾隐', '铁爪', '雪球', '黑曜', '琥珀', '青苔', '赤月', '流萤', '荒原', '霓虹', '碎冰', '松果', '海盐', '木槿'];
const NICK_B = ['松鼠', '狸花', '浣熊', '刺猬', '野兔', '山雀', '小鹿', '狐狸', '熊猫', '鼹鼠',
  '白鼬', '水獭', '企鹅', '灰狼', '猫头鹰', '跳蛛', '蜻蜓', '雪貂', '海豹', '柴犬', '考拉', '袋鼠'];

let saveTimer = null;
function saveAccounts() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    try {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      const arr = [...accounts.entries()].slice(-5000);
      fs.writeFileSync(ACCOUNTS_FILE, JSON.stringify(arr));
    } catch (e) { /* 忽略磁盘错误 */ }
  }, 500);
}
function loadAccounts() {
  try {
    const arr = JSON.parse(fs.readFileSync(ACCOUNTS_FILE, 'utf8'));
    arr.forEach(([t, a]) => {
      if (t && a && a.uid && a.nick) accounts.set(t, { ...a, lastSeen: a.lastSeen || 0 });
    });
  } catch (e) { /* 首次运行没有文件 */ }
}
function genNick() {
  for (let i = 0; i < 400; i++) {
    const nick = `${NICK_A[rint(NICK_A.length)]}${NICK_B[rint(NICK_B.length)]}·${10 + rint(90)}`;
    let dup = false;
    accounts.forEach((x) => { if (x.nick === nick) dup = true; });
    if (!dup) return nick;
  }
  return '玩家·' + crypto.randomBytes(2).toString('hex').toUpperCase();
}
function registerAccount(rawToken, emoji) {
  let token = String(rawToken == null ? '' : rawToken).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64);
  if (token.length < 8) token = crypto.randomBytes(12).toString('hex');
  let acc = accounts.get(token);
  if (!acc) {
    acc = {
      uid: 'u' + crypto.randomBytes(6).toString('hex'),
      nick: genNick(),
      emoji: emoji || '🐭',
      createdAt: now(),
      lastSeen: now()
    };
    accounts.set(token, acc);
    saveAccounts();
  } else {
    acc.lastSeen = now();
    if (emoji) acc.emoji = emoji;
  }
  return { token, account: { ...acc, tag: acc.uid.slice(-4).toUpperCase(), needName: isPlaceholderName(acc.nick) } };
}
loadAccounts();

/* ---------------- 工具 ---------------- */
const now = () => Date.now();
const rid = () => crypto.randomBytes(4).toString('hex');
const rint = (n) => Math.floor(Math.random() * n);

function cleanName(s, fb) {
  s = String(s == null ? '' : s).replace(/[<>\r\n\t]/g, '').trim().slice(0, 14);
  return s || fb;
}

/* 判断是否是系统自动生成的占位昵称，例如「夜行水獭·75」 */
function isPlaceholderName(name) {
  const s = String(name == null ? '' : name).trim();
  if (/^玩家[·.．]/.test(s) || s === '玩家' || s === '房主') return true;
  if (!s.includes('·')) return false;
  const a = s.slice(0, s.indexOf('·'));
  const b = s.slice(s.indexOf('·') + 1);
  if (!/^\d{2}$/.test(b)) return false;
  return NICK_A.some((x) => a.startsWith(x)) && NICK_B.some((y) => a.endsWith(y));
}

function cleanRoom(s) {
  return String(s == null ? '' : s).replace(/\D/g, '').slice(0, 6);
}
function num(v, min, max) {
  v = Number(v);
  if (!isFinite(v)) return null;
  if (v < min || v > max) return null;
  return v;
}
function haversine(a, b, c, d) {
  if (a == null || b == null || c == null || d == null) return Infinity;
  const R = 6371000, rad = Math.PI / 180;
  const dLat = (c - a) * rad, dLon = (d - b) * rad;
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(a * rad) * Math.cos(c * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(x)));
}
function shuffle(arr) {
  for (let i = arr.length - 1; i > 0; i--) { const j = rint(i + 1); [arr[i], arr[j]] = [arr[j], arr[i]]; }
  return arr;
}
function clientIp(req) {
  const xf = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return xf || req.socket.remoteAddress || '';
}
function json(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Allow-Methods': 'GET,POST,OPTIONS'
  });
  res.end(body);
}
function readBody(req) {
  return new Promise((resolve) => {
    let data = '', size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > 1e5) { req.destroy(); resolve({}); return; }
      data += c;
    });
    req.on('end', () => {
      try { resolve(JSON.parse(data || '{}')); } catch (e) { resolve({}); }
    });
    req.on('error', () => resolve({}));
  });
}

/* ---------------- 房间 ---------------- */
function initRoleFields(p) {
  p.rc = p.rc || '';
  p.avatar = p.avatar || '';
  p.laserM = 0;
  p.punchM = 0;
  p.punchReady = 0;
  p.shieldUntil = 0;
  p.shieldCharge = 0;
  p.denyUntil = 0;
  p.markedUntil = 0;
  p.markedBy = '';
  p.shelterUsed = 0;
  p.nightUses = 0;
  p.maoChannel = null;
  p.laserMarked = 0;
  p.laserAlertUntil = 0;
  p.laserAlertAt = 0;
  p.repairPointId = null;
  return p;
}

function createRoom(hostName, emoji, uid, hostRole) {
  let code;
  do { code = String(100000 + rint(900000)); } while (rooms.has(code));
  const hostId = rid();
  const spectatorHost = hostRole === 'spectator';
  const room = {
    code, hostId, createdAt: now(), phase: 'lobby', password: '', closedAt: 0, closedBy: '',
    hostRole: spectatorHost ? 'spectator' : 'pending',
    hideSec: 300, durationMin: 60,
    hideEndsAt: 0, endAt: 0, startedAt: 0, oilStartedAt: 0,
    catsCount: 0, catTarget: 0, miceCount: 32, prize: 3, center: null, radius: 300, catchRadius: 20,
      hiddenBonus: null, bonusSeq: 0, broadcast: null, broadcastSeq: 0,
      oilCountSetting: 0, oilSeconds: 0, oilFinalThresholdSetting: 0, oilPositions: [],
      mouseCloakUses: 2, catCloakUses: 3, mouseCloakSeconds: 0, catCloakSeconds: 0, catHuntSeconds: 0, itemIntervalSec: 0,
  itemGapM: 200, itemCloakM: 160, itemHuntM: 200, itemLifeM: 240,
      mouseEscapeJump: 120, uiOpacity: 0.5,
    allowLateJoin: true, boundary: AREA.boundary,
    players: new Map(), chat: [], captures: [], notices: [], noticeSeq: 0,
    pot: 0, items: [], itemSeq: 0, lastItemSpawnAt: 0,
    itemStage: '', lastStageItemAt: 0,
    lifeTaken: false, lifeSpawned: false, lifeSpawnedStage: '',
    clones: [], cloneCaptures: [], cheeseSeq: 0,
    oilPoints: [], oilSeq: 0, oilTotal: 0, oilStolen: 0, winReason: '',
    oilBarrelCount: 0, oilBarrelsDone: 0, oilThreshold: 0, oilOpen: false, finalPhase: false, finalAt: 0, rage: false, rageAt: 0,
    kingDead: 0, kingOilSlowUntil: 0, kingBondR: 60, trapCatchR: 50, viewZoom: 17.5,
    lastCheeseRefreshAt: 0,
    testMode: false, testRole: null, roundStartedAt: 0, escapes: [],
    tune: ROLES.defaultTune(), traps: [], trapSeq: 0, lasers: [], laserSeq: 0,
    decoys: [], decoySeq: 0, vision: null, openFaction: 'both', roleLog: [],
    lifeCutoffNotified: false,
    clients: new Set(), dirty: false, lastPush: 0, lastMsgAt: 0
  };
  const p = {
    id: hostId, uid: uid || null, name: cleanName(hostName, '房主'), emoji: spectatorHost ? '👀' : (emoji === '🐱' ? '🐱' : '🐭'),
    role: 'pending', lat: null, lng: null, acc: null, speed: null,
    joinedAt: now(), lastSeen: now(), captures: 0, catchReadyAt: 0, caught: [], killedBy: null, capturedAt: null,
    ghostUntil: 0, huntUntil: 0, lives: 1, inv: [], lifePicked: false, lifeEarlyPicked: false, lifeLatePicked: false, earlyHuntPicked: false, earlySpecialRolled: false, earlyHuntEligible: false, earlyLifeEligible: false, cloakUses: 0, prize: spectatorHost ? 0 : (room.prize || 3), bonus: 0, guest: spectatorHost, reviving: false, reviveStartedAt: 0,
    deathLat: null, deathLng: null, deathByLat: null, deathByLng: null, deathDist: null,
    spectator: spectatorHost, outAt: spectatorHost ? now() : 0, outBy: spectatorHost ? '房主观战' : null,
    warnings: 0, lastWarnAt: 0, reconnectCheck: false, lastLocState: null,
    escapes: 0, lifeSaves: 0, huntCaptures: 0, itemsPicked: 0, itemsUsed: 0,
    cheese: 0, cheeseEaten: 0, cheeseLost: 0, cheeses: [], skillReadyAt: 0, skillUses: 0,
    oilStolen: 0, oilLastStealAt: 0, oilScore: 0, oilBarrels: 0,
    oilHolding: false, oilHoldUntil: 0, oilPointId: null, oilAuto: false, oilAutoSince: 0, cheeseRefreshAt: 0,
    cloneHits: 0, escapeUntil: 0, escapeNextAt: 0, escapeJumps: 0, escapeHops: 0, escapeGraceUntil: 0, cloneCaughtCount: 0,
    itemStageGranted: '', privateItemId: null, nextPrivateItemAt: 0,
    trail: [], offline: false
  };
  initRoleFields(p);
  room.players.set(hostId, p);
  rooms.set(code, room);
  pushSystem(room, '房间已创建，等大家加入');
  return { room, id: hostId };
}


/* 管理员测试局：不对外分享房间号，直接在管理员附近放陪练，并预置对应道具 */
function grantTestItem(room, p, type) {
  const it = {
    id: 'i' + (++room.itemSeq), type, lat: p.lat, lng: p.lng, active: false,
    spawnedAt: now(), pickedBy: p.id, pickedAt: now(), testGrant: true
  };
  room.items.push(it);
  p.itemsPicked = (p.itemsPicked || 0) + 1;
  if (type === 'life') {
    // 测试发放也遵守“拾取即装备”，不再塞进口袋
    it.usedBy = p.id; it.usedAt = now();
    p.lives = Math.min(2, (p.lives || 0) + 1);
    p.lifePicked = true;
    p.lifeEarlyPicked = true;
    room.lifeSpawned = true;
    room.lifeTaken = true;
    p.itemsUsed = (p.itemsUsed || 0) + 1;
    return;
  }
  if (!p.inv) p.inv = [];
  p.inv.push({ id: it.id, t: type, at: now(), stage: 'early' });
  if (type === 'hunt') p.earlyHuntPicked = true;
}

/* 普通房间的管理员机器人：只在管理员带 token 加人时使用，不影响普通玩家入口。 */
function addAdminTestBot(room, role, rc) {
  role = role === 'cat' ? 'cat' : 'mouse';
  const def = roleDef(rc) || roleDefault(role);
  const center = room.center || { lat: 28.24667, lng: 113.02430 };
  const n = [...room.players.values()].filter((p) => p.testBot && p.role === role).length + 1;
  const a = n * 2.1, r = 8 + (n % 5) * 5;
  const p = initRoleFields({
    id: rid(), uid: null, name: `${def.name}${n}`,
    emoji: roleEmoji(role), role, rc: def.code, avatar: def.code,
    lat: center.lat + (Math.cos(a) * r) / 111320,
    lng: center.lng + (Math.sin(a) * r) / (111320 * Math.cos(center.lat * Math.PI / 180)),
    acc: 5, speed: 0, joinedAt: now(), lastSeen: now(), captures: 0, catchReadyAt: 0,
    caught: [], killedBy: null, capturedAt: null, ghostUntil: 0, huntUntil: 0,
    lives: role === 'cat' ? 0 : livesForRole(room, def.code),
    inv: [], lifePicked: false, lifeEarlyPicked: false, lifeLatePicked: false,
    earlyHuntPicked: false, earlySpecialRolled: false, earlyHuntEligible: false, earlyLifeEligible: false,
    cloakUses: 0, prize: 0, bonus: 0, guest: true, reviving: false, reviveStartedAt: 0,
    deathLat: null, deathLng: null, deathByLat: null, deathByLng: null, deathDist: null,
    spectator: false, outAt: 0, outBy: null, warnings: 0, lastWarnAt: 0, reconnectCheck: false,
    lastLocState: null, escapes: 0, lifeSaves: 0, huntCaptures: 0, itemsPicked: 0, itemsUsed: 0,
    cheese: 0, cheeseEaten: 0, cheeseLost: 0, cheeses: [], skillReadyAt: 0, skillUses: 0,
    oilStolen: 0, oilLastStealAt: 0, oilScore: 0, oilBarrels: 0,
    oilHolding: false, oilHoldUntil: 0, oilPointId: null, oilAuto: false, oilAutoSince: 0,
    cheeseRefreshAt: 0, cloneHits: 0, escapeUntil: 0, escapeNextAt: 0, escapeJumps: 0,
    escapeHops: 0, escapeGraceUntil: 0, cloneCaughtCount: 0,
    itemStageGranted: '', privateItemId: null, nextPrivateItemAt: 0,
    trail: [{ lat: center.lat, lng: center.lng, t: now() }], offline: false, testBot: true, testCtl: ''
  });
  room.players.set(p.id, p);
  if (role === 'mouse' && (room.phase === 'run' || room.phase === 'hide')) refreshCheeseForMouse(room, p, now());
  room.dirty = true;
  return p;
}

function createTestRoom(hostName, emoji, uid, role, lat, lng, acc, catsWant, miceWant, catRcs, mouseRcs, adminRc, hideSec) {
  const { room, id } = createRoom(hostName, emoji, uid);
  const host = room.players.get(id);
  const wantRole = role === 'cat' ? 'cat' : role === 'spectator' ? 'spectator' : 'mouse';
  const adminSpectator = wantRole === 'spectator';
  let center = { lat: Number(lat), lng: Number(lng) };
  let fallback = false;
  if (!isFinite(center.lat) || !isFinite(center.lng) || !inCampus(center.lat, center.lng)) {
    center = { lat: 28.24667, lng: 113.02430 };
    fallback = true;
  }
  // 测试局起点固定选最近的“安全步道”，不直接用真实定位：
  // 真实定位常贴在湖边，摇杆往水面一推就报“靠近水域”，没法测移动和偷黄油
  {
    let safe = null, best = Infinity;
    for (const sp of AREA.spots) {
      const sw = safeSpotWgs(sp);
      if (!pointSafeForItems(room, sw.lat, sw.lng, 1.5, false)) continue;
      const d = haversine(sw.lat, sw.lng, center.lat, center.lng);
      if (d < best) { best = d; safe = { lat: sw.lat, lng: sw.lng }; }
    }
    if (safe) { center = safe; fallback = true; }
  }
  const pickList = (arr, role, max) => (Array.isArray(arr) ? arr : [])
    .filter((c) => roleFaction(String(c)) === role)
    .slice(0, max);
  let catRcList = pickList(catRcs, 'cat', 40);
  const mouseRcList = pickList(mouseRcs, 'mouse', 40);
  const wantCats = Math.max(1, Math.min(MAX_PLAYERS - 1, Number(catsWant) || 1));
  const wantMice = Math.max(1, Math.min(40, Number(miceWant) || 3));
  let catsTotal, miceTotal;
  if (wantRole === 'cat' || wantRole === 'mouse') {
    catsTotal = wantCats;
    miceTotal = wantMice;
  } else {
    catsTotal = wantCats;
    miceTotal = wantMice;
  }
  catsTotal = Math.min(MAX_PLAYERS - 1, catsTotal);
  miceTotal = Math.min(40, miceTotal);
  room.testMode = true;
  room.testRole = wantRole;
  room.testCats = catsTotal;
  room.testMice = miceTotal;
  // 管理员测试局也要能测“老鼠先躲”：设置大于 0 就先进 hide 阶段并给猫写出发圈锚点，
  // 倒计时结束由主循环 beginRunPhase 自动放出猫。
  const hideN = Math.max(0, Math.min(900, Math.round(Number(hideSec) || 0)));
  room.phase = hideN > 0 ? 'hide' : 'run';
  room.hideSec = hideN;
  room.hideEndsAt = now() + hideN * 1000;
  room.oilStartedAt = hideN > 0 ? 0 : now();   // 躲藏期不开始偷油，放出猫时才开
  room.durationMin = 15;
  room.catchRadius = 20;
  room.prize = 3;
  room.allowLateJoin = false;
  room.center = center;
  room.roundStartedAt = now();
  room.startedAt = now();
  room.endAt = now() + hideN * 1000 + room.durationMin * 60000;
  room.lastItemSpawnAt = 0;   // 测试局不预发道具，按正常刷新走到道具旁拾取
  room.catsCount = catsTotal;
  room.catTarget = catsTotal;
  room.miceCount = miceTotal;

  host.role = adminSpectator ? 'pending' : wantRole;
  host.emoji = adminSpectator ? '👀' : roleEmoji(wantRole);
  // 单人测试时，管理员本人就是操控角色：标记 testCtl，激光/拳击等测试技能才能跳过正式局蓄力门槛。
  host.testCtl = adminSpectator ? '' : wantRole;
  if (!adminSpectator) {
    const ac = String(adminRc || '');
    host.rc = (roleFaction(ac) === wantRole) ? ac : roleDefault(wantRole).code;
    host.avatar = host.rc;
  }
  host.lat = center.lat; host.lng = center.lng;
  host.acc = num(acc, 0, 5000) || 5;
  host.ts = now(); host.lastSeen = now(); host.prize = adminSpectator ? 0 : room.prize;
  if (adminSpectator) {
    host.spectator = true;
    host.volunteerSpec = true;   // 管理员本人开观战房：重开后仍然是观战，不要自动参战
    host.outAt = now();
    host.outBy = '管理员观战';
    host.guest = true;
    host.lives = 0;
  }

  const avoid = [{ lat: center.lat, lng: center.lng }];
  // 管理员没有显式点角色时，测试局也要给出 5 种不同的猫和多样的鼠，
  // 不能全部落回 roleDefault('cat'/'mouse') 的 clone/white。
  const fallbackCatCodes = ROLES.CAT_ROLES.map((r) => r.code);
  const fallbackMouseCodes = ROLES.MOUSE_ROLES.map((r) => r.code);
  if (wantRole === 'cat') catRcList = catRcList.filter((c) => String(c) !== host.rc);
  const usedCatCodes = new Set(wantRole === 'cat' ? [host.rc] : []);
  const addBot = (botRole, n, rc) => {
    let code = rc && roleDef(rc) ? (roleDef(rc).code || rc) : '';
    if (!code) {
      if (botRole === 'cat') {
        code = fallbackCatCodes.find((c) => !usedCatCodes.has(c)) || fallbackCatCodes[(n - 1) % fallbackCatCodes.length];
      } else {
        code = fallbackMouseCodes[(n - 1) % fallbackMouseCodes.length];
      }
    }
    if (botRole === 'cat') usedCatCodes.add(code);
    const minD = botRole === 'mouse' ? 8 : 21;
    const maxD = botRole === 'mouse' ? 17 : 30;
    // 测试机器人只落在浅蓝道路/广场：先按 8–17 米，再逐圈放大找安全点；
    // 旧的“找不到就按固定角度硬塞”会把测试鼠塞进绿色山体，导致它周围一块奶酪都刷不出来。
    let pos = null;
    for (const [lo, hi] of [[minD, maxD], [6, 26], [4, 40], [3, 60], [2, 85]]) {
      pos = randAround(room, center, avoid, 4, lo, hi, false);
      if (pos) break;
    }
    if (!pos) {
      for (let i = 0; i < 160; i++) {
        const ang = Math.random() * Math.PI * 2;
        const d = 3 + Math.random() * 82;
        const la = center.lat + (d * Math.cos(ang)) / 111132;
        const lo = center.lng + (d * Math.sin(ang)) / (111132 * Math.cos(center.lat * Math.PI / 180));
        if (!pointSafeForItems(room, la, lo, 1.5, false)) continue;
        if (avoid.some((x) => haversine(la, lo, x.lat, x.lng) < 4)) continue;
        pos = { lat: la, lng: lo };
        break;
      }
    }
    // 极端情况下退回测试者脚下：宁可与测试者重叠，也绝不把机器人放进水里或山里。
    if (!pos) pos = { lat: center.lat, lng: center.lng };
    const def = roleDef(code) || roleDefault(botRole);
    const bp = {
      id: rid(), uid: null, name: `${def.name}${n}`, emoji: roleEmoji(botRole),
      role: botRole, rc: def.code, avatar: def.code, lat: pos.lat, lng: pos.lng, acc: 5, speed: 0,
      joinedAt: now(), lastSeen: now(), captures: 0, catchReadyAt: 0, caught: [], killedBy: null, capturedAt: null,
      ghostUntil: 0, huntUntil: 0, lives: 1, inv: [], lifePicked: false, lifeEarlyPicked: false, lifeLatePicked: false, earlyHuntPicked: false, earlySpecialRolled: false, earlyHuntEligible: false, earlyLifeEligible: false, cloakUses: 0, prize: room.prize, bonus: 0, guest: false, reviving: false, reviveStartedAt: 0,
      deathLat: null, deathLng: null, deathByLat: null, deathByLng: null, deathDist: null,
      spectator: false, outAt: 0, outBy: null, warnings: 0, lastWarnAt: 0, reconnectCheck: false,
      lastLocState: null, escapes: 0, lifeSaves: 0, huntCaptures: 0, itemsPicked: 0, itemsUsed: 0,
      cheese: 0, cheeseEaten: 0, cheeseLost: 0, cheeses: [], skillReadyAt: 0, skillUses: 0,
      oilStolen: 0, oilLastStealAt: 0, oilScore: 0, oilBarrels: 0,
      oilHolding: false, oilHoldUntil: 0, oilPointId: null, oilAuto: false, oilAutoSince: 0, cheeseRefreshAt: 0,
      cloneHits: 0, escapeUntil: 0, escapeNextAt: 0, escapeJumps: 0, escapeHops: 0, escapeGraceUntil: 0, cloneCaughtCount: 0,
    itemStageGranted: '', privateItemId: null, nextPrivateItemAt: 0,
      trail: [{ lat: pos.lat, lng: pos.lng, t: now() }], offline: false, testBot: true
    };
    initRoleFields(bp);
    room.players.set(bp.id, bp);
    avoid.push({ lat: pos.lat, lng: pos.lng });
  };
  room.addTestBot = addBot;
  const catsNeeded = Math.max(0, catsTotal - (wantRole === 'cat' ? 1 : 0));
  const miceNeeded = Math.max(0, miceTotal - (wantRole === 'mouse' ? 1 : 0));
  for (let i = 1; i <= catsNeeded; i++) addBot('cat', i, catRcList[i - 1]);
  for (let i = 1; i <= miceNeeded; i++) addBot('mouse', i, mouseRcList[i - 1]);

  // 猫的出发圈锚点：以各自开局位置为圆心，没坐标就退回房间中心（与正式局一致）
  room.players.forEach((p) => {
    if (p.spectator || p.role !== 'cat') { p.holdLat = null; p.holdLng = null; return; }
    const src = (p.lat != null ? p : (room.center || null));
    p.holdLat = src && src.lat != null ? Number(src.lat) : null;
    p.holdLng = src && src.lng != null ? Number(src.lng) : null;
    p.holdWarn = 0; p.holdWarnAt = 0;
  });

  // 测试局不再预发整套道具：从空口袋开始，走近地图道具自动拾取；额外生命拾取即生效
  host.itemsUsed = 0;
  prepareCheese(room);
  prepareOil(room);
  room.itemStage = 'early'; room.lastStageItemAt = now();
  ensureStageItems(room, 'early', now());
  seedTestItems(room);
  if (wantRole === 'mouse') grantTestCheese(room, host);

  pushSystem(room, `🧪 测试局已开始：${catsTotal} 猫 / ${miceTotal} 鼠（你当${adminSpectator ? '观战者' : wantRole === 'cat' ? '猫' : '鼠'}）`);
  pushSystem(room, adminSpectator
    ? '👀 管理员观战模式：你不在猫鼠名单里，可以拖动地图/摇杆查看全场，不参与抓捕、偷油和分钱'
    : `🕹️ 左下角测试摇杆可移动管理员；${wantRole === 'cat' ? '据点到齐 3 块后会进入终局狂暴' : '奶酪会随你移动刷新，吃满当前阶段门槛（前期 6 块 / 中后期 5 块）即可用逃生本能'}`);
  if (!adminSpectator) pushSystem(room, '🎁 测试局不预发道具：地图会正常刷新，走近 25 米自动拾取；额外生命捡到即生效');
  if (hideN > 0) pushSystem(room, `⏳ 准备阶段：老鼠先躲 ${hideN} 秒，猫被限制在出发圈内（圈外全黑），倒计时结束自动放出`);
  return { room, id, cats: catsTotal, mice: miceTotal, fallback, center, role: wantRole };
}

/* 2.0 总测试：管理员同时操控一只猫和一只鼠，双摇杆、可随时换角色、无导航 */
function createDualTestRoom(hostName, emoji, uid, lat, lng, acc, catRc, mouseRc, catsWant, miceWant, catRcs, mouseRcs, hideSec) {
  const { room, id } = createRoom(hostName, emoji, uid, 'spectator');
  const host = room.players.get(id);
  let center = { lat: Number(lat), lng: Number(lng) };
  if (!isFinite(center.lat) || !isFinite(center.lng) || !inCampus(center.lat, center.lng)) {
    center = { lat: 28.24667, lng: 113.02430 };
  }
  {
    let safe = null, best = Infinity;
    for (const sp of AREA.spots) {
      const sw = safeSpotWgs(sp);
      if (!pointSafeForItems(room, sw.lat, sw.lng, 1.5, false)) continue;
      const d = haversine(sw.lat, sw.lng, center.lat, center.lng);
      if (d < best) { best = d; safe = { lat: sw.lat, lng: sw.lng }; }
    }
    if (safe) center = safe;
  }
  room.testMode = true;
  room.testDual = true;
  const hideN = Math.max(0, Math.min(900, Math.round(Number(hideSec) || 0)));
  room.phase = hideN > 0 ? 'hide' : 'run';
  room.hideSec = hideN;
  room.hideEndsAt = now() + hideN * 1000;
  room.oilStartedAt = hideN > 0 ? 0 : now();
  room.durationMin = 30;
  room.catchRadius = 20;
  room.allowLateJoin = false;
  room.center = center;
  room.roundStartedAt = now();
  room.startedAt = now();
  room.endAt = now() + hideN * 1000 + 30 * 60000;
  room.lastItemSpawnAt = 0;
  const catsTotal = Math.max(1, Math.min(MAX_PLAYERS - 1, Number(catsWant) || 1));
  const miceTotal = Math.max(1, Math.min(40, Number(miceWant) || 1));
  room.catsCount = catsTotal;
  room.catTarget = catsTotal;
  room.miceCount = miceTotal;

  host.spectator = true; host.guest = true; host.lives = 0;
  host.outAt = now(); host.outBy = '总测试控制台';
  host.testCtl = '';

  const mk = (role, rc, offLat, offLng, name, ctl) => {
    const def = roleDef(rc) || roleDef(role === 'cat' ? 'clone' : 'white');
    const p = initRoleFields({
      id: rid(), uid: null, name, emoji: roleEmoji(role), role, rc: def.code, avatar: def.code,
      lat: center.lat + offLat, lng: center.lng + offLng, acc: 5, speed: 0,
      joinedAt: now(), lastSeen: now(), captures: 0, catchReadyAt: 0, caught: [], killedBy: null, capturedAt: null,
      ghostUntil: 0, huntUntil: 0, lives: role === 'cat' ? 0 : livesForRole(room, def.code),
      inv: [], lifePicked: false, lifeEarlyPicked: false, lifeLatePicked: false, earlyHuntPicked: false,
      earlySpecialRolled: false, earlyHuntEligible: false, earlyLifeEligible: false, cloakUses: 0,
      prize: 0, bonus: 0, guest: true, reviving: false, reviveStartedAt: 0,
      deathLat: null, deathLng: null, deathByLat: null, deathByLng: null, deathDist: null,
      spectator: false, outAt: 0, outBy: null, warnings: 0, lastWarnAt: 0, reconnectCheck: false,
      lastLocState: null, escapes: 0, lifeSaves: 0, huntCaptures: 0, itemsPicked: 0, itemsUsed: 0,
      cheese: 0, cheeseEaten: 0, cheeseLost: 0, cheeses: [], skillReadyAt: 0, skillUses: 0,
      oilStolen: 0, oilLastStealAt: 0, oilScore: 0, oilBarrels: 0,
      oilHolding: false, oilHoldUntil: 0, oilPointId: null, oilAuto: false, oilAutoSince: 0, cheeseRefreshAt: 0,
      cloneHits: 0, escapeUntil: 0, escapeNextAt: 0, escapeJumps: 0, escapeHops: 0, escapeGraceUntil: 0, cloneCaughtCount: 0,
      itemStageGranted: '', privateItemId: null, nextPrivateItemAt: 0,
      trail: [{ lat: center.lat + offLat, lng: center.lng + offLng, t: now() }], offline: false,
      testCtl: ctl ? role : '', testBot: !ctl
    });
    room.players.set(p.id, p);
    return p;
  };
  const catList = Array.isArray(catRcs) ? catRcs.filter((c) => roleFaction(String(c)) === 'cat') : [];
  const mouseList = Array.isArray(mouseRcs) ? mouseRcs.filter((c) => roleFaction(String(c)) === 'mouse') : [];
  const catCode = catRc || catList[0] || 'clone';
  const mouseCode = mouseRc || mouseList[0] || 'white';
  const cat = mk('cat', catCode, 0.00018, 0.00018, `${(roleDef(catCode) || roleDef('clone')).name}1`, true);
  const mouse = mk('mouse', mouseCode, -0.00018, -0.00018, `${(roleDef(mouseCode) || roleDef('white')).name}1`, true);
  room.testCatId = cat.id;
  room.testMouseId = mouse.id;
  // 总测试也可以加陪练：多出来的猫/鼠只作为目标，不占双摇杆
  const CAT_CODES = ['clone', 'nightmare', 'mao', 'trap', 'laser'];
  const MOUSE_CODES = ['white', 'shy', 'engineer', 'southern', 'toy', 'king'];
  for (let i = 1; i < catsTotal; i++) {
    const a = (i * 2.1) % 6.28, r = 8 + (i % 5) * 6;
    const code = catList[i] || CAT_CODES[i % CAT_CODES.length];
    mk('cat', code, (Math.cos(a) * r) / 111320, (Math.sin(a) * r) / (111320 * Math.cos(center.lat * Math.PI / 180)), `${(roleDef(code) || roleDef('clone')).name}${i + 1}`, false);
  }
  for (let i = 1; i < miceTotal; i++) {
    const a = (i * 2.4) % 6.28, r = 6 + (i % 6) * 6;
    const code = mouseList[i] || MOUSE_CODES[i % MOUSE_CODES.length];
    mk('mouse', code, (Math.cos(a) * r) / 111320, (Math.sin(a) * r) / (111320 * Math.cos(center.lat * Math.PI / 180)), `${(roleDef(code) || roleDef('white')).name}${i + 1}`, false);
  }
  // 总测试同样不预发道具：从空口袋开始，地图正常刷新，走近自动拾取
  cat.inv = []; mouse.inv = [];
  // 设置躲藏时长时，猫也受出发圈限制（与正式局一致），锚点取各自开局位置
  room.players.forEach((p) => {
    if (p.spectator || p.role !== 'cat') { p.holdLat = null; p.holdLng = null; return; }
    const src = (p.lat != null ? p : (room.center || null));
    p.holdLat = src && src.lat != null ? Number(src.lat) : null;
    p.holdLng = src && src.lng != null ? Number(src.lng) : null;
    p.holdWarn = 0; p.holdWarnAt = 0;
  });

  prepareCheese(room);
  prepareOil(room);
  room.itemStage = 'early'; room.lastStageItemAt = now();
  ensureStageItems(room, 'early', now());
  seedTestItems(room);
  pushSystem(room, '🧪 总测试已开始：左摇杆控制猫、右摇杆控制鼠，可在测试台随时切换角色');
  if (hideN > 0) pushSystem(room, `⏳ 准备阶段：老鼠先躲 ${hideN} 秒，猫被限制在出发圈内（圈外全黑），倒计时结束自动放出`);
  return { room, id, center, catId: cat.id, mouseId: mouse.id };
}

/* 清掉一间房里残留的测试局痕迹（testMode / 双角色操控 / 测试定向角色 / 陪练人机）。
   同一个房间码从「总测试」重开回大厅、或直接开正式局时，必须调用，
   否则房主的界面会继续按测试台渲染（出现猫、鼠两块操作面板），
   陪练人机也会被算进正式局人数。 */
function clearTestRoomState(room) {
  if (!room) return;
  room.testMode = false;
  room.testRole = null;
  room.testDual = false;
  room.testCats = 0;
  room.testMice = 0;
  room.testCatId = '';
  room.testMouseId = '';
  room._rowCache = null;   // 名单有变化，清掉 500ms 行缓存，否则下一次 state 还会带出已删的测试角色
  if (!room.players) return;
  for (const [id, p] of [...room.players.entries()]) {
    // 陪练人机（testBot）和双摇杆测试里被直接操控的猫/鼠（testCtl）都不是真实玩家，
    // 回大厅或正式开局时必须移除，否则会被算成参战人数、还会顶着「分身猫1」这种名字进局。
    const testActor = !!(p.testBot || (p.testCtl && id !== room.hostId));
    if (testActor) { room.players.delete(id); continue; }
    p.testCtl = '';
    p.testMouse = false;
  }
  room._rowCache = null;
}

function getRoom(code) { return rooms.get(cleanRoom(code)); }

/* 同一 uid 只允许待在一个“还在进行/等待开局”的房间里。
   ended / closed 房间不再占用账号，避免打完一局后无法进下一局。 */
function activeRoomForUid(uid, exceptCode) {
  uid = String(uid || '');
  if (!uid) return null;
  const phaseText = { lobby: '等待开局', hide: '准备阶段', run: '游戏中' };
  for (const [code, room] of rooms) {
    if (code === exceptCode || room.closedAt) continue;
    if (room.phase !== 'lobby' && room.phase !== 'hide' && room.phase !== 'run') continue;
    for (const p of room.players.values()) {
      if (p.uid !== uid) continue;
      return { room, code, phase: room.phase, phaseText: phaseText[room.phase] || '房间中' };
    }
  }
  return null;
}

function roomSummary(room) {
  const ps = [...room.players.values()];
  const scores = room.phase === 'ended' ? scorePlayers(room) : [];
  return {
    code: room.code,
    hostName: (ps.find((p) => p.id === room.hostId) || {}).name || '房主',
    hostId: room.hostId,
    createdAt: room.createdAt,
    startedAt: room.startedAt || room.roundStartedAt || 0,
    endedAt: room.endedAt || 0,
    phase: room.phase,
    closed: !!room.closedAt,
    closedAt: room.closedAt || 0,
    closedBy: room.closedBy || '',
    players: ps.length,
    cats: ps.filter((p) => p.role === 'cat' && !p.spectator).length,
    mice: ps.filter((p) => p.role === 'mouse' && !p.spectator).length,
    online: ps.filter((p) => now() - (p.lastSeen || 0) < 45000).length,
    winner: room.winner || '',
    winReason: room.winReason || '',
    prize: Math.round(sumPrize(room) * 100) / 100,
    oil: {
      barrelsDone: room.oilBarrelsDone || 0,
      barrelCount: room.oilBarrelCount || 0,
      stolen: Math.round((room.oilStolen || 0) * 10) / 10,
      total: Math.round((room.oilTotal || 0) * 10) / 10
    },
    captures: (room.captures || []).length,
    topScores: scores.slice(0, 3).map((x) => ({ name: x.name, role: x.role, rc: x.rc || '', total: x.total, roleWeight: x.roleWeight, roleBonus: x.roleBonus, prize: x.prize == null ? null : x.prize }))
  };
}

function roomData(room) {
  const ps = [...room.players.values()];
  const scores = scorePlayers(room);
  return {
    summary: roomSummary(room),
    players: ps.map((p) => ({
      id: p.id, emoji: p.emoji || '', rc: p.rc || '',
      name: p.name, role: p.role, online: now() - (p.lastSeen || 0) < 45000,
      spectator: !!p.spectator, guest: !!p.guest, prize: Math.round((p.prize || 0) * 100) / 100,
      bonus: Math.round((p.bonus || 0) * 100) / 100,
      captures: p.captures || 0, cheeseEaten: p.cheeseEaten || 0,
      oilStolen: Math.round((p.oilStolen || 0) * 10) / 10,
      outAt: p.outAt || 0, outBy: p.outBy || ''
    })),
    scores: scores.map((x) => ({ name: x.name, role: x.role, rc: x.rc || '', guest: !!x.guest, total: x.total, roleWeight: x.roleWeight, roleBonus: x.roleBonus, weight: x.weight, coef: x.coef, outZero: !!x.outZero, prize: Math.round((x.prize || 0) * 100) / 100, detail: x.detail })),
    captures: (room.captures || []).slice(-50),
    chat: (room.chat || []).slice(-30)
  };
}

function archiveRoom(room) {
  if (!room || !room.code) return;
  try {
    const snap = roomData(room);
    snap.archivedAt = now();
    roomArchive.unshift(snap);
    if (roomArchive.length > 50) roomArchive.length = 50;
  } catch (e) { /* ignore */ }
}

function closeRoom(room, by, note) {
  if (!room) return null;
  if (room.phase === 'run' || room.phase === 'hide') {
    const result = endWinnerFor(room);
    endGame(room, result.winner, result.reason);
  } else if (room.phase !== 'ended') {
    room.phase = 'ended';
    room.endedAt = now();
    room.winner = '';
    room.winReason = 'closed';
    room.prizePool = Math.round(sumPrize(room));
  }
  // 房主退出/管理员关房：无论是不是刚结束，都要改成真正的“关闭”，并标记关闭来源
  const changed = !room.closedAt || room.closedBy !== (by || 'admin');
  room.closedAt = room.closedAt || now();
  room.closedBy = by || 'admin';
  room.allowLateJoin = false;
  if (changed) {
    pushSystem(room, note || '🔒 房间已关闭，本房间不再接受加入');
    // 关房是最后一条状态：强制写一次，然后主动结束所有 SSE，避免客户端无限重连占资源。
    broadcast(room, { force: true });
  }
  endRoomClients(room);
  return roomSummary(room);
}

/* 自动清理：长时间未开局的房间、测试房、房主已离开的房间 */
const LOBBY_AUTO_CLOSE_MS = Number(process.env.LOBBY_AUTO_CLOSE_MS) || 30 * 60 * 1000;
const TEST_LOBBY_AUTO_CLOSE_MS = Number(process.env.TEST_LOBBY_AUTO_CLOSE_MS) || 10 * 60 * 1000;
const HOST_GONE_AUTO_CLOSE_MS = Number(process.env.HOST_GONE_AUTO_CLOSE_MS) || 20 * 60 * 1000;
const HOST_STREAM_GONE_MS = Number(process.env.HOST_STREAM_GONE_MS) || 20 * 60 * 1000;
const PURGE_CLOSED_MS = Number(process.env.PURGE_CLOSED_MS) || 15 * 60 * 1000;
function autoCloseStaleLobbies() {
  const t = now();
  rooms.forEach((room, code) => {
    // 已结束/已关闭的房间只保留一段时间给结算页和管理员看，之后归档释放
    if (room.closedAt) {
      if (t - (room.closedAt || t) > PURGE_CLOSED_MS) {
        archiveRoom(room);
        endRoomClients(room);
        rooms.delete(code);
      }
      return;
    }
    if (room.phase === 'ended') return;
    const host = room.players.get(room.hostId);
    const age = t - (room.createdAt || t);
    const hostSeen = host ? (host.lastSeen || host.joinedAt || 0) : 0;
    const hostGone = !host || (hostSeen > 0 && t - hostSeen > HOST_GONE_AUTO_CLOSE_MS);
    const hostStream = !!(host && [...room.clients].some((c) => c.id === host.id));
    const hostPageGone = !!(host && !hostStream && hostSeen > 0 && t - hostSeen > HOST_STREAM_GONE_MS);
    let note = '';
    // 房主已经关页面/退出但没点“退出”：页面断开 20 分钟就关房，避免首页看到“人不在房间但房间还开着”
    if (hostPageGone) note = '⏳ 房主已离开页面超过 20 分钟，房间自动关闭';
    // 房主退出/失联超过阈值：无论大厅还是游戏中都自动关房，避免“房主走了但房间还挂着”
    else if (hostGone && age > HOST_GONE_AUTO_CLOSE_MS) note = '⏳ 房主已离开超过 20 分钟，房间已自动关闭';
    else if (room.phase !== 'lobby') return;
    else if (room.testMode && age > TEST_LOBBY_AUTO_CLOSE_MS) note = '⏳ 测试房间超过 10 分钟未开局，已自动关闭';
    else if (age > LOBBY_AUTO_CLOSE_MS) note = '⏳ 房间超过 30 分钟未开局，已自动关闭';
    if (!note) return;
    closeRoom(room, 'auto', note);
  });
}
const AUTO_CLOSE_CHECK_MS = Number(process.env.AUTO_CLOSE_CHECK_MS) || 60 * 1000;
setInterval(autoCloseStaleLobbies, AUTO_CLOSE_CHECK_MS);

function joinRoom(room, name, emoji, uid, opts) {
  opts = opts || {};
  if (room.closedAt) return { err: '房间已被管理员关闭' };
  if (room.players.size >= MAX_PLAYERS) return { err: `房间人数已满（${MAX_PLAYERS} 人上限）` };
  if (room.phase === 'ended') return { err: '这局已经结束了，请让房主开新局' };
  // 同一台手机重复进房：直接复用原来的身份（保留角色、抓捕数）
  if (uid) {
    const exist = [...room.players.values()].find((x) => x.uid === uid);
    if (exist) {
      exist.lastSeen = now(); exist.offline = false; exist.reconnectCheck = true;
      if (name) exist.name = cleanName(name, exist.name);
      return { id: exist.id, rejoined: true, spectator: !!exist.spectator };
    }
    const other = activeRoomForUid(uid, room.code);
    if (other) {
      return { err: `这个账号已在房间 ${other.code}（${other.phaseText}）。同一账号只能进入一个房间，请先退出原房间再来加入。` };
    }
  }
  // 游戏已经开始时，新加入者只能观战：不分配猫/鼠、不交入场费、不参与分钱。
  // 但房主可以在设置里关掉「允许中途加入」，关了就必须拦住，否则这个开关形同虚设。
  const midGame = room.phase !== 'lobby';
  if (midGame && room.allowLateJoin === false && !opts.force) {
    return { err: '房主已关闭本局的中途加入，等下局再进吧' };
  }
  const asSpectator = !!opts.spectator || midGame;
  const p = {
    id: rid(), uid: uid || null, name: cleanName(name, '玩家'), emoji: roleEmoji(asSpectator ? 'pending' : (room.phase === 'lobby' ? 'pending' : 'mouse')),
    role: 'pending',
    lat: null, lng: null, acc: null, speed: null,
    joinedAt: now(), lastSeen: now(), captures: 0, catchReadyAt: 0, caught: [], killedBy: null, capturedAt: null,
    ghostUntil: 0, huntUntil: 0, lives: 0, inv: [], lifePicked: false, lifeEarlyPicked: false, lifeLatePicked: false, earlyHuntPicked: false, earlySpecialRolled: false, earlyHuntEligible: false, earlyLifeEligible: false, cloakUses: 0,
    prize: asSpectator ? 0 : (room.prize || 3), bonus: 0, guest: !!asSpectator, reviving: false, reviveStartedAt: 0,
    deathLat: null, deathLng: null, deathByLat: null, deathByLng: null, deathDist: null,
    spectator: asSpectator, outAt: asSpectator ? now() : 0, outBy: asSpectator ? '' : null,
    warnings: 0, lastWarnAt: 0, reconnectCheck: false, lastLocState: null,
    escapes: 0, lifeSaves: 0, huntCaptures: 0, itemsPicked: 0, itemsUsed: 0,
    cheese: 0, cheeseEaten: 0, cheeseLost: 0, cheeses: [], skillReadyAt: 0, skillUses: 0,
    oilStolen: 0, oilLastStealAt: 0, oilScore: 0, oilBarrels: 0,
    oilHolding: false, oilHoldUntil: 0, oilPointId: null, oilAuto: false, oilAutoSince: 0, cheeseRefreshAt: 0,
    cloneHits: 0, escapeUntil: 0, escapeNextAt: 0, escapeJumps: 0, escapeHops: 0, escapeGraceUntil: 0, cloneCaughtCount: 0,
    itemStageGranted: '', privateItemId: null, nextPrivateItemAt: 0,
    trail: [], offline: false
  };
  initRoleFields(p);
  room.players.set(p.id, p);
  room._rowCache = null;   // 名单变了，清掉 500ms 行缓存，否则新加入的人要等半秒才出现在成员列表
  pushSystem(room, asSpectator
    ? `👀 ${p.emoji || '👀'} ${p.name} 加入观战（本局已开始，不参与游戏、不交入场费）`
    : `${p.emoji} ${p.name} 加入了`);
  return { id: p.id, spectator: asSpectator };
}

/* ---------------- 道具系统 ---------------- */
const ITEMS = {
  cloak: { label: '隐身斗篷', icon: '👻', desc: '前期主要刷新，中后期也会刷新；前期默认隐身 8 秒、中后期 10 秒。鼠默认一局最多用 2 次、可同时在口袋放 2 个；猫默认最多 3 次。各自达到上限后不再刷新，隐身刷新/重刷间隔 90 秒（房主/管理员可调时长）', roles: ['cat', 'mouse'], weight: 4 },
  life: { label: '额外生命', icon: '💖', desc: '前期 50% 概率刷 1 条，且只刷在离拾取者至少 120 米的位置；前期没捡会在中后期撤掉，中后期再补 1 条，每鼠同时最多 2 条命。拾取立即装备，狂暴终局额外生命值失效', roles: ['mouse'], weight: 4 },
  hunt: { label: '狩猎本能', icon: '🎯', desc: '前期低概率刷新、持续 15 秒；中后期正常刷新、持续 20 秒；抓捕半径 20→40 米，猫不限使用次数。每位玩家地图同种道具最多显示 3 个', roles: ['cat'], weight: 4 }
};
/* ===== 活动范围：由房主自己在地图上圈定，代码里不写死任何学校/地点坐标 =====
   data/area.json（坐标为 GCJ-02，与高德底图一致）：
   {
     "name": "活动范围",
     "boundary": [[lat,lng], ...],           // 必填，>=3 个点，顺时针/逆时针都行
     "water":    [[[lat,lng], ...], ...],    // 可选，水面（不刷道具、靠近提醒）
     "green":    [[[lat,lng], ...], ...],    // 可选，林地/山体（不刷道具）
     "spots":    [[lat,lng], ...]            // 可选，黄油候选锚点，不填就自动铺网格
   }
   没有任何配置文件时：以 AREA_LAT / AREA_LNG（默认 0,0）为中心，生成边长 AREA_SIZE 米
   （默认 400 米）的方形范围，保证开箱就能跑；房主进设置「📍 以我为中心生成范围」
   或「✏️ 圈定边界」后会把结果写回 data/area.json，下次开房直接复用。 */
const AREA_FILE = path.join(DATA_DIR, 'area.json');
const LEGACY_BOUNDARY_FILE = path.join(DATA_DIR, 'campus-boundary.json');
const AREA_SIZE_M = Math.max(100, Math.min(3000, Number(process.env.AREA_SIZE) || 400));
const AREA_NAME = process.env.AREA_NAME || '活动范围';

function squarePoly(lat, lng, size) {
  const dLat = (size / 2) / 110540;
  const dLng = (size / 2) / Math.max(1, 111320 * Math.cos((lat * Math.PI) / 180));
  return [
    [lat - dLat, lng - dLng],
    [lat - dLat, lng + dLng],
    [lat + dLat, lng + dLng],
    [lat + dLat, lng - dLng]
  ];
}
/* 在范围里自动铺一层锚点：间距按范围大小自适应，离边界留 45 米，最多 400 个 */
function spotsGrid(poly, gapM) {
  if (!Array.isArray(poly) || poly.length < 3) return [];
  let minLat = 90, maxLat = -90, minLng = 180, maxLng = -180;
  for (const p of poly) {
    minLat = Math.min(minLat, p[0]); maxLat = Math.max(maxLat, p[0]);
    minLng = Math.min(minLng, p[1]); maxLng = Math.max(maxLng, p[1]);
  }
  const kx = Math.max(1, 111320 * Math.cos(((minLat + maxLat) / 2 * Math.PI) / 180));
  const spanM = Math.max((maxLat - minLat) * 110540, (maxLng - minLng) * kx);
  const gap = Math.max(30, Number(gapM) || Math.round(spanM / 8) || 60);
  const out = [];
  for (let la = minLat; la <= maxLat + 1e-9; la += gap / 110540) {
    for (let ln = minLng; ln <= maxLng + 1e-9; ln += gap / kx) {
      if (!pointInPoly(la, ln, poly)) continue;
      if (distToPoly(la, ln, poly) < 45) continue;
      out.push([Math.round(la * 1e6) / 1e6, Math.round(ln * 1e6) / 1e6]);
      if (out.length >= 400) return out;
    }
  }
  return out;
}
function cleanPolyList(list) {
  if (!Array.isArray(list)) return [];
  return list
    .filter((poly) => Array.isArray(poly) && poly.length >= 3)
    .map((poly) => poly.map((p) => [Number(p[0]), Number(p[1])]))
    .filter((poly) => poly.every((p) => isFinite(p[0]) && isFinite(p[1])));
}
function readAreaFile(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return null; }
}
/* 边界合法性：不绑定任何具体城市，只做几何合理性检查（0.02–50 km²，单边 < 12 km） */
function validBoundaryPoints(points) {
  if (!Array.isArray(points) || points.length < 3 || points.length > 120) return false;
  let minLat = 90, maxLat = -90, minLng = 180, maxLng = -180;
  for (const pt of points) {
    if (!Array.isArray(pt) || pt.length < 2) return false;
    const lat = Number(pt[0]), lng = Number(pt[1]);
    if (!isFinite(lat) || !isFinite(lng)) return false;
    if (lat < -85 || lat > 85 || lng < -180 || lng > 180) return false;
    minLat = Math.min(minLat, lat); maxLat = Math.max(maxLat, lat);
    minLng = Math.min(minLng, lng); maxLng = Math.max(maxLng, lng);
  }
  const area = polygonAreaM2(points);
  if (area < 20000 || area > 50000000) return false;
  if ((maxLat - minLat) < 0.0004 || (maxLng - minLng) < 0.0004) return false;
  if ((maxLat - minLat) > 0.09 || (maxLng - minLng) > 0.12) return false;
  return true;
}
/* 房主手动指定的黄油坐标：越界/落水/落林地一律拒绝 */
function normalizeOilPositions(room, raw) {
  if (!Array.isArray(raw)) return { err: '黄油位置格式不对' };
  if (raw.length > 24) return { err: '最多只能设置 24 个黄油位置' };
  const pts = [];
  for (let i = 0; i < raw.length; i++) {
    const pt = raw[i];
    const lat = Array.isArray(pt) ? Number(pt[0]) : Number(pt && pt.lat);
    const lng = Array.isArray(pt) ? Number(pt[1]) : Number(pt && pt.lng);
    if (!isFinite(lat) || !isFinite(lng)) return { err: `第 ${i + 1} 个黄油位置无效` };
    if (lakeDist(lat, lng) < 1.5) return { err: `第 ${i + 1} 个黄油位置落在水面上` };
    if (oilPointBlocked(lat, lng)) return { err: `第 ${i + 1} 个黄油位置落在水面或林地上` };
    pts.push([Math.round(lat * 1e6) / 1e6, Math.round(lng * 1e6) / 1e6]);
  }
  return { pts };
}
function loadAreaConfig() {
  const raw = readAreaFile(AREA_FILE);
  const rawPts = raw && (Array.isArray(raw) ? raw : raw.boundary || raw.points);
  if (validBoundaryPoints(rawPts)) {
    const boundary = rawPts.map((p) => [Math.round(Number(p[0]) * 1e6) / 1e6, Math.round(Number(p[1]) * 1e6) / 1e6]);
    const spots = Array.isArray(raw.spots)
      ? raw.spots.filter((p) => Array.isArray(p) && isFinite(Number(p[0])) && isFinite(Number(p[1])))
          .map((p) => [Number(p[0]), Number(p[1])])
      : [];
    return {
      name: String(raw.name || AREA_NAME),
      boundary,
      water: cleanPolyList(raw.water),
      green: cleanPolyList(raw.green),
      spots: spots.length ? spots : spotsGrid(boundary, 0),
      configured: true
    };
  }
  // 兼容旧版只存了边界点的文件（不再带任何默认地点坐标）
  const legacy = readAreaFile(LEGACY_BOUNDARY_FILE);
  const legacyPts = legacy && (Array.isArray(legacy) ? legacy : legacy.points);
  if (validBoundaryPoints(legacyPts)) {
    const boundary = legacyPts.map((p) => [Math.round(Number(p[0]) * 1e6) / 1e6, Math.round(Number(p[1]) * 1e6) / 1e6]);
    return { name: AREA_NAME, boundary, water: [], green: [], spots: spotsGrid(boundary, 0), configured: true };
  }
  const lat = Number(process.env.AREA_LAT) || 0;
  const lng = Number(process.env.AREA_LNG) || 0;
  const boundary = squarePoly(lat, lng, AREA_SIZE_M);
  return { name: AREA_NAME, boundary, water: [], green: [], spots: spotsGrid(boundary, 0), configured: false };
}
function saveAreaConfig(patch) {
  AREA = Object.assign({}, AREA, patch || {}, { configured: true });
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(AREA_FILE, JSON.stringify({
      name: AREA.name,
      boundary: AREA.boundary,
      water: AREA.water,
      green: AREA.green,
      spots: AREA.spots,
      updatedAt: Date.now()
    }, null, 2));
  } catch (e) { console.warn('[AREA] save failed', e.message); }
}
/* 以某个点为中心重建范围（房主点「以我为中心生成范围」时调用） */
function setAreaByCenter(lat, lng, size) {
  const boundary = squarePoly(lat, lng, Math.max(100, Math.min(3000, Number(size) || AREA_SIZE_M)));
  const spots = spotsGrid(boundary, 0);
  saveAreaConfig({ boundary, spots, water: [], green: [], name: AREA.name || AREA_NAME });
  return { boundary, spots };
}
let AREA = loadAreaConfig();
function wgs2gcj(lat, lng) {
  const a = 6378245.0, ee = 0.00669342162296594323;
  const out = lng < 72.004 || lng > 137.8347 || lat < 0.8293 || lat > 55.8271;
  if (out) return { lat, lng };
  const tfLat = (x, y) => {
    let r = -100.0 + 2.0 * x + 3.0 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * Math.sqrt(Math.abs(x));
    r += (20.0 * Math.sin(6.0 * x * Math.PI) + 20.0 * Math.sin(2.0 * x * Math.PI)) * 2.0 / 3.0;
    r += (20.0 * Math.sin(y * Math.PI) + 40.0 * Math.sin(y / 3.0 * Math.PI)) * 2.0 / 3.0;
    r += (160.0 * Math.sin(y / 12.0 * Math.PI) + 320 * Math.sin(y * Math.PI / 30.0)) * 2.0 / 3.0;
    return r;
  };
  const tfLng = (x, y) => {
    let r = 300.0 + x + 2.0 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * Math.sqrt(Math.abs(x));
    r += (20.0 * Math.sin(6.0 * x * Math.PI) + 20.0 * Math.sin(2.0 * x * Math.PI)) * 2.0 / 3.0;
    r += (20.0 * Math.sin(x * Math.PI) + 40.0 * Math.sin(x / 3.0 * Math.PI)) * 2.0 / 3.0;
    r += (150.0 * Math.sin(x / 12.0 * Math.PI) + 300.0 * Math.sin(x / 30.0 * Math.PI)) * 2.0 / 3.0;
    return r;
  };
  const dLat = tfLat(lng - 105.0, lat - 35.0);
  const dLng = tfLng(lng - 105.0, lat - 35.0);
  const radLat = lat / 180.0 * Math.PI;
  let magic = Math.sin(radLat);
  magic = 1 - ee * magic * magic;
  const sqrtMagic = Math.sqrt(magic);
  return {
    lat: lat + (dLat * 180.0) / ((a * (1 - ee)) / (magic * sqrtMagic) * Math.PI),
    lng: lng + (dLng * 180.0) / (a / sqrtMagic * Math.cos(radLat) * Math.PI)
  };
}
function gcj2wgs(lat, lng) {
  // 高德/GCJ 坐标反算回 WGS84（游戏内部统一用 WGS84 存储）
  let wlat = lat, wlng = lng;
  for (let i = 0; i < 3; i++) {
    const g = wgs2gcj(wlat, wlng);
    wlat += lat - g.lat;
    wlng += lng - g.lng;
  }
  return { lat: wlat, lng: wlng };
}
function safeSpotWgs(sp) { return gcj2wgs(sp[0], sp[1]); }
/* 自绘范围的中心（GCJ 多边形质心换回 WGS，给 room.center 当保底） */
function areaCenterWgs() {
  const poly = AREA.boundary;
  let lat = 0, lng = 0;
  for (const p of poly) { lat += p[0]; lng += p[1]; }
  return gcj2wgs(lat / poly.length, lng / poly.length);
}

function pointInPoly(lat, lng, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const yi = poly[i][0], xi = poly[i][1], yj = poly[j][0], xj = poly[j][1];
    if (((yi > lat) !== (yj > lat)) && (lng < (xj - xi) * (lat - yi) / (yj - yi) + xi)) inside = !inside;
  }
  return inside;
}
function polygonAreaM2(poly) {
  if (!poly || poly.length < 3) return 0;
  const lat0 = poly.reduce((s, p) => s + p[0], 0) / poly.length;
  const kx = 111320 * Math.cos(lat0 * Math.PI / 180), ky = 110540;
  let area = 0;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = (poly[i][1] - poly[0][1]) * kx, yi = (poly[i][0] - poly[0][0]) * ky;
    const xj = (poly[j][1] - poly[0][1]) * kx, yj = (poly[j][0] - poly[0][0]) * ky;
    area += xi * yj - xj * yi;
  }
  return Math.abs(area) / 2;
}
function inCampus(lat, lng) {
  if (lat == null || lng == null) return true;
  const g = wgs2gcj(lat, lng);
  return pointInPoly(g.lat, g.lng, AREA.boundary);
}
const roleEmoji = (r) => (r === 'cat' ? '🐱' : '🐭');

function distToPoly(lat, lng, poly) {
  let min = Infinity;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[j], b = poly[i];
    const kx = Math.cos((lat * Math.PI) / 180) * 111320;
    const x = (lng - a[1]) * kx, y = (lat - a[0]) * 110540;
    const dx = (b[1] - a[1]) * kx, dy = (b[0] - a[0]) * 110540;
    const l2 = dx * dx + dy * dy;
    let t = l2 ? (x * dx + y * dy) / l2 : 0;
    t = Math.max(0, Math.min(1, t));
    const ex = x - dx * t, ey = y - dy * t;
    min = Math.min(min, Math.sqrt(ex * ex + ey * ey));
  }
  return min;
}
function waterDist(gLat, gLng) {  if (!AREA.water.length) return Infinity;
  let min = Infinity;
  for (const poly of AREA.water) min = Math.min(min, distToPoly(gLat, gLng, poly));
  return min;
}
function lakeDist(lat, lng) {
  const g = wgs2gcj(lat, lng);
  return waterDist(g.lat, g.lng);
}
/* 真实高德底图掩膜：1=蓝色水面/绿色山体，0=道路、广场、建筑等可落点。
   掩膜来自 3 米网格逐像素识别，能补上近似多边形覆盖不到的湖汊、山脚和草坡。 */
function landcoverUnsafe(lat, lng) {
  if (!LANDCOVER || !LANDCOVER_BITS) return false;
  const g = wgs2gcj(lat, lng);
  if (g.lat > LANDCOVER.north || g.lat < LANDCOVER.south || g.lng < LANDCOVER.west || g.lng > LANDCOVER.east) return true;
  const y = Math.log(Math.tan(Math.PI / 4 + g.lat * Math.PI / 360));
  const yn = Math.log(Math.tan(Math.PI / 4 + LANDCOVER.north * Math.PI / 360));
  const ys = Math.log(Math.tan(Math.PI / 4 + LANDCOVER.south * Math.PI / 360));
  const row = Math.min(LANDCOVER.rows - 1, Math.max(0, Math.floor((yn - y) / (yn - ys) * LANDCOVER.rows)));
  const col = Math.min(LANDCOVER.cols - 1, Math.max(0, Math.floor((g.lng - LANDCOVER.west) / (LANDCOVER.east - LANDCOVER.west) * LANDCOVER.cols)));
  const idx = row * LANDCOVER.cols + col;
  return !!(LANDCOVER_BITS[idx >> 3] & (1 << (idx & 7)));
}
/* 0 安全 / 1 已出活动范围 / 2 靠近水域 / 3 靠近范围边界 */
function riskFor(lat, lng) {
  if (lat == null || lng == null) return 0;
  const g = wgs2gcj(lat, lng);
  if (!pointInPoly(g.lat, g.lng, AREA.boundary)) return 1;
  if (waterDist(g.lat, g.lng) < 22) return 2;
  if (distToPoly(g.lat, g.lng, AREA.boundary) < 45) return 3;
  return 0;
}

const ITEM_PICK_R = 25;                 // 25 米内自动拾取（手机 GPS 常有 ±20–30 米误差）
/* 鼠的额外生命必须“跑远才拿得到”：离拾取者至少 120 米，优先 160–280 米。 */
const LIFE_SPAWN_TIERS = [
  [160, 280],
  [140, 240],
  [120, 200],
];
const EARLY_MOUSE_LIFE_CHANCE = 0.50;   // 前期每只鼠 50% 概率获得 1 条额外生命
// 道具刷新距离：必须离所有玩家足够远，不能贴脸白送。优先 160–380m，退到 100–220m。
const ITEM_FAR_MIN = 160;
const ITEM_FAR_MAX = 380;
const ITEM_MID_MIN = 100;
const ITEM_MID_MAX = 220;
const ITEM_PER_PLAYER_TYPE_MAX = 3;        // 单类道具目标上限
const ITEM_ACTIVE_MAX = 3;                 // 每位玩家地图上最多同时显示 3 个道具
const ITEM_ACTIVE_PER_TYPE = 3;            // 全图同一种公共道具最多同时存在 3 个
const ITEM_MAINTAIN_MS = 8000;             // 每 8 秒检查一次，但是否真正刷新由下面的 60 秒间隔控制
const ITEM_SPAWN_INTERVAL_MS = 60 * 1000;  // 每位玩家大约每 60 秒刷新 1 个道具，不再一次刷 3 个
const ITEM_MIN_GAP = 200;                  // 同一位玩家相邻道具至少 200 米，避免三个道具挤在一起
const ITEM_STALE_MS = 180 * 1000;          // 3 分钟没人捡算“久未拾取”
const ITEM_STALE_FAR_GENERAL = 120;        // 普通道具离主人超过 120 米就判定太远/太危险
const ITEM_STALE_FAR_LIFE = 175;           // 额外生命本来就该远，只有超过 175 米才迁移
const ITEM_RELOCATE_GENERAL = [52, 95];    // 迁移后刷新在主人 52–95 米内，仍保留找道具的过程
const ITEM_RELOCATE_LIFE = [120, 160];     // 额外生命迁移后仍保持“要跑远”，但不会远到几乎拿不到

/* 技能与奶酪：围绕“猫追、鼠躲、道具反制”做节奏平衡 */
const CHEESE_PER_MOUSE = 10;             // 每只鼠地图上同时保留 10 块可吃奶酪
const CHEESE_PICK_R = 10;                // 10 米内自动吃掉
const CHEESE_NEED = 6;                   // 鼠技能解锁门槛：吃满 6 块
const CHEESE_COST = 6;                   // 一次消耗全部 6 块；不能存奶酪，吃完再攒
const MOUSE_SKILL_EARLY = { cd: 55 * 1000, need: 6, duration: 6000, hops: 5 };
const MOUSE_SKILL_LATE = { cd: 45 * 1000, need: 5, duration: 9000, hops: 6 };
const CHEESE_REFRESH_MS = 3000;           // 随老鼠移动动态补奶酪，3 秒检查一次
const CHEESE_MIN_GAP = 16;                // 奶酪之间至少 16 米，分散开、避免图标挤在一起
const CHEESE_NEAR_MIN = 14;
const CHEESE_NEAR_MAX = 58;
const CHEESE_KEEP_R = 72;                 // 离老鼠超过 72 米才删，保留一点分散度，同时仍跟着老鼠走
const CLONE_CD = 60 * 1000;              // 猫分身冷却：前期 60 秒
const CLONE_LATE_CD = 50 * 1000;         // 中后期：猫分身冷却 50 秒
const CLONE_RAGE_CD = 20 * 1000;         // 狂暴模式：猫分身冷却固定 20 秒
const CLONE_EARLY_MS = 25 * 1000;       // 前期分身存在 25 秒
const CLONE_LATE_MS = 30 * 1000;        // 中后期分身存在 30 秒
const CLONE_CATCH_R = 14;                // 分身抓鼠范围 14 米，且只抢奶酪不淘汰
const CLONE_SPEED = 6.5;                 // 假分身主动追鼠速度（米/秒，比原来 9m/s 降低）
const OIL_BARREL_MIN_COUNT = 6;           // 至少 6 个黄油
const OIL_BARREL_MAX_COUNT = 12;          // 人数多时最多 12 个黄油
const OIL_PICK_R = 25;                   // 进入 25 米才出现“偷黄油”按钮
const OIL_HOLD_TIMEOUT_MS = 30000;        // 手动偷油单次保持 30 秒；自动偷油由服务端持续续期
const OIL_AUTO_KEEP_MS = 90000;           // 自动偷油状态最多保留 90 秒无操作；配合 pointerdown 避免断触
const OIL_BASE_AMOUNT = 95;               // 单块基准参数；实际时间随人数、协同和本局时长计算
const OIL_BARREL_MAX_SECONDS = 12000;     // 单块最长 200 分钟；4猫26鼠长局按 12000 秒/块设计
const OIL_LENGTH_REF_MIN = 90;            // 以 90 分钟局为时长基准
const OIL_OPEN_RATIO = 0.6;               // 偷完 60% 块数后进入终局（例如 4/6 或 6/10 块）
const OIL_FINAL_MS = 5 * 60 * 1000;       // 狂暴基础时长 5 分钟
const OIL_FINAL_BONUS_DIV = 4;            // 偷黄油提前触发时，按“触发时剩余分钟 ÷ 4”追加
const OIL_FINAL_MAX_MS = 10 * 60 * 1000;  // 狂暴总时长封顶 10 分钟
const OIL_RAGE_CATCH_BONUS = 10;          // 狂暴：抓捕半径 +10 米

/* 2.0 角色系统实例（依赖注入，函数声明会提升，可安全引用） */
const AB = createAbilities({
  haversine, now, pushSystem, setBroadcast, broadcast, doCapture,
  startFinalPhase, itemStageFor, oilCoopSpeed, randAround, OIL_PICK_R,
  effectiveCatchRadius, spawnClone, cloneDurationMs, cloneCooldown,
  defaultTune: ROLES.defaultTune, trapMaxFor, inCampus
});
const roleCode = (p) => (p && (p.rc || (p.role === 'cat' ? 'clone' : 'white'))) || '';
const roleDef = (code) => ROLES.ROLE_BY_CODE[code] || null;
const roleDefault = (role) => (role === 'cat' ? ROLES.CAT_ROLES[0] : ROLES.MOUSE_ROLES[0]);
const roleFaction = (code) => (ROLES.CAT_ROLES.some((r) => r.code === code) ? 'cat'
  : ROLES.MOUSE_ROLES.some((r) => r.code === code) ? 'mouse' : '');
/* 鼠的初始生命数：鼠王、工程鼠可被管理员调成 2–3 条，其余鼠固定 1 条。
   之前三处（选角 / 补角色 / 开局重置）都写死“只有鼠王吃 tune，其他一律 1”，
   导致管理员把工程鼠生命数调到 2 也不生效。 */
function livesForRole(room, code) {
  if (!code) return 1;
  if (code === 'king' || code === 'engineer') {
    return Math.max(1, Math.round(tuneOf(room, code, 'lives')));
  }
  return 1;
}
/* 被房主改阵营后，角色卡必须跟着换到该阵营，否则头像和技能会对不上 */
function syncRoleRc(p) {
  // 随机角色是跨阵营的占位卡：换阵营时继续保持“随机”，开局再按新阵营结算
  if (p.rc === 'random') { p.avatar = 'random'; return; }
  // 还没选角色时不要写默认角色：否则 assignRoles/房主指定阵营会把所有人提前钉成
  // clone/white，ensureAllRoles 看到 rc 非空就直接跳过，5 猫唯一性和 6 鼠配额全部失效。
  if (!p.rc) return;
  if (roleFaction(p.rc) === p.role) return;
  const d = roleDefault(p.role);
  if (!d) return;
  p.rc = d.code; p.avatar = d.code;
}
const stageOf = (room) => (itemStageFor(room, now()) === 'late' ? 'late' : 'early');
function tuneOf(room, group, key) { return AB.tune(room, group, key); }
/* 陷阱猫的夹子上限随本局鼠数变化：20 只鼠 15 个、30 只鼠 20 个，管理员参数作为总上限 */
function trapMaxFor(room) {
  const cap = Math.max(1, Math.round(tuneOf(room, 'trap', 'max')));
  const mice = Math.max(1, Number(room && room.miceCount) || 3);
  return Math.max(1, Math.min(cap, Math.round(mice * 0.75)));
}

/* ---------- 2.0 选角：猫的房间 / 鼠的房间 ---------- */
function roleCount(room, code) {
  let n = 0;
  room.players.forEach((x) => {
    // 只统计「明确选了这个角色」的人。rc 为空（还没选）或 rc='random'（选了随机）的人
    // 不占具体角色名额：否则同一阵营里几个没选角色的玩家会被 roleCode() 兜底成
    // clone/white，把「分身猫 1/1」提前占满，后面谁点分身猫都被判「名额已满」。
    if (!x.spectator && x.rc && x.rc !== 'random' && roleCode(x) === code && x.role !== 'pending') n++;
  });
  return n;
}

/* 猫数量 > 猫角色种类数（5）时，说明房主故意要多个同种猫：
   这时取消「每种猫只能 1 只」的唯一性限制，5 种猫可以重复选。
   判定用 catTarget（房主设置的猫数量），不受“当前已选猫数”影响。 */
function catsAllowDup(room) {
  if (!room) return false;
  const set = Math.round(Number(room.catTarget) || 0);
  const n = set > 0 ? set : Math.round(Number(room.catsCount) || 0);
  return Math.max(1, n) > ROLES.CAT_ROLES.length;
}
/* 猫队座位上限：优先跟房主设置的猫数量（catTarget），不再硬压到 5 */
function catSeatCap(room) {
  if (!room) return 1;
  const set = Math.round(Number(room.catTarget) || 0);
  const n = set > 0 ? set : Math.round(Number(room.catsCount) || 1);
  return Math.max(1, Math.min(MAX_PLAYERS - 1, n));
}

function roleCatalog(room) {
  const pick = {};
  room.players.forEach((x) => { if (!x.spectator && x.rc) pick[x.rc] = (pick[x.rc] || 0) + 1; });
  const dupCat = catsAllowDup(room);
  const catRow = (r) => {
    const used = roleCount(room, r.code);
    // 允许重复时把猫角色的 quota 置 0（前端显示“不限”），否则前端会把卡片置灰
    const quota = dupCat ? 0 : r.quota;
    return { ...r, quota, used, left: quota ? Math.max(0, quota - used) : -1 };
  };
  return {
    openFaction: room.openFaction || 'both',
    catLimit: catSeatCap(room),
    mouseLimit: Math.max(1, Math.min(MAX_PLAYERS, Math.round(Number(room.miceCount) || 30))),
    catDup: dupCat,
    cats: ROLES.CAT_ROLES.map(catRow),
    mice: ROLES.MOUSE_ROLES.map((r) => ({ ...r, used: roleCount(room, r.code), left: r.quota ? Math.max(0, r.quota - roleCount(room, r.code)) : -1 })),
    picks: pick
  };
}

function chooseRole(room, p, code, requestedFaction) {
  const isRandom = code === 'random';
  const def = isRandom ? null : roleDef(code);
  if (!def && !isRandom) return { err: '没有这个角色' };
  if (room.phase !== 'lobby') return { err: '开局后不能再换角色' };
  if (!p || p.spectator) return { err: '观战者不能选角色' };
  const isCat = isRandom ? requestedFaction === 'cat' : ROLES.CAT_ROLES.some((r) => r.code === code);
  if (isRandom && requestedFaction !== 'cat' && requestedFaction !== 'mouse') {
    return { err: '随机角色需要先选择猫的房间或鼠的房间' };
  }
  const open = room.openFaction || 'both';
  if (open !== 'both' && open !== (isCat ? 'cat' : 'mouse')) {
    return { err: open === 'cat' ? '本局房主只开放了猫的房间' : '本局房主只开放了鼠的房间' };
  }
  // 房主分配完阵营后，猫只能进猫房间、鼠只能进鼠房间，不能再跨阵营乱点
  if (room.rolesAssigned) {
    // 只有被明确分到猫/鼠队的人才受阵营限制；role 还是 pending 的人代表房主没分配他，
    // 不能默认按鼠处理 —— 否则重开一局后所有人都是 pending，会被一律锁死在鼠队、选不了猫。
    if (p.role === 'cat' || p.role === 'mouse') {
      const assigned = p.role;
      if (assigned !== (isCat ? 'cat' : 'mouse')) {
        return { err: assigned === 'cat' ? '你已被房主分到猫队，只能进猫房间选猫' : '你已被房主分到鼠队，只能进鼠房间选鼠' };
      }
    }
  }
  // 猫数量 > 5 时允许同种猫多只，唯一性限制自动取消
  if (!isRandom && isCat && !catsAllowDup(room) && roleCount(room, code) > 0 && p.role !== 'cat') {
    return { err: def.name + ' 已被选走（每种猫只能有 1 只）' };
  }
  if (isCat && p.role !== 'cat' && activeRole(room, 'cat') >= catSeatCap(room)) {
    return { err: `猫的房间已满（${catSeatCap(room)} 只）` };
  }
  if (!isCat && !p.spectator && activeRole(room, 'mouse') >= Math.max(1, Math.round(Number(room.miceCount) || 30)) && p.role !== 'mouse') {
    return { err: `鼠的房间已满（${room.miceCount} 只）` };
  }
  if (!isRandom && def.quota > 0 && !(isCat && catsAllowDup(room))) {
    let used = 0;
    room.players.forEach((x) => {
      if (x.id === p.id || x.spectator) return;
      if (!x.rc || x.rc === 'random') return; // 没选或选了随机的人不占名额
      if (roleCode(x) === code && x.role === (isCat ? 'cat' : 'mouse')) used++;
    });
    if (used >= def.quota) return { err: `${def.name} 名额已满（${used}/${def.quota}）` };
  }
  p.role = isCat ? 'cat' : 'mouse';
  p.rc = isRandom ? 'random' : code;
  p.avatar = p.rc;
  p.emoji = roleEmoji(p.role);
  p.lives = isCat ? 0 : livesForRole(room, p.rc);
  p.shieldUntil = 0; p.shieldCharge = 0; p.markedUntil = 0; p.markedBy = '';
  p.shelterUsed = 0; p.laserM = 0; p.punchM = 0; p.punchReady = 0;
  p.laserAimAt = 0; p.laserAimUntil = 0;
  p.nightUses = 0; p.nightEarlyUsed = 0; p.nightLateUsed = 0; p.maoChannel = null; p.maoUsed = 0;
  p.laserMarked = 0; p.laserHitCount = 0; p.cloneCaughtCount = 0; p.trapPickedAt = 0; p.roleAt = now();
  p.skillReadyAt = 0; p.skillUses = 0;
  room.catsCount = countRole(room, 'cat');
  room.dirty = true;
  return { ok: true, role: p.role, rc: p.rc, name: isRandom ? '随机角色（开局自动分配）' : def.name };
}

/* 随机角色池：不占真实角色名额；开局按阵营抽出尚未被占用的角色 */
function randomRoleFor(room, faction) {
  let pool;
  if (faction === 'cat') {
    const used = new Set();
    const cnt = {};
    room.players.forEach((x) => {
      if (!x.spectator && x.role === 'cat' && x.rc && x.rc !== 'random') {
        used.add(x.rc);
        cnt[x.rc] = (cnt[x.rc] || 0) + 1;
      }
    });
    if (catsAllowDup(room)) {
      // 允许同种猫时角色池永远抽不完：优先分给当前人数最少的猫，避免一局全是同一种
      const min = Math.min(...ROLES.CAT_ROLES.map((r) => cnt[r.code] || 0));
      pool = ROLES.CAT_ROLES.filter((r) => (cnt[r.code] || 0) === min);
      if (!pool.length) pool = ROLES.CAT_ROLES.slice();
    } else {
      pool = ROLES.CAT_ROLES.filter((r) => !used.has(r.code));
    }
  } else {
    pool = ROLES.MOUSE_ROLES.filter((r) => {
      if (!r.quota || r.quota <= 0) return true;
      return roleCount(room, r.code) < r.quota;
    });
  }
  if (!pool.length) return null;
  return pool[Math.floor(Math.random() * pool.length)];
}

/* 开局兜底：随机角色按阵营结算，没选角色的人默认随机；鼠池满时回落小白鼠 */
function ensureAllRoles(room) {
  room.players.forEach((p) => {
    if (p.spectator) return;
    if (p.role === 'pending') p.role = 'mouse';
    if (p.rc && p.rc !== 'random') return;
    let picked = randomRoleFor(room, p.role === 'cat' ? 'cat' : 'mouse');
    if (!picked && p.role === 'cat') {
      // 猫角色全被占满时，随机猫自动转为鼠队随机，避免开局卡死在无角色状态
      p.role = 'mouse';
      picked = randomRoleFor(room, 'mouse');
    }
    if (!picked) picked = ROLES.MOUSE_ROLES.find((r) => r.code === 'white') || ROLES.MOUSE_ROLES[0];
    p.rc = picked.code;
    p.avatar = picked.code;
    p.emoji = roleEmoji(p.role);
    if (p.role === 'mouse') p.lives = livesForRole(room, p.rc);
  });
  room.dirty = true;
}

function applyAdminTune(room, body) {
  const incoming = body && body.tune;
  if (!incoming || typeof incoming !== 'object') return { changed: 0 };
  let changed = 0;
  Object.keys(incoming).forEach((group) => {
    if (!ROLES.TUNE_SPEC[group]) return;
    const g = incoming[group];
    if (!g || typeof g !== 'object') return;
    room.tune[group] = room.tune[group] || ROLES.defaultTune()[group];
    Object.keys(g).forEach((key) => {
      const v = ROLES.clampTune(group, key, g[key]);
      if (v == null) return;
      room.tune[group][key] = v;
      changed++;
    });
  });
  if (changed) {
    // 鼠王/工程鼠生命数变化：准备阶段直接按新值重置，对局中只允许往下压（不凭空补命）。
    const lobbyLike = room.phase !== 'hide' && room.phase !== 'run';
    room.players.forEach((p) => {
      if (roleCode(p) !== 'king' && roleCode(p) !== 'engineer') return;
      if (p.spectator) return;
      const want = Math.max(1, Math.round(tuneOf(room, roleCode(p), 'lives')));
      p.lives = lobbyLike ? want : Math.min(p.lives || 0, want);
    });
    room.dirty = true;
  }
  return { changed };
}
const CATCH_CD_MS = 6000;                 // 普通阶段：猫抓到一只鼠后 6 秒抓捕冷却
const CATCH_CD_HUNT_MS = 2000;            // 狩猎本能生效时：冷却缩短为 2 秒
const CATCH_CD_RAGE_MS = 0;               // 狂暴终局：不限制抓捕冷却
function catchCooldownMs(room, actor) {
  if (room && room.rage) return CATCH_CD_RAGE_MS;
  if (actor && (actor.huntUntil || 0) > now()) return CATCH_CD_HUNT_MS;
  return CATCH_CD_MS;
}
function catchReadyIn(p, at) {
  if (!p) return 0;
  return Math.max(0, Math.ceil(((p.catchReadyAt || 0) - (at == null ? now() : at)) / 1000));
}
function markCatchCooldown(room, actor) {
  if (!actor) return;
  actor.catchReadyAt = now() + catchCooldownMs(room, actor);
}
/* 终局时长：5 分钟 + floor(触发时剩余分钟 / 4)，总时长封顶 10 分钟。
   例：油偷完时还剩 20 分钟 → 5 + 5 = 10 分钟（封顶）；还剩 5 分钟及以下 → 5 分钟。 */
function finalRageMs(remainingMs) {
  const remainMin = Math.max(0, Math.floor((Number(remainingMs) || 0) / 60000));
  const bonusMin = Math.min((OIL_FINAL_MAX_MS - OIL_FINAL_MS) / 60000, Math.floor(remainMin / OIL_FINAL_BONUS_DIV));
  return Math.max(OIL_FINAL_MS, Math.min(OIL_FINAL_MAX_MS, OIL_FINAL_MS + bonusMin * 60000));
}
const OIL_COOP_CAP = 2.6;                 // 协同硬上限 2.6 倍，人数再多也不会超过
function oilCoopSpeed(n) {
  n = Math.max(1, Number(n) || 1);
  // 人数一直有增益，只是边际递减；曲线渐近 2.6×：2 人约 1.27×、5 人约 1.83×、10 人约 2.29×，永远不超过 2.6×。
  return Math.min(OIL_COOP_CAP, OIL_COOP_CAP - (OIL_COOP_CAP - 1) * Math.exp(-(n - 1) / 5.5));
}
// 狂暴：猫分身冷却固定 20 秒（不再用倍率）

// 道具节奏按「在场人数 + 本局时长」动态计算：人多补得快、短局更紧凑、长局不堆满
function activeItemPlayers(room) {
  return [...room.players.values()].filter((p) => !p.spectator && (p.role === 'cat' || p.role === 'mouse')).length;
}
function itemCap(room) {
  // 每位玩家同种道具地图上最多同时 3 个；三类合计最多 6 个的兜底不再用于个人刷新
  return 6;
}
function itemSpawnMs(room) {
  const forced = Math.round(Number(room && room.itemIntervalSec) || 0);
  if (forced > 0) return Math.max(20, Math.min(300, forced)) * 1000;
  const n = Math.max(1, activeItemPlayers(room));
  const duration = Math.max(5, Number(room.durationMin) || 60);
  // 节奏适中：20 人 90 分钟约 75 秒一个；人多略快、短局略紧凑
  const base = 75 * Math.sqrt(20 / n) * Math.pow(90 / duration, 0.3);
  return Math.max(65000, Math.min(100000, Math.round(base)));
}
const ITEM_LATE_REMAIN_RATIO = 0.60;   // 正式阶段剩余 60% 时进入中后期（前 40% 刷隐身）
function itemStageFor(room, t) {
  if (room.phase === 'hide') return 'early';
  if (room.phase !== 'run') return 'late';
  const total = Math.max(60000, (Number(room.durationMin) || 60) * 60000);
  return ((room.endAt || t) - t) / total > ITEM_LATE_REMAIN_RATIO ? 'early' : 'late';
}
function lifeDisabled(room) { return !!(room.finalPhase || room.rage || room.kingDead); }
function mouseSkillParams(room, t) {
  const late = itemStageFor(room, t == null ? now() : t) === 'late';
  if (late) {
    return {
      cd: tuneOf(room, 'white', 'cdLate') * 1000,
      need: MOUSE_SKILL_LATE.need,
      duration: tuneOf(room, 'white', 'durLate') * 1000,
      hops: MOUSE_SKILL_LATE.hops
    };
  }
  return {
    cd: tuneOf(room, 'white', 'cdEarly') * 1000,
    need: MOUSE_SKILL_EARLY.need,
    duration: tuneOf(room, 'white', 'durEarly') * 1000,
    hops: MOUSE_SKILL_EARLY.hops
  };
}
function cheeseNeedFor(room, t) { return mouseSkillParams(room, t).need; }
function mouseCloakMax(room) {
  const n = Math.round(Number(room && room.mouseCloakUses));
  return Math.max(1, Math.min(9, Number.isFinite(n) && n > 0 ? n : 2));
}
function catCloakMax(room) {
  const n = Math.round(Number(room && room.catCloakUses));
  return Math.max(1, Math.min(9, Number.isFinite(n) && n > 0 ? n : 3));
}
function cloakMaxFor(room, p) {
  return p && p.role === 'cat' ? catCloakMax(room) : mouseCloakMax(room);
}
function cloakLeftFor(room, p) {
  return Math.max(0, cloakMaxFor(room, p) - (p.cloakUses || 0));
}
function itemDurationMs(room, type, stage, role) {
  stage = stage || itemStageFor(room, now());
  if (type === 'cloak') {
    const forced = Math.round(Number(role === 'cat' ? (room && room.catCloakSeconds) : (room && room.mouseCloakSeconds)) || 0);
    if (forced > 0) return Math.max(1, Math.min(30, forced)) * 1000;
    return stage === 'late' ? 10000 : 8000;
  }
  if (type === 'hunt') {
    const forced = Math.round(Number(room && room.catHuntSeconds) || 0);
    if (forced > 0) return Math.max(1, Math.min(60, forced)) * 1000;
    return stage === 'late' ? 20000 : 15000;
  }
  return 0;
}
/* 管理员/房主道具参数：只改配置，具体刷新与结算在 itemDurationMs / mouseCloakMax 中读取 */
function applyItemConfig(room, b) {
  const stage = itemStageFor(room, now());
  const oldMouseCloakMs = itemDurationMs(room, 'cloak', stage, 'mouse');
  const oldCatCloakMs = itemDurationMs(room, 'cloak', stage, 'cat');
  const oldHuntMs = itemDurationMs(room, 'hunt', stage, 'cat');
  let changed = false;
  if (b.mouseCloakUses != null) {
    const n = Math.round(Number(b.mouseCloakUses));
    if (Number.isFinite(n)) { room.mouseCloakUses = Math.max(1, Math.min(9, n)); changed = true; }
  }
  if (b.catCloakUses != null) {
    const n = Math.round(Number(b.catCloakUses));
    if (Number.isFinite(n)) { room.catCloakUses = Math.max(1, Math.min(9, n)); changed = true; }
  }
  if (b.mouseCloakSeconds != null) {
    const n = Math.round(Number(b.mouseCloakSeconds));
    if (Number.isFinite(n)) { room.mouseCloakSeconds = Math.max(0, Math.min(30, n)); changed = true; }
  }
  if (b.catCloakSeconds != null) {
    const n = Math.round(Number(b.catCloakSeconds));
    if (Number.isFinite(n)) { room.catCloakSeconds = Math.max(0, Math.min(30, n)); changed = true; }
  }
  if (b.catHuntSeconds != null) {
    const n = Math.round(Number(b.catHuntSeconds));
    if (Number.isFinite(n)) { room.catHuntSeconds = Math.max(0, Math.min(60, n)); changed = true; }
  }
  if (b.itemIntervalSec != null) {
    const n = Math.round(Number(b.itemIntervalSec));
    if (Number.isFinite(n)) { room.itemIntervalSec = Math.max(0, Math.min(300, n)); changed = true; }
  }
  if (b.itemGapM != null) {
    const n = Math.round(Number(b.itemGapM));
    if (Number.isFinite(n)) { room.itemGapM = Math.max(ITEM_MIN_GAP, Math.min(900, n)); changed = true; }
  }
  if (b.itemCloakM != null) {
    const n = Math.round(Number(b.itemCloakM));
    if (Number.isFinite(n)) { room.itemCloakM = Math.max(60, Math.min(1000, n)); changed = true; }
  }
  if (b.itemHuntM != null) {
    const n = Math.round(Number(b.itemHuntM));
    if (Number.isFinite(n)) { room.itemHuntM = Math.max(60, Math.min(1000, n)); changed = true; }
  }
  if (b.itemLifeM != null) {
    const n = Math.round(Number(b.itemLifeM));
    if (Number.isFinite(n)) { room.itemLifeM = Math.max(60, Math.min(1000, n)); changed = true; }
  }
  const newMouseCloakMs = itemDurationMs(room, 'cloak', stage, 'mouse');
  const newCatCloakMs = itemDurationMs(room, 'cloak', stage, 'cat');
  const newHuntMs = itemDurationMs(room, 'hunt', stage, 'cat');
  const t = now();
  room.players.forEach((p) => {
    if ((p.ghostUntil || 0) > t) {
      const delta = (p.role === 'mouse' ? newMouseCloakMs - oldMouseCloakMs : newCatCloakMs - oldCatCloakMs);
      p.ghostUntil = Math.max(t, p.ghostUntil + delta);
    }
    if ((p.huntUntil || 0) > t) {
      p.huntUntil = Math.max(t, p.huntUntil + (newHuntMs - oldHuntMs));
    }
    if (b.mouseCloakUses != null) retireInvalidPrivateItems(room, p, stage);
    if (b.itemIntervalSec != null) {
      const next = t + itemSpawnMs(room);
      p.nextPrivateItemAt = p.nextPrivateItemAt ? Math.min(p.nextPrivateItemAt, next) : next;
    }
  });
  if (changed) room.dirty = true;
  return {
    mouseCloakUses: mouseCloakMax(room), catCloakUses: catCloakMax(room), mouseCloakSeconds: room.mouseCloakSeconds || 0,
    catCloakSeconds: room.catCloakSeconds || 0, catHuntSeconds: room.catHuntSeconds || 0,
    itemIntervalSec: room.itemIntervalSec || 0,
    itemGapM: itemGapM(room), itemCloakM: itemSpawnDistance(room, 'cloak'),
    itemHuntM: itemSpawnDistance(room, 'hunt'), itemLifeM: itemSpawnDistance(room, 'life')
  };
}
/* 局中改单块黄油总时长：必须同步改写每个油点的 total，否则已经生成的进度条不会变 */
function applyOilSecondsSetting(room, value) {
  const n = Math.round(Number(value));
  room.oilSeconds = Number.isFinite(n) ? Math.max(0, Math.min(12000, n)) : (room.oilSeconds || 0);
  if (!room.oilPoints || !room.oilPoints.length) {
    return { oilSeconds: room.oilSeconds, amount: oilBarrelAmount(room) };
  }
  const amount = oilBarrelAmount(room);
  let newlyComplete = 0;
  room.oilPoints.forEach((pt) => {
    pt.total = amount;
    if (pt.complete) { pt.stolen = amount; return; }
    if ((pt.stolen || 0) >= amount) {
      pt.stolen = amount;
      pt.complete = true;
      pt.completedAt = pt.completedAt || now();
      newlyComplete += 1;
    }
  });
  room.oilTotal = room.oilPoints.reduce((s, pt) => s + (pt.total || 0), 0);
  room.oilStolen = room.oilPoints.reduce((s, pt) => s + (pt.stolen || 0), 0);
  room.oilBarrelsDone = room.oilPoints.filter((pt) => pt.complete).length;
  const threshold = room.oilThreshold || oilThresholdFor(room.oilPoints.length);
  if (newlyComplete && room.phase === 'run' && !room.finalPhase && !room.rage && room.oilBarrelsDone >= threshold) {
    startOilFinal(room, now());
  }
  room.dirty = true;
  return { oilSeconds: room.oilSeconds, amount, barrelsDone: room.oilBarrelsDone, threshold };
}
function applyAdminGameConfig(room, b) {
  const msgs = [];
  const itemCfg = applyItemConfig(room, b);
  if (b.mouseCloakUses != null) msgs.push(`鼠隐身 ${itemCfg.mouseCloakUses} 次`);
  if (b.catCloakUses != null) msgs.push(`猫隐身 ${itemCfg.catCloakUses} 次`);
  if (b.mouseCloakSeconds != null) msgs.push(`鼠隐身 ${itemCfg.mouseCloakSeconds ? itemCfg.mouseCloakSeconds + ' 秒' : '自动时长'}`);
  if (b.catCloakSeconds != null) msgs.push(`猫隐身 ${itemCfg.catCloakSeconds ? itemCfg.catCloakSeconds + ' 秒' : '自动时长'}`);
  if (b.catHuntSeconds != null) msgs.push(`猫狩猎 ${itemCfg.catHuntSeconds ? itemCfg.catHuntSeconds + ' 秒' : '自动时长'}`);
  if (b.itemIntervalSec != null) msgs.push(`道具刷新 ${itemCfg.itemIntervalSec ? itemCfg.itemIntervalSec + ' 秒' : '自动间隔'}`);
  let oil = null;
  if (b.oilSeconds != null) {
    oil = applyOilSecondsSetting(room, b.oilSeconds);
    msgs.push(`单块黄油 ${oil.amount} 秒（${oil.oilSeconds ? '手动' : '自动'}）`);
  }
  if (b.oilThreshold != null) {
    const n = Math.round(Number(b.oilThreshold));
    if (Number.isFinite(n)) {
      if (room.oilPoints && room.oilPoints.length) {
        room.oilThreshold = Math.max(1, Math.min(room.oilPoints.length, n));
        room.oilFinalThresholdSetting = room.oilThreshold;
        if (room.phase === 'run' && !room.finalPhase && !room.rage && (room.oilBarrelsDone || 0) >= room.oilThreshold) startOilFinal(room, now());
      } else {
        room.oilFinalThresholdSetting = Math.max(0, Math.min(24, n));
      }
      msgs.push(`鼠胜油量 ${room.oilThreshold || room.oilFinalThresholdSetting || 0} 块`);
    }
  }
  if (b.catchRadius != null) {
    const n = Math.round(Number(b.catchRadius));
    if (Number.isFinite(n)) { room.catchRadius = Math.max(5, Math.min(60, n)); msgs.push(`抓捕半径 ${room.catchRadius}m`); }
  }
  if (b.mouseEscapeJump != null) {
    const n = Math.round(Number(b.mouseEscapeJump));
    if (Number.isFinite(n)) { room.mouseEscapeJump = Math.max(90, Math.min(150, n)); msgs.push(`鼠逃生跳跃 ${room.mouseEscapeJump}m`); }
  }
  if (b.uiOpacity != null) {
    const n = Number(b.uiOpacity);
    if (Number.isFinite(n)) {
      room.uiOpacity = Math.max(0.4, Math.min(1, Math.round(n * 100) / 100));
      msgs.push(`游戏 UI 透明度 ${Math.round(room.uiOpacity * 100)}%`);
    }
  }
  if (b.shyRange != null) {
    const n = Math.round(Number(b.shyRange));
    if (Number.isFinite(n)) {
      const early = Math.max(50, Math.min(2000, n));
      if (!room.tune) room.tune = ROLES.defaultTune();
      if (!room.tune.shy) room.tune.shy = {};
      room.tune.shy.rEarly = early;
      msgs.push(`胆小鼠隐身范围·前期 ${early} 米（中后期 ${Math.round(room.tune.shy.rLate || 140)} 米）`);
      room.dirty = true;
    }
  }
  if (b.tuneKey != null && b.tuneValue != null) {
    const parts = String(b.tuneKey).split('.');
    const group = parts[0], key = parts[1];
    const spec = ROLES.TUNE_SPEC[group] && ROLES.TUNE_SPEC[group][key];
    if (!spec) return { ok: false, msgs: ['未知的可调变量'], err: '未知的可调变量' };
    const n = Number(b.tuneValue);
    if (!Number.isFinite(n)) return { ok: false, msgs: ['请输入有效数值'], err: '请输入有效数值' };
    const v = ROLES.clampTune(group, key, n);
    if (!room.tune) room.tune = ROLES.defaultTune();
    if (!room.tune[group]) room.tune[group] = {};
    room.tune[group][key] = v;
    if (group === 'laser') {
      (room.lasers || []).forEach((lz) => {
        if (lz.resolved) return;
        if (key === 'len' || key === 'killR') {
          lz.len = Math.round(tuneOf(room, 'laser', 'len'));
          lz.killLen = Math.max(1, Math.min(Math.round(tuneOf(room, 'laser', 'killR')), Math.round(lz.len / 3)));
        }
        if (key === 'widthEarly' || key === 'widthLate') {
          lz.width = Math.round(tuneOf(room, 'laser', stageOf(room) === 'late' ? 'widthLate' : 'widthEarly'));
          lz.widthLate = Math.round(tuneOf(room, 'laser', 'widthLate'));
        }
      });
    }
    msgs.push(`${spec[3]} ${Math.round(v * 100) / 100}`);
    room.dirty = true;
  }
  if (b.addMinutes != null) {
    const n = Math.round(Number(b.addMinutes));
    if (Number.isFinite(n) && n !== 0) {
      const add = Math.max(-60, Math.min(60, n));
      room.durationMin = Math.max(1, Math.min(240, (Number(room.durationMin) || 1) + add));
      if (room.phase === 'run' && room.endAt) room.endAt += add * 60000;
      msgs.push(`时长${add > 0 ? '加' : '减'} ${Math.abs(add)} 分钟`);
    }
  }
  room.dirty = true;
  // 管理员调控不进入聊天/全图播报，只同步房间参数；管理员自己看返回值。
  return { ok: true, msgs, item: itemCfg, oil };
}
function cloneDurationMs(room) {
  return itemStageFor(room, now()) === 'late' ? CLONE_LATE_MS : CLONE_EARLY_MS;
}
function lifeStageAllowed(room, p, stage) {
  if (!p || p.role !== 'mouse' || lifeDisabled(room) || (p.lives || 0) >= 2) return false;
  if (roleCode(p) === 'engineer' || roleCode(p) === 'king') return false;
  if (!stage) return false;
  return stage === 'early' ? !p.lifeEarlyPicked : !p.lifeLatePicked;
}
function privateItemTypeFor(stage, role) {
  if (stage === 'early') return 'cloak';
  if (role === 'cat') return 'hunt';
  if (role === 'mouse') return 'life';
  return null;
}
function privateWeights(stage, role) {
  if (role === 'cat') return stage === 'early' ? { cloak: 5, hunt: 1 } : { hunt: 5, cloak: 2 };
  if (role === 'mouse') return stage === 'early' ? { cloak: 5 } : { cloak: 2 };
  return {};
}
function itemInvCap(role, type) {
  if (type === 'cloak') return 2;
  if (type === 'hunt') return role === 'cat' ? 2 : 0;
  return 1;
}
function pickPrivateType(room, p, stage, targets) {
  const invSame = (type) => (p.inv || []).filter((x) => x.t === type).length;
  const eligible = Object.entries(targets).filter(([type, target]) => {
    if (!target || activePrivateItems(room, p, type).length >= target) return false;
    // 隐身、猫狩猎都可以同时在口袋里放 2 个；额外生命直接生效，不进这个分支。
    if (invSame(type) >= itemInvCap(p.role, type)) return false;
    if (type === 'life' && !lifeStageAllowed(room, p, stage)) return false;
    if (type === 'cloak' && (p.cloakUses || 0) >= cloakMaxFor(room, p)) return false;
    return true;
  });
  if (!eligible.length) return null;
  const weights = privateWeights(stage, p.role);
  const total = eligible.reduce((n, [type]) => n + (weights[type] || 0), 0);
  if (total <= 0) return eligible[0][0];
  let r = Math.random() * total;
  for (const [type] of eligible) { r -= (weights[type] || 0); if (r <= 0) return type; }
  return eligible[0][0];
}
function activePrivateItems(room, p, type) {
  return room.items.filter((i) => i.active && i.private && i.ownerId === p.id && (!type || i.type === type));
}
function itemGapM(room) {
  return Math.max(ITEM_MIN_GAP, Math.min(900, Math.round(Number(room.itemGapM) || ITEM_MIN_GAP)));
}
function itemSpawnDistance(room, type) {
  const key = type === 'cloak' ? 'itemCloakM' : type === 'hunt' ? 'itemHuntM' : 'itemLifeM';
  const fallback = type === 'cloak' ? 160 : type === 'hunt' ? 200 : 240;
  return Math.max(60, Math.min(1200, Math.round(Number(room[key]) || fallback)));
}
/* 每位玩家个人道具目标：
   - 前期鼠主要隐身；猫也刷隐身，猫一局最多 3 次
   - 中后期猫主要狩猎本能 + 也会刷隐身；鼠继续刷隐身
   - 鼠最多用 2 次隐身，可同时持有 2 个；猫最多 3 次
   - 次数用完后，该玩家地图上不再刷新隐身。 */
function privateItemTargets(room, p, stage) {
  if (p.role === 'cat') {
    const cloakLeft = Math.min(2, cloakLeftFor(room, p));
    if (stage === 'early') return { cloak: cloakLeft, hunt: (p.earlyHuntEligible && !p.earlyHuntPicked) ? 2 : 0 };
    return { hunt: 2, cloak: cloakLeft };
  }
  if (p.role === 'mouse') {
    const cloakLeft = Math.min(2, cloakLeftFor(room, p));
    return { cloak: cloakLeft };
  }
  return {};
}
function pickLifeSpawnPoint(room, focus, avoid) {
  for (const [minDist, maxDist] of LIFE_SPAWN_TIERS) {
    const pos = randTrailPoint(room, focus, avoid, ITEM_MIN_GAP, minDist, maxDist)
      || randPointNear(room, focus, avoid, ITEM_MIN_GAP, minDist, maxDist)
      || randAround(room, focus, avoid, ITEM_MIN_GAP, minDist, maxDist);
    if (pos) return pos;
  }
  return null;
}
function spawnPrivateItem(room, p, stage, type, nearRange) {
  if (!p || p.lat == null || p.lng == null) return null;
  if (!ITEMS[type] || !ITEMS[type].roles.includes(p.role)) return null;
  if (type === 'cloak' && (p.cloakUses || 0) >= cloakMaxFor(room, p)) return null;
  if (type === 'life' && !lifeStageAllowed(room, p, stage)) return null;
  // 手上已有 2 个隐身 / 2 个猫狩猎时先不再刷；额外生命直接生效。
  const invSame = (p.inv || []).filter((x) => x.t === type).length;
  if (invSame >= itemInvCap(p.role, type)) return null;
  if (activePrivateItems(room, p).length >= ITEM_ACTIVE_MAX) return null;
  const typeCap = type === 'cloak' || type === 'hunt' ? 2 : ITEM_PER_PLAYER_TYPE_MAX;
  if (activePrivateItems(room, p, type).length >= typeCap) return null;
  const focus = { lat: p.lat, lng: p.lng };
  const gap = itemGapM(room);
  // 个人道具只给自己看，不需要避开其他玩家；否则 30 人局会把可用点位挤没。
  // 同一位玩家的多个道具保持至少 200 米，避免三个道具挤在一个路口；同时避开黄油图标。
  const ownActive = activePrivateItems(room, p).filter((it) => it.lat != null && it.lng != null)
    .map((it) => ({ lat: it.lat, lng: it.lng }));
  const oilMarks = (room.oilPoints || []).filter((pt) => pt.lat != null && pt.lng != null)
    .map((pt) => ({ lat: pt.lat, lng: pt.lng }));
  const avoid = [{ lat: p.lat, lng: p.lng }, ...ownActive, ...oilMarks];
  const baseDist = itemSpawnDistance(room, type);
  const distRange = nearRange || [baseDist, baseDist + 120];
  let pos;
  if (type === 'life') {
    pos = randTrailPoint(room, focus, avoid, gap, distRange[0], distRange[1])
      || randPointNear(room, focus, avoid, gap, distRange[0], distRange[1])
      || randAround(room, focus, avoid, gap, distRange[0], distRange[1]);
  } else {
    pos = randTrailPoint(room, focus, avoid, gap, distRange[0], distRange[1])
      || randPointNear(room, focus, avoid, gap, distRange[0], distRange[1])
      || randAround(room, focus, avoid, gap, distRange[0], distRange[1]);
  }
  // 必须满足 200 米间距：找不到合法点位就不刷，绝不退回到 30 米。
  if (!pos) return null;
  const it = {
    id: 'i' + (++room.itemSeq), type, lat: pos.lat, lng: pos.lng,
    active: true, spawnedAt: now(), private: true, ownerId: p.id,
    ownerName: p.name, ownerRole: p.role, stage
  };
  room.items.push(it);
  room.dirty = true;
  return it;
}

/* 道具久未拾取且离玩家太远：撤掉旧的，同一类型在玩家附近重新刷新。
   普通道具 52–95m，额外生命仍保持 120–160m，避免破坏“额外生命要跑远”的规则。 */
function relocateStalePrivateItems(room, t) {
  if (room.phase !== 'hide' && room.phase !== 'run') return;
  room.players.forEach((p) => {
    if (p.spectator || p.role === 'pending' || p.lat == null || p.lng == null) return;
    const mine = room.items.filter((it) => it.active && it.private && it.ownerId === p.id && !it.testGrant && it.lat != null);
    mine.forEach((it) => {
      const age = t - (it.spawnedAt || t);
      const dist = haversine(p.lat, p.lng, it.lat, it.lng);
      const farLimit = it.type === 'life' ? ITEM_STALE_FAR_LIFE : ITEM_STALE_FAR_GENERAL;
      const risky = !pointSafeForItems(room, it.lat, it.lng, 1.5, false);
      if (age < ITEM_STALE_MS || (!risky && dist <= farLimit)) return;
      // 旧道具先暂时置为不可见，给同类型新道具腾出“同时最多 3 个”的位置；刷新失败就恢复。
      it.active = false;
      const nearRange = it.type === 'life' ? ITEM_RELOCATE_LIFE : ITEM_RELOCATE_GENERAL;
      const replacement = spawnPrivateItem(room, p, it.stage || room.itemStage || 'early', it.type, nearRange);
      if (!replacement) {
        it.active = true;
        return;
      }
      it.retiredAt = t;
      it.retiredReason = 'stale_far_relocated';
      it.replacedBy = replacement.id;
      replacement.migratedFrom = it.id;
      room.dirty = true;
    });
  });
}
function retireInvalidPrivateItems(room, p, stage) {
  const currentStage = stage || itemStageFor(room, now());
  room.items.forEach((it) => {
    if (!it.active || !it.private || it.ownerId !== p.id) return;
    const invalidCloak = it.type === 'cloak' && (p.cloakUses || 0) >= cloakMaxFor(room, p);
    const invalidLife = it.type === 'life' && p.role === 'mouse' && !lifeStageAllowed(room, p, it.stage || currentStage);
    const invalidStage = !!it.stage && it.stage !== currentStage;
    if (invalidCloak || invalidLife || invalidStage) {
      it.active = false;
      it.retiredAt = now();
      it.retiredReason = invalidCloak ? 'mouse_cloak_uses_exhausted'
        : invalidLife ? 'mouse_life_exhausted_or_disabled'
        : 'item_stage_changed';
    }
  });
}
/* 测试局强制铺一批“看得见、走得到”的道具：不依赖随机概率，
   否则管理员新建测试房后可能一件道具都没有，无法验收地图刷新与拾取。 */
function seedTestItems(room) {
  if (!room || !room.testMode) return 0;
  const alive = [...room.players.values()].filter((p) => !p.spectator && p.role && p.lat != null);
  let made = 0;
  alive.slice(0, 6).forEach((p) => {
    if ((room.items || []).filter((i) => i.active && i.private && i.ownerId === p.id).length > 0) return;
    // 测试开局铺 3 个地图道具，彼此至少 200 米；口袋里仍然是空的，必须自己走过去捡。
    for (let i = 0; i < ITEM_ACTIVE_MAX; i++) {
      const it = spawnPrivateItem(room, p, 'early', 'cloak');
      if (it) made++;
    }
    p.nextPrivateItemAt = now() + itemSpawnMs(room);
  });
  // 额外生命是全图唯一道具，测试房同样只刷 1 个，不按角色重复刷。
  ensureLifeItem(room);
  room.dirty = true;
  return made;
}
function ensureStageItems(room, stage, t) {
  stage = stage || room.itemStage || 'early';
  const at = t == null ? now() : t;
  room.players.forEach((p) => {
    if (p.spectator || p.role === 'pending' || p.lat == null) return;
    retireInvalidPrivateItems(room, p, stage);
    if (p.itemStageGranted !== stage) {
      p.itemStageGranted = stage;
      p.nextPrivateItemAt = 0;
    }
    if (!p.nextPrivateItemAt) p.nextPrivateItemAt = at;
    if (stage === 'early' && !p.earlySpecialRolled) {
      p.earlySpecialRolled = true;
      if (p.role === 'cat') p.earlyHuntEligible = Math.random() < 0.18;
      if (p.role === 'mouse') p.earlyLifeEligible = Math.random() < EARLY_MOUSE_LIFE_CHANCE;
    }
    if (at < p.nextPrivateItemAt) return;
    const targets = privateItemTargets(room, p, stage);
    const type = pickPrivateType(room, p, stage, targets);
    if (!type) return;
    const it = spawnPrivateItem(room, p, stage, type);
    if (it) {
      // 隐身单独走 90 秒刷新；其他道具沿用动态节奏。
      p.nextPrivateItemAt = at + (it.type === 'cloak' ? 90000 : itemSpawnMs(room));
    } else {
      // 这次位置不好/被占满，8 秒后再试，不直接等一分钟。
      p.nextPrivateItemAt = at + ITEM_MAINTAIN_MS;
    }
  });
  ensureLifeItem(room);
}
function retireEarlyItems(room) {
  room.items.forEach((it) => {
    if (it.stage === 'early' && it.active && (it.private || it.type === 'life')) {
      it.active = false;
      it.retiredAt = now();
      it.retiredReason = 'stage_early_retired';
      if (it.type === 'life') { room.lifeSpawned = false; room.lifeSpawnedStage = ''; }
    }
  });
  room.players.forEach((p) => {
    p.itemStageGranted = '';
    p.privateItemId = null;
    p.nextPrivateItemAt = 0;
  });
}
function updateItemStage(room, t) {
  if (!room.itemStage) room.itemStage = 'early';
  const stage = itemStageFor(room, t);
  if (room.itemStage === stage) return;
  if (stage === 'late') {
    retireEarlyItems(room);
    room.itemStage = 'late';
    ensureStageItems(room, 'late', t);
    const cloakMax = mouseCloakMax(room);
    pushSystem(room, `🎁 进入中后期！猫主要刷新「狩猎本能」并继续刷「隐身斗篷」，鼠继续刷「隐身斗篷」和 1 条「额外生命」；前期没捡的额外生命已撤掉，中后期补 1 条，每鼠同时最多 2 条命；鼠隐身本局最多 ${cloakMax} 次、可同时带 2 个，猫最多 ${catCloakMax(room)} 次；隐身每 90 秒刷新一次，用完不再刷`, { silent: true });
    setBroadcast(room, {
      kind: 'items', tone: 'gold', kicker: '道具阶段', icon: '🎁',
      title: '进入中后期 · 道具刷新升级',
      detail: `猫主刷「狩猎本能」，鼠补 1 条「额外生命」；隐身每 90 秒刷一次；鼠本局最多隐身 ${cloakMax} 次，猫最多 ${catCloakMax(room)} 次`
    });
    room.dirty = true;
  }
}
function pickItemType(room) {
  const hasMouse = countRole(room, 'mouse') > 0;
  const hasCat = countRole(room, 'cat') > 0;
  const active = room.items.filter((i) => i.active);
  const pool = Object.entries(ITEMS).filter(([k, v]) => {
    if (active.filter((i) => i.type === k).length >= ITEM_ACTIVE_PER_TYPE) return false;
    if (k === 'life') {
      if (room.lifeTaken) return false;
      if (room.items.some((i) => i.active && i.type === 'life')) return false;
      if (!hasMouse) return false;
      if ([...room.players.values()].every((p) => p.role !== 'mouse' || (roleCode(p) === 'engineer' || roleCode(p) === 'king') || (p.lives || 0) >= 2)) return false;
      return true;
    }
    if (v.roles.length === 1 && v.roles[0] === 'mouse') return hasMouse;
    if (v.roles.length === 1 && v.roles[0] === 'cat') return hasCat;
    return true;
  });
  if (!pool.length) return null;
  const total = pool.reduce((n, [, v]) => n + v.weight, 0);
  let r = Math.random() * total;
  for (const [k, v] of pool) { r -= v.weight; if (r <= 0) return k; }
  return pool[0][0];
}
function randPoint(room, avoid, minGap, allowGreen) {
  // 只从「步道 / 广场 / 路边」安全点位附近取点，避开湖面和边界；奶酪可允许靠近山体道路
  for (let i = 0; i < 120; i++) {
    const base = safeSpotWgs(AREA.spots[rint(AREA.spots.length)]);
    const lat = base.lat + (Math.random() - 0.5) * 0.00011;   // 约 ±5m
    const lng = base.lng + (Math.random() - 0.5) * 0.00013;
    if (!pointSafeForItems(room, lat, lng, 25, allowGreen)) continue;
    if (!avoid || !avoid.length) return { lat, lng };
    if (avoid.every((x) => haversine(lat, lng, x.lat, x.lng) >= minGap)) return { lat, lng };
  }
  return null;
}
/* 选一个玩家作为投放中心：生命找鼠、狩猎找猫、通用道具随机找一个人 */
function pickFocus(room, type) {
  const players = [...room.players.values()].filter((p) => p.lat != null && !p.reviving);
  if (!players.length) return null;
  const def = ITEMS[type];
  const sameRole = def && def.roles.length === 1
    ? players.filter((p) => p.role === def.roles[0])
    : [];
  const pool = sameRole.length ? sameRole : players;
  return pool[rint(pool.length)];
}
/* 从安全锚点里挑离目标玩家较近的点：默认 15–65m，且离所有人至少 15m，避免一刷新就被自动捡走 */
function randPointNear(room, focus, avoid, minGap, minDist, maxDist, allowGreen) {
  const cands = [];
  for (const sp of AREA.spots) {
    const base = safeSpotWgs(sp);
    const lat = base.lat + (Math.random() - 0.5) * 0.00011;
    const lng = base.lng + (Math.random() - 0.5) * 0.00013;
    if (!pointSafeForItems(room, lat, lng, 25, allowGreen)) continue;
    if (avoid && avoid.length && !avoid.every((x) => haversine(lat, lng, x.lat, x.lng) >= minGap)) continue;
    const d = focus ? haversine(lat, lng, focus.lat, focus.lng) : 0;
    if (focus && (d < minDist || d > maxDist)) continue;
    cands.push({ lat, lng, d });
  }
  if (!cands.length) return null;
  cands.sort((a, b) => a.d - b.d);
  const top = cands.slice(0, Math.min(6, cands.length));
  return top[rint(top.length)];
}
/* 玩家真实走过的点就是安全路线；优先从这些轨迹点里找离目标近的投放位 */
function randTrailPoint(room, focus, avoid, minGap, minDist, maxDist, allowGreen) {
  const cands = [];
  room.players.forEach((p) => {
    (p.trail || []).forEach((pt) => {
      if (!pointSafeForItems(room, pt.lat, pt.lng, 25, allowGreen)) return;
      if (avoid && avoid.length && !avoid.every((x) => haversine(pt.lat, pt.lng, x.lat, x.lng) >= minGap)) return;
      const d = focus ? haversine(pt.lat, pt.lng, focus.lat, focus.lng) : 0;
      if (focus && (d < minDist || d > maxDist)) return;
      cands.push({ lat: pt.lat, lng: pt.lng, d });
    });
  });
  if (!cands.length) return null;
  cands.sort((a, b) => a.d - b.d);
  const top = cands.slice(0, Math.min(10, cands.length));
  return top[rint(top.length)];
}
/* 锚点和轨迹都不合适时，在目标玩家周围 14–35m 找一个不靠湖、不出校的落脚点，保证不会刷到几百米外 */
function randAround(room, focus, avoid, minGap, minDist, maxDist, allowGreen) {
  if (!focus) return null;
  for (let i = 0; i < 80; i++) {
    const ang = Math.random() * Math.PI * 2;
    const d = minDist + Math.random() * (maxDist - minDist);
    const lat = focus.lat + (d * Math.cos(ang)) / 111132;
    const lng = focus.lng + (d * Math.sin(ang)) / (111132 * Math.cos(focus.lat * Math.PI / 180));
    if (!pointSafeForItems(room, lat, lng, 25, allowGreen)) continue;
    if (avoid && avoid.length && !avoid.every((x) => haversine(lat, lng, x.lat, x.lng) >= minGap)) continue;
    return { lat, lng };
  }
  return null;
}
function spawnItem(room, forceType) {
  if (!room.center) return null;
  const type = forceType || pickItemType(room);
  if (!type) return null;
  const stage = itemStageFor(room, now());
  // 额外生命是全图唯一道具：每个阶段只刷 1 个；进入后期时前期没捡的直接撤掉。
  if (type === 'life') {
    if (room.lifeTaken) return null;
    const activeLife = (room.items || []).find((i) => i.active && i.type === 'life');
    if (activeLife) {
      if ((activeLife.stage || 'early') === stage) return activeLife;
      activeLife.active = false; activeLife.retiredAt = now(); activeLife.retiredReason = 'life_stage_replaced';
    }
    room.lifeSpawned = false; room.lifeSpawnedStage = '';
  }
  const active = room.items.filter((i) => i.active);
  if (active.filter((i) => i.type === type).length >= ITEM_ACTIVE_PER_TYPE) return null;
  if (type === 'life' && room.lifeSpawned) return null;
  const near = [...room.players.values()].filter((p) => p.lat != null);
  const others = room.items.filter((i) => i.active);
  const oilMarks = (room.oilPoints || []).filter((pt) => pt.lat != null && pt.lng != null)
    .map((pt) => ({ lat: pt.lat, lng: pt.lng }));
  // 道具不能刷在黄油图标下面；90 米间距在手机地图上足以完全分开。
  const avoid = near.concat(others, oilMarks);
  const focus = pickFocus(room, type);
  // 不贴脸：离所有玩家至少 90 米；优先 160–380m，退到 100–220m，最后才用 90–320m 兜底
  const pos = randTrailPoint(room, focus, avoid, 90, ITEM_FAR_MIN, ITEM_FAR_MAX)
    || randPointNear(room, focus, avoid, 90, ITEM_FAR_MIN, ITEM_FAR_MAX)
    || randTrailPoint(room, focus, avoid, 85, ITEM_MID_MIN, ITEM_MID_MAX)
    || randPointNear(room, focus, avoid, 85, ITEM_MID_MIN, ITEM_MID_MAX)
    || randAround(room, room.center, avoid, 85, 90, Math.min(320, room.radius || 300));
  if (!pos) return null;
  if (type === 'life') { room.lifeSpawned = true; room.lifeSpawnedStage = stage; }
  const it = { id: 'i' + (++room.itemSeq), type, lat: pos.lat, lng: pos.lng, active: true, spawnedAt: now(), stage };
  room.items.push(it);
  room.dirty = true;
  return it;
}
function refillItems(room) {
  // 只补到当前人数对应的上限；刷新节奏由主循环按人数/时长控制
  const cap = itemCap(room);
  let guard = 0;
  // 某一次选点失败不应该让整轮刷新停掉；多试几次，直到补满或确实没有可放的位置
  while (room.items.filter((i) => i.active).length < cap && guard++ < cap * 6) {
    spawnItem(room);
  }
}
/* 额外生命全图唯一：前期 1 个、后期 1 个；前期没捡进入后期会消失；整局最多被捡 1 次 */
function ensureLifeItem(room) {
  if (room.lifeTaken) return null;
  const stage = itemStageFor(room, now());
  const activeLife = (room.items || []).find((i) => i.active && i.type === 'life');
  if (activeLife) {
    if ((activeLife.stage || 'early') === stage) return activeLife;
    activeLife.active = false;
    activeLife.retiredAt = now();
    activeLife.retiredReason = 'life_stage_replaced';
  }
  room.lifeSpawned = false; room.lifeSpawnedStage = '';
  const hasMouse = [...room.players.values()].some((p) => p.role === 'mouse' && !p.spectator
    && roleCode(p) !== 'engineer' && roleCode(p) !== 'king' && (p.lives || 0) < 2);
  if (!hasMouse) return null;
  for (let i = 0; i < 18 && !room.lifeSpawned; i++) {
    const it = spawnItem(room, 'life');
    if (it) return it;
  }
  if (room.lifeSpawned) return null;
  // 极端情况下按“离所有玩家最远”的安全点兜底，仍然保持不贴脸
  const near = [...room.players.values()].filter((p) => p.lat != null).map((p) => ({ lat: p.lat, lng: p.lng }));
  let best = null, bestD = -1;
  AREA.spots.forEach((sp) => {
    const sw = safeSpotWgs(sp);
    if (!pointSafeForItems(room, sw.lat, sw.lng, 25)) return;
    const d = near.length ? Math.min(...near.map((x) => haversine(sw.lat, sw.lng, x.lat, x.lng))) : 0;
    if (d > bestD) { bestD = d; best = sw; }
  });
  if (!best) return null;
  room.lifeSpawned = true;
  room.lifeSpawnedStage = stage;
  const it = { id: 'i' + (++room.itemSeq), type: 'life', lat: best.lat, lng: best.lng, active: true, spawnedAt: now(), stage, globalLife: true };
  room.items.push(it);
  room.dirty = true;
  return it;
}
function applyItem(room, p, it) {
  if (it.type === 'life') {
    // 额外生命全图唯一：整局只能被捡 1 次；前期/后期各只存在 1 个，阶段切换撤销。
    if (lifeDisabled(room)) return null;
    if (room.lifeTaken) return null;
    const stage = it.stage || itemStageFor(room, now());
    if (stage !== itemStageFor(room, now())) return null;
    if ((p.lives || 0) >= 2) return null;
    if (!lifeStageAllowed(room, p, stage)) return null;
    it.active = false; it.pickedBy = p.id; it.pickedAt = now();
    it.usedBy = p.id; it.usedAt = now();
    it.useLat = p.lat == null ? null : p.lat;
    it.useLng = p.lng == null ? null : p.lng;
    it.useAcc = p.acc == null ? null : Math.round(p.acc);
    it.useNearDist = nearestOpponentDist(room, p);
    room.lifeTaken = true;
    room.lifeSpawned = true;
    room.lifeSpawnedStage = '';
    // 杜绝同一帧内另一个爱心仍留在地图上。
    room.items.forEach((x) => {
      if (x !== it && x.active && x.type === 'life') { x.active = false; x.retiredAt = now(); x.retiredReason = 'life_global_taken'; }
    });
    p.lives = Math.min(2, (p.lives || 0) + 1);
    p.lifePicked = true;
    if (stage === 'early') p.lifeEarlyPicked = true; else p.lifeLatePicked = true;
    p.itemsPicked = (p.itemsPicked || 0) + 1;
    p.itemsUsed = (p.itemsUsed || 0) + 1;
    room.dirty = true;
    pushSystem(room, `💖 ${p.name} 拾取全图唯一额外生命，已立即装备（当前 ${p.lives} 条，${stage === 'early' ? '前期' : '中后期'}）`);
    return it.type;
  }
  // 其他道具只放进「口袋」，玩家自己在游戏里决定什么时候用
  if (it.type === 'cloak' && (p.cloakUses || 0) >= cloakMaxFor(room, p)) return null;
  if (!p.inv) p.inv = [];
  // 隐身、猫狩猎可同时带 2 个；猫最多 2 隐身 + 2 狩猎，鼠最多 2 隐身。
  const same = p.inv.filter((x) => x.t === it.type).length;
  if (same >= itemInvCap(p.role, it.type)) return null;
  const pocketCap = p.role === 'cat' ? 4 : 2;
  if (p.inv.length >= pocketCap) return null;
  it.active = false; it.pickedBy = p.id; it.pickedAt = now();
  p.inv.push({ id: it.id, t: it.type, at: now(), stage: it.stage || itemStageFor(room, now()) });
  if (it.type === 'hunt' && (it.stage || itemStageFor(room, now())) === 'early') p.earlyHuntPicked = true;
  p.itemsPicked = (p.itemsPicked || 0) + 1;
  room.dirty = true;
  return it.type;
}
function autoPickup(room, p) {
  const picked = [];
  if (room.phase !== 'run' && room.phase !== 'hide') return picked;
  if (p.reviving || p.spectator || p.lat == null) return picked;
  room.items.forEach((it) => {
    if (!it.active) return;
    // 个人道具只有主人能看到、能捡；其他人即使走到同一位置也拿不到
    if (it.ownerId && it.ownerId !== p.id) return;
    const def = ITEMS[it.type];
    if (!def.roles.includes(p.role)) return;
    if (haversine(p.lat, p.lng, it.lat, it.lng) <= ITEM_PICK_R) {
      const got = applyItem(room, p, it);
      if (got) picked.push(got);
    }
  });
  return picked;
}

/* ---------------- 奶酪 / 技能 ---------------- */
function cheesePoint(room, p, avoid, minGap, minDist, maxDist) {
  const focus = p.lat != null && p.lng != null ? p : (room.center || { lat: 28.2483, lng: 113.0240 });
  const gap = minGap || CHEESE_MIN_GAP;
  const near = minDist || CHEESE_NEAR_MIN;
  const far = maxDist || CHEESE_NEAR_MAX;
  // 奶酪只刷在“路”上：优先玩家真实走过的安全轨迹，其次校园步道/广场锚点。
  // 不再用纯随机圆周撒点，避免刷到草坪、水边、山体或没有路的角落。
  // 先贴着老鼠当前位置生成；只有附近点都被占满时，才退回轨迹/步道锚点。
  let pos = randAround(room, focus, avoid, gap, near, far, false)
    || randTrailPoint(room, focus, avoid, gap, near, far, false)
    || randPointNear(room, focus, avoid, gap, near, far, false);
  // 水边/山脚道路往往只剩一条窄带：外围 14–58 米找不到点时，逐圈收紧到 6–28 米，
  // 但始终只落在浅蓝道路/广场，且严格避开蓝色水面和绿色山体。
  if (!pos) {
    for (const [lo, hi, g] of [[12, 40, Math.min(gap, 12)], [9, 26, Math.min(gap, 9)], [6, 18, Math.min(gap, 7)]]) {
      pos = randAround(room, focus, avoid, g, lo, hi, false)
        || randTrailPoint(room, focus, avoid, g, lo, hi, false)
        || randPointNear(room, focus, avoid, g, lo, hi, false);
      if (pos) break;
    }
  }
  if (!pos) return null;
  return { id: 'ch' + (++room.cheeseSeq), lat: pos.lat, lng: pos.lng, eaten: false, eatenAt: 0 };
}

/* 40 只鼠同时刷新时，不要每人再遍历 45 个玩家重建 avoid；500ms 内共用一份坐标底表，
   再各自追加奶酪点即可，避免 40×45 的重复数组分配。 */
function baseAvoidPoints(room) {
  const key = Math.floor(now() / 500);
  if (room._baseAvoid && room._baseAvoid.key === key) return room._baseAvoid.pts;
  const pts = [];
  room.players.forEach((x) => {
    if (x.lat != null && x.lng != null) pts.push({ lat: x.lat, lng: x.lng });
  });
  room._baseAvoid = { key, pts };
  return pts;
}

function prepareCheese(room) {
  room.cheeseSeq = 0;
  room.lastCheeseRefreshAt = now();
  room.players.forEach((p) => {
    p.cheese = 0; p.cheeseEaten = 0; p.cheeseLost = 0;
    p.skillReadyAt = 0; p.skillUses = 0; p.cloneHits = 0;
    p.escapeUntil = 0; p.escapeNextAt = 0; p.escapeJumps = 0; p.escapeHops = 0; p.escapeGraceUntil = 0;
    p.cloneCaughtCount = 0; p.nightEarlyUsed = 0; p.nightLateUsed = 0; p.maoUsed = 0; p.maoChannel = null;
    p.laserHitCount = 0; p.laserMarked = 0; p.shelterUsed = 0;
    p.cheeses = []; p.cheeseRefreshAt = 0;
    if (p.role !== 'mouse') return;
    // 奶酪是小白鼠专属：其它鼠角色切换后不保留、也不刷新任何奶酪。
    if (roleCode(p) !== 'white') { p.cheeses = []; p.cheeseRefreshAt = 0; return; }
    const avoid = baseAvoidPoints(room).map((x) => ({ lat: x.lat, lng: x.lng }));
    for (let i = 0; i < CHEESE_PER_MOUSE; i++) {
      const c = cheesePoint(room, p, avoid, CHEESE_MIN_GAP, CHEESE_NEAR_MIN, CHEESE_NEAR_MAX);
      if (!c) continue;
      p.cheeses.push(c);
      avoid.push({ lat: c.lat, lng: c.lng });
    }
    p.cheeseRefreshAt = now() + CHEESE_REFRESH_MS;
  });
}

/* 奶酪随老鼠移动刷新：只保留近处，超过保留半径或已出校的未吃奶酪删掉，再在当前位置附近分散补到 10 块 */
function refreshCheeseForMouse(room, p, t) {
  if (!p || p.role !== 'mouse' || p.spectator || p.lat == null || p.lng == null) return;
  // 只有小白鼠拥有奶酪；其它鼠角色地图上必须为空。
  if (roleCode(p) !== 'white') { p.cheeses = []; p.cheeseRefreshAt = 0; return; }
  if (room.phase !== 'run' && room.phase !== 'hide') return;
  if (!p.cheeses) p.cheeses = [];
  const before = p.cheeses.length;
  let changed = false;
  p.cheeses = p.cheeses.filter((c) => {
    if (c.eaten) return true;                 // 吃掉记录保留给 Excel
    const d = haversine(p.lat, p.lng, c.lat, c.lng);
    if (d > CHEESE_KEEP_R) { changed = true; return false; }       // 太远，删掉省内存
    if (!pointSafeForItems(room, c.lat, c.lng, 45, false)) { changed = true; return false; }
    return true;
  });
  const avoid = baseAvoidPoints(room).map((x) => ({ lat: x.lat, lng: x.lng }));
  p.cheeses.filter((c) => !c.eaten).forEach((c) => avoid.push({ lat: c.lat, lng: c.lng }));
  let need = CHEESE_PER_MOUSE - p.cheeses.filter((c) => !c.eaten).length;
  let guard = 0;
  while (need > 0 && guard++ < 24) {
    const c = cheesePoint(room, p, avoid, CHEESE_MIN_GAP, CHEESE_NEAR_MIN, CHEESE_NEAR_MAX);
    if (!c) break;
    p.cheeses.push(c);
    avoid.push({ lat: c.lat, lng: c.lng });
    changed = true;
    need -= 1;
  }
  p.cheeseRefreshAt = t + CHEESE_REFRESH_MS;
  p.lastCheesePos = { lat: p.lat, lng: p.lng, t };
  // 位置换了一批但总数可能仍是 10，不能只比 length；否则前端会一直显示旧奶酪。
  if (changed || p.cheeses.length !== before) room.dirty = true;
}

function refreshAllCheese(room, t) {
  if (room.phase !== 'run' && room.phase !== 'hide') return;
  room.players.forEach((p) => {
    if (p.role !== 'mouse' || p.spectator || p.lat == null) return;
    if (!p.cheeseRefreshAt || t >= p.cheeseRefreshAt) refreshCheeseForMouse(room, p, t);
  });
}

function grantTestCheese(room, p) {
  // 只有小白鼠能拿奶酪；其它鼠角色测试“补满奶酪”也不应生成。
  if (!p || p.role !== 'mouse' || roleCode(p) !== 'white') return;
  const need = cheeseNeedFor(room, now());
  p.cheese = need;
  p.cheeseEaten = need;
  for (let i = 0; i < need; i++) {
    const c = { id: 'ch' + (++room.cheeseSeq), lat: p.lat, lng: p.lng, eaten: true, eatenAt: now(), testGrant: true };
    if (!p.cheeses) p.cheeses = [];
    p.cheeses.push(c);
  }
}

function pickCheese(room, p, lat, lng) {
  const got = [];
  if (p.role !== 'mouse' || roleCode(p) !== 'white' || p.spectator || p.reviving || p.lat == null) return got;
  const need = cheeseNeedFor(room, now());
  // 前期满 6 块、后期满 5 块后不再吃地图上的奶酪；必须先用技能清空，才能继续攒
  if ((p.cheese || 0) >= need) return got;
  for (const c of (p.cheeses || [])) {
    if (got.length && (p.cheese || 0) >= need) break;
    if (c.eaten) continue;
    if (haversine(lat, lng, c.lat, c.lng) <= CHEESE_PICK_R) {
      c.eaten = true; c.eatenAt = now();
      p.cheese = (p.cheese || 0) + 1;
      p.cheeseEaten = (p.cheeseEaten || 0) + 1;
      got.push(c.id);
      if ((p.cheese || 0) >= need) break;
    }
  }
  // 吃满当前阶段门槛只解锁技能；冷却由使用技能时设置，不能因为又吃满就清掉冷却
  return got;
}

/* ---------------- 偷黄油（按住进度 + 多人合作 + 终局狂暴） ---------------- */
function oilBarrelAmount(room) {
  // 房主可设置“单鼠按住多少秒搬空一块”；0 表示按人数自动计算
  const forced = Math.round(Number(room.oilSeconds) || 0);
  if (forced > 0) return Math.max(10, Math.min(OIL_BARREL_MAX_SECONDS, forced));
  const mice = Math.max(1, activeMice(room));
  const cats = Math.max(1, activeRole(room, 'cat'));
  const total = Math.max(2, activeItemPlayers(room));
  // 单块基准随人数和本局时长增长；自动模式让 4猫+26鼠（共30人、90分钟局）约 3600 秒一块。
  // 多人同块只按 oilCoopSpeed 叠加，存在明显边际衰减，不再线性翻倍。
  const base = OIL_BASE_AMOUNT + mice * 9 + cats * 5;
  const crowd = Math.pow(Math.max(1, total / 4), 0.62);
  // 单块时间随本局总时长缩放：90分钟局按约3600秒设计，60分钟局约2400秒。
  const duration = Math.max(5, Number(room.durationMin) || OIL_LENGTH_REF_MIN);
  const lengthFactor = Math.max(0.35, Math.min(1.25, duration / OIL_LENGTH_REF_MIN));
  const scale = room.testMode ? 0.48 : 1;
  // 4猫26鼠长局：单块油量随本局时长线性缩放。
  // 60 分钟局约 4000 秒/块，90 分钟局约 6000 秒/块；10 块达标大约在 50–75 分钟。
  // 不能固定 12000 秒/块：30 人每块只有 2–3 只鼠，协作倍率约 1.3–1.4，
  // 12000 秒/块需要 2 小时以上才能搬空 10 块，1 小时局永远达不到终局条件。
  if (!room.testMode && duration >= 55 && total >= 20) {
    return Math.max(60, Math.min(OIL_BARREL_MAX_SECONDS, Math.round(4000 * duration / 60)));
  }
  const targetScale = 2.96;
  return Math.max(60, Math.min(OIL_BARREL_MAX_SECONDS, Math.round(base * crowd * lengthFactor * targetScale * scale)));
}
function oilBarrelCountFor(room) {
  // 房主可设置 1–24 个；0 表示按人数自动（6–12，30人约10）
  const forced = Math.round(Number(room.oilCountSetting) || 0);
  if (forced > 0) return Math.max(1, Math.min(24, forced));
  const n = Math.max(1, activeItemPlayers(room));
  if (!room.testMode && (Number(room.durationMin) || 0) >= 55 && n >= 20) return OIL_BARREL_MAX_COUNT;
  // 人数越多块越多：约每 3 人一块，6 人以下保底 6 块，30 人约 10 块
  return Math.max(OIL_BARREL_MIN_COUNT, Math.min(OIL_BARREL_MAX_COUNT, Math.ceil(n / 3)));
}
function oilThresholdFor(count) {
  // 12 块长局：偷到 10 块进终局（留 2 块给猫反扑）；10 块以下沿用 60%
  if (count >= 12) return count - 2;
  return Math.max(1, Math.min(count, Math.ceil(count * OIL_OPEN_RATIO)));
}
/* 只在 AREA.spots（步道/广场/路边）附近取黄油点，且避开开局中心与玩家起点 */
function oilRoadPoint(room, center, avoid, minFromCenter, minGap) {
  const pts = [];
  for (let i = 0; i < AREA.spots.length; i++) {
    const base = safeSpotWgs(AREA.spots[(i + rint(AREA.spots.length)) % AREA.spots.length]);
    const lat = base.lat + (Math.random() - 0.5) * 0.00007;   // ±3–4m，仍贴着步道
    const lng = base.lng + (Math.random() - 0.5) * 0.00009;
    const risk = riskFor(lat, lng);
    if (risk === 1 || risk === 3) continue;
    if (lakeDist(lat, lng) < 1.5) continue;
    if (landcoverUnsafe(lat, lng)) continue;
    if (oilPointBlocked(lat, lng)) continue;
    // 自动候选也要服从房主当前圈定的边界，不能因为 AREA.spots 在旧默认边界里就跑出圈。
    const g = wgs2gcj(lat, lng);
    const poly = (room.boundary && room.boundary.length >= 3) ? room.boundary : AREA.boundary;
    if (!pointInPoly(g.lat, g.lng, poly)) continue;
    if (distToPoly(g.lat, g.lng, poly) < 24) continue;
    const dc = haversine(lat, lng, center.lat, center.lng);
    if (dc < minFromCenter) continue;
    if (avoid.some((x) => haversine(lat, lng, x.lat, x.lng) < minGap)) continue;
    const minOther = avoid.length ? Math.min(...avoid.map((x) => haversine(lat, lng, x.lat, x.lng))) : dc;
    pts.push({ lat, lng, dc, score: Math.min(dc, 280) + minOther * 0.35 });
  }
  if (!pts.length) return null;
  pts.sort((a, b) => b.score - a.score);
  const top = pts.slice(0, Math.min(6, pts.length));
  return top[rint(top.length)];
}
function oilPointBlocked(lat, lng) {
  // 有真实底图掩膜时，水面和绿地统一按掩膜判断；没有掩膜才退回近似多边形。
  if (LANDCOVER_BITS) return landcoverUnsafe(lat, lng);
  const g = wgs2gcj(lat, lng);
  const greenPolys = AREA.green;
  return greenPolys.some((poly) => pointInPoly(g.lat, g.lng, poly));
}
/* 所有地图道具（油、奶酪、狩猎本能、隐身斗篷、额外生命、玩家起点）统一安全校验：
   校园边界内、离边界 45m 以上（由 riskFor 保证）、不进水、不进绿色山体。
   不再给水域/山体留 22–45 米的额外缓冲，否则水边和山脚道路上会整片不刷道具。 */
function pointSafeForItems(room, lat, lng, lakeMin, allowGreen) {
  if (lat == null || lng == null) return false;
  const risk = riskFor(lat, lng);
  if (risk === 1 || risk === 3) return false;          // 出校 / 离校界 45m 内
  if (LANDCOVER_BITS) {
    // 真实高德底图掩膜：蓝色水面/绿色山体一律拒绝，浅蓝步道、广场、建筑旁允许。
    if (landcoverUnsafe(lat, lng)) return false;
  } else {
    if (lakeDist(lat, lng) < 1.5) return false;
    if (!allowGreen && oilPointBlocked(lat, lng)) return false;
  }
  const poly = (room && room.boundary) || AREA.boundary;
  const g = wgs2gcj(lat, lng);
  if (!pointInPoly(g.lat, g.lng, poly)) return false;
  return true;
}

/* 自定义/小边界下自动补黄油：按当前校园多边形随机撒点。
   依次收紧“离边界/离玩家/离其他黄油”的距离，保证能补满 12 块，不出现全图只有 2 块。 */
function randomOilFillPoint(room, center, avoid, picked, opts) {
  const poly = (room && room.boundary && room.boundary.length >= 3) ? room.boundary : AREA.boundary;
  if (!poly || poly.length < 3) return null;
  let minLat = 90, maxLat = -90, minLng = 180, maxLng = -180;
  poly.forEach((pt) => {
    minLat = Math.min(minLat, Number(pt[0])); maxLat = Math.max(maxLat, Number(pt[0]));
    minLng = Math.min(minLng, Number(pt[1])); maxLng = Math.max(maxLng, Number(pt[1]));
  });
  const gap = Math.max(0, opts.gap || 0);
  const margin = Math.max(0, opts.margin || 0);
  const playerGap = Math.max(0, opts.playerGap || 0);
  for (let i = 0; i < 900; i++) {
    const glat = minLat + Math.random() * (maxLat - minLat);
    const glng = minLng + Math.random() * (maxLng - minLng);
    if (!pointInPoly(glat, glng, poly)) continue;
    if (margin > 0 && distToPoly(glat, glng, poly) < margin) continue;
    const w = gcj2wgs(glat, glng);
    if (!isFinite(w.lat) || !isFinite(w.lng)) continue;
    if (lakeDist(w.lat, w.lng) < 1.5) continue;
    if (landcoverUnsafe(w.lat, w.lng)) continue;
    if (oilPointBlocked(w.lat, w.lng)) continue;
    const dc = haversine(w.lat, w.lng, center.lat, center.lng);
    const dPlayer = avoid && avoid.length ? Math.min(...avoid.map((x) => haversine(w.lat, w.lng, x.lat, x.lng))) : 9999;
    if (playerGap && dPlayer < playerGap) continue;
    const dPicked = picked.length ? Math.min(...picked.map((x) => haversine(w.lat, w.lng, x.lat, x.lng))) : 9999;
    if (gap && picked.length && dPicked < gap) continue;
    return { lat: w.lat, lng: w.lng, dc, dPlayer, idx: -1, random: true };
  }
  return null;
}

function prepareOil(room) {
  room.oilSeq = 0;
  room.oilStolen = 0;
  room.oilBarrelsDone = 0;
  room.oilOpen = false;
  room.finalPhase = false;
  room.finalAt = 0;
  room.rage = false;
  room.rageAt = 0;
  room.kingDead = 0;
  room.kingOilSlowUntil = 0;
  room.rageCatchBonus = OIL_RAGE_CATCH_BONUS;
  room.lastOilTickAt = now();
  const center = room.center || { lat: 28.2483, lng: 113.0240 };
  const count = oilBarrelCountFor(room);
  const amount = oilBarrelAmount(room);
  room.oilBarrelCount = count;
  const goalSetting = Math.round(Number(room.oilFinalThresholdSetting) || 0);
  room.oilThreshold = goalSetting > 0 ? Math.min(count, Math.max(1, goalSetting)) : oilThresholdFor(count);
  const avoid = [...room.players.values()].filter((p) => p.lat != null).map((p) => ({ lat: p.lat, lng: p.lng }));
  // 开局点本身也作为禁止点：黄油至少离中心 80 米，且彼此至少 45 米
  avoid.push({ lat: center.lat, lng: center.lng });
  // 候选点：只从安全锚点取，避开山体、湖水、校园外和玩家脚下。
  const candidates = [];
  for (let spi = 0; spi < AREA.spots.length; spi++) {
    const sp = AREA.spots[spi];
    const sw = safeSpotWgs(sp);
    const lat = sw.lat + (Math.random() - 0.5) * 0.00007;
    const lng = sw.lng + (Math.random() - 0.5) * 0.00009;
    const risk = riskFor(lat, lng);
    if (risk === 1 || risk === 3) continue;
    if (lakeDist(lat, lng) < 1.5) continue;
    if (landcoverUnsafe(lat, lng)) continue;
    if (oilPointBlocked(lat, lng)) continue;
    // 自动候选也要服从房主当前圈定的边界，不能因为 AREA.spots 在旧默认边界里就跑出圈。
    const g = wgs2gcj(lat, lng);
    const poly = (room.boundary && room.boundary.length >= 3) ? room.boundary : AREA.boundary;
    if (!pointInPoly(g.lat, g.lng, poly)) continue;
    if (distToPoly(g.lat, g.lng, poly) < 24) continue;
    const dc = haversine(lat, lng, center.lat, center.lng);
    const dPlayer = avoid.length ? Math.min(...avoid.map((x) => haversine(lat, lng, x.lat, x.lng))) : 9999;
    if (dPlayer < 30) continue;
    candidates.push({ lat, lng, dc, dPlayer, idx: spi });
  }
  if (process.env.OIL_DEBUG) console.log('[OIL-CAND]', candidates.length, candidates.map(c=>[c.idx,Math.round(c.dc),c.lat.toFixed(4),c.lng.toFixed(4)].join('|')).join('  '));
  // 最远点贪心：第一个选离中心最远，之后每次选“离已选油点最远”的点。
  // 这样 12 个块会铺满校园四角，而不是全部堆在北门一条路上。
  room.oilPoints = [];
  let remaining = candidates.slice();
  const picked = [];
  // 房主在大厅点选的黄油位置优先使用；不足的数量再用最远点贪心自动补齐。
  const custom = [];
  (room.oilPositions || []).forEach((pt, idx) => {
    const lat = Array.isArray(pt) ? Number(pt[0]) : Number(pt && pt.lat);
    const lng = Array.isArray(pt) ? Number(pt[1]) : Number(pt && pt.lng);
    if (!isFinite(lat) || !isFinite(lng)) return;
    // 二次兜底：即使旧配置里残留水域/绿地黄油，开局也不会把它放出来。
    if (lakeDist(lat, lng) < 1.5 || oilPointBlocked(lat, lng) || landcoverUnsafe(lat, lng)) return;
    // 自定义点同样必须落在房主圈定的可活动范围内，否则鼠走到边界也够不到 25m，
    // 表现为“地图上看得见黄油，但靠近不弹偷油面板”。
    const g = wgs2gcj(lat, lng);
    const poly = (room.boundary && room.boundary.length >= 3) ? room.boundary : AREA.boundary;
    if (!pointInPoly(g.lat, g.lng, poly)) return;
    if (distToPoly(g.lat, g.lng, poly) < 24) return;
    const dc = haversine(lat, lng, center.lat, center.lng);
    custom.push({ lat, lng, dc, dPlayer: 9999, idx: -1, custom: true });
  });
  custom.forEach((c) => {
    if (picked.length >= count) return;
    picked.push(c);
  });
  while (remaining.length && picked.length < count) {
    let best = null, bestScore = -1;
    for (const c of remaining) {
      const gap = picked.length ? Math.min(...picked.map((x) => haversine(c.lat, c.lng, x.lat, x.lng))) : 9999;
      if (picked.length && gap < 28) continue;
      const score = (picked.length ? gap : c.dc) + c.dc * 0.12 + Math.min(c.dPlayer, 120) * 0.08;
      if (score > bestScore) { bestScore = score; best = c; }
    }
    if (!best) break;
    picked.push(best);
    remaining = remaining.filter((x) => x !== best);
  }
  // 极端情况下放宽到 18m 再补一轮，仍不重复同一栋楼。
  if (picked.length < count) {
    for (const c of candidates) {
      if (picked.length >= count) break;
      if (picked.some((x) => haversine(c.lat, c.lng, x.lat, x.lng) < 18)) continue;
      picked.push(c);
    }
  }
  // 安全锚点不够（例如房主把校园圈得比较小，或 30 人站位挤在一起）时，
  // 在房主圈定的真实多边形内随机撒点补满；分档放宽间距，绝不把黄油总数吐成 2 个。
  const fillTiers = [
    { gap: 28, margin: 45, playerGap: 30 },
    { gap: 18, margin: 28, playerGap: 20 },
    { gap: 12, margin: 14, playerGap: 10 },
    { gap: 8, margin: 6, playerGap: 0 },
    { gap: 4, margin: 0, playerGap: 0 }
  ];
  for (const tier of fillTiers) {
    let guard = 0;
    while (picked.length < count && guard++ < count * 20) {
      const p = randomOilFillPoint(room, center, avoid, picked, tier);
      if (!p) break;
      picked.push(p);
    }
    if (picked.length >= count) break;
  }
  if (process.env.OIL_DEBUG) console.log('[OIL-PICK]', picked.map(c=>[c.lat.toFixed(3),c.lng.toFixed(3)].join('|')).join('  '));
  picked.forEach((pos) => {
    room.oilPoints.push({
      id: 'oil' + (++room.oilSeq), lat: pos.lat, lng: pos.lng,
      total: amount, stolen: 0, complete: false,
      contributors: {}, completedBy: '', completedAt: 0
    });
  });
  if (process.env.OIL_DEBUG) {
    console.log('[OIL-DEBUG]', room.oilPoints.length, '/', count, AREA.spots.map((sp, i) => {
      const sw = safeSpotWgs(sp);
      return [i, Math.round(haversine(sw.lat, sw.lng, center.lat, center.lng)), oilPointBlocked(sw.lat, sw.lng) ? 'GREEN' : '', riskFor(sw.lat, sw.lng), Math.round(lakeDist(sw.lat, sw.lng))].join('|');
    }).join('  '));
  }
  room.oilTotal = room.oilPoints.reduce((n, p) => n + p.total, 0);
  room.oilStolen = 0;
  room.players.forEach((p) => {
    p.oilStolen = 0; p.oilLastStealAt = 0; p.oilScore = 0; p.oilBarrels = 0;
    p.oilHolding = false; p.oilHoldUntil = 0; p.oilPointId = null;
    p.oilAuto = false; p.oilAutoSince = 0;
  });
}
function nearestOilPoint(room, p) {
  if (!p || p.lat == null) return null;
  let best = null;
  (room.oilPoints || []).forEach((pt) => {
    if (pt.complete || pt.stolen >= pt.total) return;
    const d = haversine(p.lat, p.lng, pt.lat, pt.lng);
    if (d <= OIL_PICK_R && (!best || d < best.d)) best = { pt, d };
  });
  return best;
}
function startFinalPhase(room, t, setEnd) {
  if (room.finalPhase) return;
  room.finalPhase = true;
  room.oilOpen = true;   // 兼容旧前端/旧导出字段：表示已进入最后阶段
  room.finalAt = t;
  room.rage = true;
  room.rageAt = t;
  // 狂暴开始瞬间清空猫的抓捕冷却：狂暴期不限制抓捕
  room.players.forEach((p) => {
    if (p.role === 'cat' && !p.spectator) p.catchReadyAt = 0;
  });
  // 终局统一规则：所有鼠只剩 1 条命，额外生命在终局不再生效（正在隐身的也不会再刷出第二条）
  room.players.forEach((p) => {
    if (p.role !== 'mouse' || p.spectator) return;
    if ((p.lives || 0) > 1) p.lives = 1;
    if (roleCode(p) === 'king' && (p.lives || 0) > 1) p.lives = 1;
  });
  const beforeEndAt = room.endAt || 0;
  const remainMin = Math.max(0, Math.floor((beforeEndAt - t) / 60000));
  // 偷黄油提前达标：5 分钟基础 + 剩余分钟的四分之一，最多总计 10 分钟。
  // 自然进入狂暴终局时不动原结束时间，仍按剩余时间结束。
  if (setEnd) {
    const rageMs = finalRageMs(beforeEndAt - t);
    room.finalDurationMs = rageMs;
    room.endAt = t + rageMs;
    const bonusMin = Math.round((rageMs - OIL_FINAL_MS) / 60000);
    pushSystem(room, `🚨 偷满鼠胜目标（${room.oilBarrelsDone}/${room.oilThreshold} 块），剩余 ${remainMin} 分钟 → 狂暴 ${Math.round(rageMs / 60000)} 分钟（5 + ${bonusMin} 奖励）；终场仍有鼠存活，鼠队才胜利`);
  } else {
    room.finalDurationMs = Math.max(0, room.endAt - t);
    pushSystem(room, `🚨 进入狂暴终局，猫开始狂暴！鼠队必须偷满 ${room.oilThreshold} 块，并在终场至少 1 只存活`);
  }
  // 狂暴终局一开始，额外生命值就失效：已有的额外生命收回到基础 1 条，未拾取的生命道具全部撤掉。
  if (!room.lifeCutoffNotified) {
    room.lifeCutoffNotified = true;
    pushSystem(room, '⏳ 狂暴终局，额外生命值失效');
  }
  room.players.forEach((p) => {
    if (p.role === 'mouse' && !p.spectator && (p.lives || 0) > 1) p.lives = 1;
  });
  room._rowCache = null;   // 终局把额外生命收回成 1 条，成员列表要立刻刷新命数
  room.items.forEach((it) => {
    if (it.active && it.type === 'life') {
      it.active = false;
      it.retiredAt = now();
      it.retiredReason = 'rage_life_disabled';
    }
  });
  pushSystem(room, `🐱 猫狂暴：抓捕冷却取消（抓到后可立刻抓下一只）、假分身冷却固定 ${Math.round(CLONE_RAGE_CD/1000)} 秒，抓捕半径 +${OIL_RAGE_CATCH_BONUS} 米；鼠需守住终场（油量达标 + 至少 1 只存活）`);
  const finalMin = Math.max(0, Math.round((room.endAt - t) / 60000));
  setBroadcast(room, {
    kind: 'rage', tone: 'danger', kicker: '终局播报', icon: '🚨',
    title: '狂暴终局开始',
    detail: `油量 ${room.oilBarrelsDone || 0}/${room.oilThreshold || 0} · 终场 ${finalMin} 分钟 · 猫抓捕无冷却、半径 +${OIL_RAGE_CATCH_BONUS} 米 · 鼠需至少 1 只存活`
  });
  broadcast(room);
}
function startOilFinal(room, t) { startFinalPhase(room, t, true); }
function oilKingSlowMul(room, t) {
  return (room.kingOilSlowUntil || 0) > t ? 0.7 : 1;
}
function beginRunPhase(room, t) {
  if (!room || room.phase !== 'hide') return false;
  room.phase = 'run';
  room.oilStartedAt = t;
  room.startAt = t;
  room.endAt = t + room.durationMin * 60000;
  const firstSkillMs = tuneOf(room, 'cat', 'firstSkillSec') * 1000;
  room.players.forEach((p) => {
    if (p.role === 'cat' && !p.spectator) p.skillReadyAt = Math.max(p.skillReadyAt || 0, t + firstSkillMs);
  });
  if (firstSkillMs > 0) pushSystem(room, `🐱 猫的技能将在 ${Math.round(firstSkillMs / 1000)} 秒后首次就绪`);
  pushSystem(room, '🐱 猫队出发！游戏开始');
  setBroadcast(room, {
    kind: 'phase', tone: 'good', kicker: '阶段播报', icon: '🐱',
    title: '猫队出发，正式开始',
    detail: `鼠可以偷黄油了 · 本局 ${room.durationMin} 分钟 · 猫抓完所有鼠即胜`
  });
  room.dirty = true;
  return true;
}


/* 同一块黄油的“每人每秒”实际速率：合作曲线 × 工程鼠加成 × 鼠王减速 × 破坏猫减速。
   tickOil 的结算和 state 里给前端看的 coopSpeed 必须共用这一处，
   否则「人数×工程鼠×破坏猫」任意一项生效时，界面显示的速度和实际偷油速度会对不上。 */
function oilGroupSpeed(room, pt, list, t) {
  const n = Math.max(1, (list || []).length);
  const engineers = (list || []).filter((p) => roleCode(p) === 'engineer').length;
  let speed = oilCoopSpeed(n) * (1 + tuneOf(room, 'engineer', 'stealBonus') * engineers);
  if (engineers > 0) speed *= 1 + tuneOf(room, 'engineer', 'crewBonus');
  speed *= oilKingSlowMul(room, t);
  if (pt && pt.broken) speed *= tuneOf(room, 'mao', 'slow');
  return speed;
}
function tickOil(room, t) {
  if (room.phase !== 'run' || !(room.oilStartedAt > 0) || !room.oilPoints || !room.oilPoints.length) {
    room.lastOilTickAt = t;
    return;
  }
  const dt = Math.min(1.5, Math.max(0, (t - (room.lastOilTickAt || t)) / 1000));
  room.lastOilTickAt = t;
  if (dt <= 0) return;
  let changed = false;
  const groups = new Map();
  room.players.forEach((p) => {
    if (p.role !== 'mouse' || p.spectator || p.reviving || p.lat == null) return;
    const manualOn = !!p.oilHolding && t <= (p.oilHoldUntil || 0);
    // 自动偷油：不依赖前端心跳；离开黄油范围只暂停，回到范围自动继续。
    if (!manualOn && !p.oilAuto) {
      if (p.oilHolding) { p.oilHolding = false; p.oilPointId = null; }
      return;
    }
    if (!p.oilAuto && t > (p.oilHoldUntil || 0)) {
      p.oilHolding = false; p.oilPointId = null;
      return;
    }
    let best = null;
    const latLimit = (OIL_PICK_R / 111000) * 1.15;
    const lngLimit = (OIL_PICK_R / (111000 * Math.max(0.2, Math.cos(p.lat * Math.PI / 180)))) * 1.15;
    (room.oilPoints || []).forEach((pt) => {
      if (pt.complete) return;
      // 先用便宜的经纬度差粗筛，只有附近油点才做 haversine；24 点 × 50 人时也不会白算。
      if (Math.abs(p.lat - pt.lat) > latLimit || Math.abs(p.lng - pt.lng) > lngLimit) return;
      const d = haversine(p.lat, p.lng, pt.lat, pt.lng);
      if (d <= OIL_PICK_R && (!best || d < best.d)) best = { pt, d };
    });
    if (!best) {
      // 自动模式：暂时暂停，不清除 oilAuto，走回来就会继续。
      p.oilHolding = false; p.oilPointId = null;
      return;
    }
    if (p.oilAuto) {
      p.oilHolding = true;
      p.oilHoldUntil = t + OIL_AUTO_KEEP_MS;
      p.oilAutoSince = p.oilAutoSince || t;
    }
    if (!p.oilHolding || t > (p.oilHoldUntil || 0)) return;
    const key = best.pt.id;
    if (!groups.has(key)) groups.set(key, { pt: best.pt, list: [] });
    groups.get(key).list.push(p);
  });

  // 同一块黄油合并结算：N 人不是 N 倍，而是 oilCoopSpeed(N) 倍。
  // 曲线一直递增、边际递减，渐近封顶 2.6 倍；新增一人始终有增益，只是越来越小。
  // 工程鼠参与时额外加两层：
  // 1) 每只工程鼠按 engineer.stealBonus 放大整组速度（默认 1 = 每只翻倍）；
  // 2) 只要队里有至少 1 只工程鼠，整组再吃一次 engineer.crewBonus（默认 +25%）。
  groups.forEach(({ pt, list }) => {
    const n = list.length;
    const speed = oilGroupSpeed(room, pt, list, t);
    const add = Math.min(dt * speed, Math.max(0, pt.total - pt.stolen));
    if (add <= 0) return;
    const share = add / n;
    pt.stolen = Math.min(pt.total, pt.stolen + add);
    list.forEach((p) => {
      p.oilStolen = Math.round(((p.oilStolen || 0) + share) * 10) / 10;
      p.oilScore = Math.min(25, (p.oilScore || 0) + share * 0.32);
      pt.contributors[p.id] = Math.round(((pt.contributors[p.id] || 0) + share) * 10) / 10;
    });
    room.oilStolen = Math.min(room.oilTotal, (room.oilStolen || 0) + add);
    changed = true;
    if (pt.stolen >= pt.total) {
      const by = list.slice().sort((a, b) => (pt.contributors[b.id] || 0) - (pt.contributors[a.id] || 0))[0];
      pt.complete = true;
      pt.completedBy = by.id;
      pt.completedAt = t;
      by.oilBarrels = (by.oilBarrels || 0) + 1;
      if (roleCode(by) === 'engineer') {
        by.shieldCharge = 1;
        pushSystem(room, `🛡️ ${by.name} 搬空一块黄油，获得一次无敌护盾（可主动开启）`);
      }
      list.forEach((p) => { p.oilHolding = false; p.oilPointId = null; });
      room.oilBarrelsDone = (room.oilBarrelsDone || 0) + 1;
      pushSystem(room, `🧈 ${by.name} 搬空第 ${room.oilBarrelsDone} 块油（${room.oilBarrelsDone}/${room.oilBarrelCount}）`);
      if (room.oilBarrelsDone === 1) {
        const contributors = Object.entries(pt.contributors || {})
          .sort((a, b) => b[1] - a[1])
          .map(([id]) => room.players.get(id)).filter(Boolean).map((p) => p.name);
        const listText = contributors.join('、');
        const firstText = `📢 全图播报：第 1 块黄油已被搬空！完成人 ${by.name}${listText ? `；参与鼠：${listText}` : ''}`;
        pushSystem(room, firstText);
        setBroadcast(room, {
          kind: 'oil', tone: 'gold', kicker: '黄油战报', icon: '🧈',
          title: '首块黄油已搬空',
          detail: `${by.name} 完成${listText ? ` · 参与：${listText}` : ''} · 进度 ${room.oilBarrelsDone}/${room.oilBarrelCount}`
        });
      }
      if (room.oilBarrelsDone >= room.oilBarrelCount) {
        // 黄油搬空不等于立刻赢：进入狂暴终局，终场还要同时满足油量目标与存活条件
        if (!room.oilOpen) startOilFinal(room, t);
        pushSystem(room, '🧈 所有黄油都已搬空！进入狂暴终局；终场仍有鼠存活且油量达标，鼠队才胜利');
      } else if (!room.oilOpen && room.oilBarrelsDone >= room.oilThreshold) {
        startOilFinal(room, t);
      } else if (room.oilOpen && room.oilThreshold > 0 && room.oilBarrelsDone === room.oilThreshold) {
        pushSystem(room, `🧈 鼠胜油量已达标（${room.oilThreshold} 块）；守住到终场结束，且至少 1 只鼠存活`);
      }
      broadcast(room);
    }
  });
  if (changed) room.dirty = true;
}
function effectiveCatchRadius(room) {
  return (room.catchRadius || 20) + (room.rage ? OIL_RAGE_CATCH_BONUS : 0);
}
function catchRadiusForCat(room, cat, t) {
  let r = effectiveCatchRadius(room) * ((cat && (cat.huntUntil || 0) > (t || now())) ? 2 : 1);
  if (cat && room.vision && room.vision.ownerId === cat.id && (room.vision.until || 0) > (t || now())) {
    r += tuneOf(room, 'nightmare', 'catchBonus');
  }
  return r;
}
function cloneCooldown(room) {
  if (room.rage) return CLONE_RAGE_CD;
  return itemStageFor(room, now()) === 'late' ? CLONE_LATE_CD : CLONE_CD;
}
function escapeHopAllowed(room, lat, lng) {
  if (lat == null || lng == null) return false;
  // 逃生本能只限制在真实校园 + 房主圈定的边界内；
  // 水域、山体、绿地都可以落点（用户明确要求“就是要乱跳”），但绝不出圈。
  if (!inCampus(lat, lng)) return false;
  if (room && room.boundary && room.boundary.length >= 3) {
    const g = wgs2gcj(lat, lng);
    if (!pointInPoly(g.lat, g.lng, room.boundary)) return false;
  }
  return true;
}

function escapeJumpBase(room) {
  const n = Number(room && room.mouseEscapeJump);
  // 小白鼠逃生本能：每次跳跃至少 90 米、最多 150 米；管理员可在 90–150 之间调控。
  return Number.isFinite(n) ? Math.max(90, Math.min(150, n)) : 120;
}
function escapeFallbackPoint(room, p, avoid) {
  // 常规随机跳失败（贴边界/贴湖/贴山）时，仍然必须跳：
  // 先环形找一个校内点；能找到就返回，哪怕离猫近一点。
  const startAng = Math.random() * Math.PI * 2;
  const base = escapeJumpBase(room);
  const start = Math.max(90, Math.round(base * 0.55));
  const max = Math.max(150, Math.round(base * 1.2));
  let nearest = null;
  for (let d = start; d <= max; d += 6) {
    for (let i = 0; i < 72; i++) {
      const ang = startAng + (i * Math.PI * 2) / 72;
      const lat = p.lat + (d * Math.cos(ang)) / 111132;
      const lng = p.lng + (d * Math.sin(ang)) / (111132 * Math.cos(p.lat * Math.PI / 180));
      if (!escapeHopAllowed(room, lat, lng)) continue;
      if (!nearest) nearest = { lat, lng };
      if (!avoid.some((x) => haversine(lat, lng, x.lat, x.lng) < 22)) {
        return { lat, lng };
      }
    }
  }
  if (nearest) return nearest;

  // 极端情况下（自定义边界非常小），在校园外包框内随机采样保底。
  for (let i = 0; i < 1200; i++) {
    const lat = p.lat + (Math.random() * 2 - 1) * 0.0022;
    const lng = p.lng + (Math.random() * 2 - 1) * 0.0022;
    if (escapeHopAllowed(room, lat, lng)) return { lat, lng };
  }
  return null;
}
function escapeHop(room, p) {
  if (p.lat == null || p.lng == null) return false;
  const avoid = [...room.players.values()]
    .filter((x) => x.role === 'cat' && x.lat != null)
    .map((x) => ({ lat: x.lat, lng: x.lng }));
  let pos = null;
  const base = escapeJumpBase(room);
  for (let i = 0; i < 140; i++) {
    const ang = Math.random() * Math.PI * 2;
    const d = Math.max(90, Math.min(150, base * (0.86 + Math.random() * 0.28)));
    const lat = p.lat + (d * Math.cos(ang)) / 111132;
    const lng = p.lng + (d * Math.sin(ang)) / (111132 * Math.cos(p.lat * Math.PI / 180));
    if (!escapeHopAllowed(room, lat, lng)) continue;
    if (!avoid.every((x) => haversine(lat, lng, x.lat, x.lng) >= 22)) continue;
    pos = { lat, lng };
    break;
  }
  if (!pos) pos = escapeFallbackPoint(room, p, avoid);
  // 所有候选都必须过 escapeHopAllowed；兜底也找不到时理论上只在极小边界出现。
  if (!pos) return false;
  p.lat = pos.lat; p.lng = pos.lng; p.acc = 5; p.speed = 0;
  p.ts = now(); p.lastSeen = now(); p.offline = false;
  if (!p.trail) p.trail = [];
  p.trail.push({ lat: pos.lat, lng: pos.lng, t: now() });
  if (p.trail.length > 40) p.trail.shift();
  room.dirty = true;
  return true;
}

function spawnClone(room, p) {
  if (p.lat == null || p.lng == null) return null;
  const avoid = [...room.players.values()].filter((x) => x.lat != null).map((x) => ({ lat: x.lat, lng: x.lng }));
  const pos = randAround(room, p, avoid, 16, 22, 52) || randPoint(room, avoid, 16) ||
    { lat: p.lat + 0.00025, lng: p.lng + 0.00025 };
  if (!pos) return null;
  room.clones = (room.clones || []).filter((c) => c.until > now() && c.ownerId !== p.id);
  const clone = {
    id: 'cl' + rid(), ownerId: p.id, name: p.name, emoji: '🐱',
    lat: pos.lat, lng: pos.lng, createdAt: now(), until: now() + cloneDurationMs(room), catches: 0
  };
  room.clones.push(clone);
  return clone;
}

function cloneTick(room, t) {
  if (!room.clones || !room.clones.length) return;
  // 分身自然结束或被抢奶酪提前结束时，冷却从“效果结束”这一刻开始算。
  room.clones.forEach((c) => {
    if (c.until > t) return;
    const owner = room.players.get(c.ownerId);
    if (!owner) return;
    const cdEnd = c.until + cloneCooldown(room);
    owner.skillReadyAt = owner.skillReadyAt ? Math.min(owner.skillReadyAt, cdEnd) : cdEnd;
  });
  room.clones = room.clones.filter((c) => c.until > t);
  if (room.phase !== 'run') return;
  const mice = [...room.players.values()].filter((p) => p.role === 'mouse' && !p.spectator && !p.reviving && p.lat != null);
  for (const c of room.clones) {
    if (c.until <= t) continue;
    // 假分身主动追最近的“真鼠或假老鼠”：假老鼠也是有效目标，不再只靠碰巧路过。
    let target = null, targetD = Infinity, targetKind = '';
    for (const m of mice) {
      if ((m.ghostUntil || 0) > t) continue;
      const d = haversine(c.lat, c.lng, m.lat, m.lng);
      if (d < targetD) { target = m; targetD = d; targetKind = 'mouse'; }
    }
    for (const dcy of (room.decoys || []).filter((d) => d.until > t)) {
      const d = haversine(c.lat, c.lng, dcy.lat, dcy.lng);
      if (d < targetD) { target = dcy; targetD = d; targetKind = 'decoy'; }
    }
    if (target) {
      c.targetId = target.id;
      c.targetKind = targetKind;
      const step = CLONE_SPEED * 0.5;
      if (targetD > 0.01) {
        const k = Math.min(1, step / targetD);
        c.lat += (target.lat - c.lat) * k;
        c.lng += (target.lng - c.lng) * k;
      }
      room.dirty = true;
    }
    for (const m of mice) {
      if ((m.ghostUntil || 0) > t) continue;
      const d = haversine(c.lat, c.lng, m.lat, m.lng);
      if (d > CLONE_CATCH_R) continue;
      const engineerShielded = roleCode(m) === 'engineer' && (m.shieldUntil || 0) > t;
      const lost = engineerShielded ? 0 : (m.cheese || 0);
      if (!engineerShielded) m.cheese = 0;
      m.cheeseLost = (m.cheeseLost || 0) + lost;
      m.cloneHitAt = t;
      m.cloneLastLost = lost;
      m.cloneLastBy = c.name;
      // 工程鼠开盾时，分身抓到也只削 5 秒护盾：不扣命、不清空分身命中计数。
      if (!engineerShielded) m.cloneCaughtCount = (m.cloneCaughtCount || 0) + 1;
      // 不同老鼠被分身命中，额外破坏各自的技能贮备
      let cloneEffect = '';
      if (engineerShielded) {
        m.shieldUntil = Math.max(t, (m.shieldUntil || 0) - 5000);
        cloneEffect = `无敌护盾 -5 秒（剩余 ${Math.max(0, Math.ceil((m.shieldUntil - t) / 1000))} 秒）`;
      } else if (roleCode(m) === 'southern' && !m.punchReady) {
        m.punchM = Math.max(0, Math.floor((m.punchM || 0) / 2));
        cloneEffect = '拳击蓄力路程减半';
      } else if (roleCode(m) === 'white' && lost > 0) {
        cloneEffect = '奶酪被抢空';
      }
      m.cloneLastEffect = cloneEffect;
      let lifeConsumed = false;
      let cloneSheltered = false;
      if (!engineerShielded && m.cloneCaughtCount >= 3) {
        // 第 3 次分身命中本来要扣 1 条命；在鼠王庇护圈内先用掉这一次庇护。
        if (shelterReadyFor(room, m)) {
          m.shelterUsed = 1;
          m.cloneCaughtCount = 0;
          m.laserHitCount = 0;
          m.laserMarked = 0;
          cloneSheltered = true;
          cloneEffect = '鼠王庇护挡下致命一击';
        } else if ((m.lives || 0) > 0) {
          m.lives -= 1;
          lifeConsumed = true;
          m.cloneCaughtCount = 0;
          // 额外生命同样走“隐身 20 秒 → 原地复活 + 8 秒无敌”，复活后只剩 1 条命
          if ((m.lives || 0) > 0 && roleCode(m) !== 'king') {
            m.reviving = true;
            m.reviveStartedAt = t;
            m.ghostUntil = 0;
            m.oilHolding = false; m.oilAuto = false;
            pushSystem(room, `💖 ${m.name} 用掉额外生命：隐身 20 秒后原地复活，无敌 8 秒，只剩 1 条命`);
          }
        }
      }
      c.catches += 1;
      c.until = t; // 分身抓到一次就消失，避免连续抢奶酪
      const owner = room.players.get(c.ownerId);
      if (owner) owner.cloneHits = (owner.cloneHits || 0) + 1;
      room.cloneCaptures.push({
        t, owner: owner ? owner.name : '', mouse: m.name, mouseId: m.id, cheeseLost: lost,
        lat: m.lat, lng: m.lng, dist: Math.round(d * 10) / 10,
        lifeConsumed, livesLeft: m.lives || 0, cloneHitCount: m.cloneCaughtCount
      });
      // 只有小白鼠有“专属奶酪被抢”的概念；其它鼠被抓只报抓到，不再提“没有抢到奶酪”。
      const isWhiteMouse = roleCode(m) === 'white';
      const cheeseText = isWhiteMouse ? (lost > 0 ? `抢走 ${lost} 块奶酪` : '没有抢到奶酪') : '';
      pushSystem(room, `🐾 ${owner ? owner.name : '猫'} 的假老鼠追上了 ${m.name}${engineerShielded ? `，工程护盾 -5 秒，免疫了扣命` : cheeseText ? `，${cheeseText}` : ''}${cloneSheltered ? '，鼠王庇护挡下第 3 次分身本应扣掉的 1 条命（庇护已用完）' : ''}${lifeConsumed ? `（第 3 次被分身抓到，消耗 1 条生命，剩余 ${m.lives} 条）` : ''}`);
      setBroadcast(room, {
        kind: 'skill', tone: 'danger', kicker: '分身战报', icon: '🐾',
        title: `${owner ? owner.name : '猫'}的分身追上了${m.name}`,
        detail: cloneSheltered ? '鼠王庇护挡下致命一击 · 本鼠庇护已用完 · 分身命中计数清零' : engineerShielded ? '工程护盾 -5 秒 · 本次不扣命、不清空奶酪' : (isWhiteMouse ? cheeseText : '目标已被分身抓到')
      });
      room.dirty = true;
      break;
    }
    // 分身抓到假老鼠：只消失，不伤真鼠、不进入奶酪结算
    const decoy = (room.decoys || [])
      .filter((d) => d.until > t)
      .map((d) => ({ d, dist: haversine(c.lat, c.lng, d.lat, d.lng) }))
      .filter((x) => x.dist <= CLONE_CATCH_R)
      .sort((a, b) => a.dist - b.dist)[0];
    if (decoy) {
      room.decoys = room.decoys.filter((d) => d.id !== decoy.d.id);
      c.catches += 1;
      c.until = t;
      const owner = room.players.get(c.ownerId);
      if (owner) owner.cloneHits = (owner.cloneHits || 0) + 1;
      pushSystem(room, `🧸 ${owner ? owner.name : '猫'} 的分身抓到一只假老鼠，假老鼠立即消失`);
      setBroadcast(room, {
        kind: 'skill', tone: 'info', kicker: '假老鼠战报', icon: '🧸',
        title: `${owner ? owner.name : '猫'}的分身抓到假老鼠`,
        detail: `这是 ${decoy.d.ownerName} 放出的假老鼠 · 不是真鼠 · 已消失`
      });
      room.dirty = true;
    }
  }
}

function revivePlayer(room, p, lat, lng) {
  if (lat == null || lng == null) {
    if (p.lat != null) { lat = p.lat; lng = p.lng; }
    else {
      const pos = randPoint(room, [], 0);
      if (!pos) return false;
      lat = pos.lat; lng = pos.lng;
    }
  }
  p.lat = lat; p.lng = lng; p.ts = now(); p.acc = 0;
  p.reviving = false; p.reviveStartedAt = 0;
  // 复活后只剩 1 条命，并获得 8 秒无敌（ghostUntil 同时让猫/激光/分身都打不到）
  if ((p.lives || 0) < 1) p.lives = 1;
  p.revivedAt = now();
  p.ghostUntil = now() + 8000;
  // 文案要跟实际操作一致：手动换点复活时不能再说“原地复活”
  const movedFromDeath = (p.deathLat != null && p.deathLng != null) ? haversine(lat, lng, p.deathLat, p.deathLng) : 0;
  pushSystem(room, movedFromDeath > 15
    ? `✨ ${p.name} 隐身结束，在选定的复活点复活（离倒下位置 ${Math.round(movedFromDeath)} 米）；8 秒无敌保护，此后只剩 1 条命`
    : `✨ ${p.name} 隐身结束，在原地复活；8 秒无敌保护，此后只剩 1 条命`);
  room.dirty = true;
  return true;
}

function pushSystem(room, text, opts) {
  const msg = { id: 'sys', n: '系统', e: '📣', text, t: now(), sys: true };
  if (opts && opts.silent) msg.silent = true;
  room.chat.push(msg);
  if (room.chat.length > 80) room.chat.splice(0, room.chat.length - 80);
  room.dirty = true;
}
/* 全图播报：结构化两行（短标题 + 关键细节），前端按类型上色、排队播放 */
function setBroadcast(room, info) {
  const title = String(info.title || '').trim();
  const detail = String(info.detail || '').trim();
  if (!title && !detail) return;
  const seq = (room.broadcastSeq || 0) + 1;
  room.broadcastSeq = seq;
  room.broadcast = {
    id: seq, at: now(), kind: info.kind || 'info', tone: info.tone || '',
    kicker: info.kicker || '全图播报', icon: info.icon || '📢',
    title: title || detail, detail: title ? detail : '',
    text: info.text || [title, detail].filter(Boolean).join(' · ')
  };
  return room.broadcast;
}
function warnPlayer(room, p, reason) {
  const t = now();
  if (t - (p.lastWarnAt || 0) < 30000) return p.warnings || 0;
  p.warnings = (p.warnings || 0) + 1;
  p.lastWarnAt = t;
  p.lastWarnReason = reason;
  room.notices.push({
    id: 'n' + (++room.noticeSeq), t, pid: p.id, name: p.name, n: p.warnings,
    type: p.warnings >= 3 ? 'critical' : 'warn',
    text: `${p.name}：${reason}（第 ${p.warnings}/3 次警告）`
  });
  if (room.notices.length > 60) room.notices.shift();
  pushAdminMessage(room, p, 'warning', `${reason}（第 ${p.warnings}/3 次警告）`);
  room.dirty = true;
  return p.warnings;
}

function assignRoles(room, catsCount, miceCount) {
  const list = [...room.players.values()].filter((p) => !p.spectator);
  const total = list.length;
  if (!total) return { cats: 0, mice: 0 };
  const wantCats = Math.max(0, Math.min(catsCount | 0, Math.max(0, total - 1)));
  const explicitCats = list.filter((p) => p.role === 'cat');

  // 猫只能由管理员指定：已经指定过的猫全部保留，其他所有人（含待定）默认都是鼠。
  // 一个猫都没指定时，只有管理员把“猫的数量”设成大于 0 才按数量随机补猫；
  // 数量为 0（默认）时全员都是鼠。
  if (explicitCats.length) {
    list.forEach((p) => {
      if (p.role !== 'cat') p.role = 'mouse';
      p.emoji = roleEmoji(p.role);
      syncRoleRc(p);
    });
    const cats = explicitCats.length;
    room.catsCount = cats;
    room.rolesAssigned = true;
    room.dirty = true;
    return { cats, mice: total - cats };
  }

  if (wantCats === 0) {
    list.forEach((p) => { p.role = 'mouse'; p.emoji = roleEmoji('mouse'); syncRoleRc(p); });
    room.rolesAssigned = true;
    room.dirty = true;
    return { cats: 0, mice: total };
  }

  shuffle(list);
  list.forEach((p, i) => {
    p.role = i < wantCats ? 'cat' : 'mouse';
    p.emoji = roleEmoji(p.role);
    syncRoleRc(p);
  });
  room.rolesAssigned = true;
  room.dirty = true;
  return { cats: wantCats, mice: total - wantCats };
}
/* ---------------- 奖金 ---------------- */
function sumPrize(room) {
  return [...room.players.values()].reduce((n, p) => n + (p.prize || 0), 0) + (room.pot || 0);
}
function movePrizeToPot(room, victim) {
  const amount = Math.max(0, Math.round(victim.prize || 0));
  victim.prize = 0;
  room.pot = (room.pot || 0) + amount;
  return amount;
}
function settleCatWin(room) {
  const all = [...room.players.values()];
  const cats = all.filter((p) => p.role === 'cat' && !p.spectator);
  if (!cats.length) return;
  const total = sumPrize(room);
  const sumCatches = cats.reduce((n, p) => n + (p.captures || 0), 0);
  // 50% 平均分（没抓到的猫也有基础份），50% 按抓捕数分配（抓得多的多拿）
  cats.forEach((p) => {
    const equal = total * 0.5 / cats.length;
    const byCatch = sumCatches > 0 ? total * 0.5 * ((p.captures || 0) / sumCatches) : total * 0.5 / cats.length;
    p.prize = equal + byCatch;
  });
  all.filter((p) => p.role !== 'cat').forEach((p) => { p.prize = 0; });
  room.pot = 0;
  pushSystem(room, `🏆 鼠已全灭：奖池 ¥${Math.round(total)} 按「50% 平均 + 50% 抓捕数」分给 ${cats.length} 只猫`);
}
function settleMouseWin(room) {
  const survivors = [...room.players.values()].filter((p) => p.role === 'mouse' && !p.spectator);
  if (!survivors.length) return;
  const total = sumPrize(room);
  survivors.forEach((p) => { p.prize = total / survivors.length; });
  [...room.players.values()].filter((p) => !survivors.includes(p)).forEach((p) => { p.prize = 0; });
  // 鼠胜时所有参赛鼠保底拿回入场奖金
  const entry = Math.max(0, Number(room.prize) || 3);
  [...room.players.values()].filter((p) => p.role === 'mouse').forEach((p) => { p.prize = Math.max(entry, p.prize || 0); });
  room.pot = 0;
  pushSystem(room, `🏆 鼠队胜利：全部奖池 ¥${Math.round(total)} 由最后存活的 ${survivors.length} 只鼠平均分`);
}


function nearestOpponentDist(room, p) {
  let best = Infinity;
  room.players.forEach((x) => {
    if (x.id === p.id || x.spectator || !x.lat || p.lat == null) return;
    if (p.role === 'cat' ? x.role !== 'mouse' : x.role !== 'cat') return;
    best = Math.min(best, haversine(p.lat, p.lng, x.lat, x.lng));
  });
  return isFinite(best) ? Math.round(best * 10) / 10 : null;
}

function markHuntCapture(room, actor) {
  if ((actor.huntUntil || 0) <= now()) return;
  actor.huntCaptures = (actor.huntCaptures || 0) + 1;
  const hit = [...(room.items || [])].reverse().find((i) => i.type === 'hunt' && i.usedBy === actor.id && !i.huntHit);
  if (hit) { hit.huntHit = true; hit.huntHitAt = now(); }
}

function markLifeSave(room, target) {
  target.lifeSaves = (target.lifeSaves || 0) + 1;
  const saved = [...(room.items || [])].reverse().find((i) => i.type === 'life' && i.usedBy === target.id && !i.lifeSaved);
  if (saved) { saved.lifeSaved = true; saved.lifeSavedAt = now(); }
}

function logEscape(room, cat, mouse, dist) {
  if (!mouse || mouse.role !== 'mouse' || mouse.spectator) return;
  if ((mouse.ghostUntil || 0) > now() || mouse.reviving) return;
  mouse.escapes = (mouse.escapes || 0) + 1;
  room.escapes.push({
    t: now(), catId: cat.id, cat: cat.name, mouseId: mouse.id, mouse: mouse.name,
    d: Math.round(dist * 10) / 10, lat: mouse.lat, lng: mouse.lng
  });
  if (room.escapes.length > 80) room.escapes.shift();
}

/* 结算评分 v4：基础 20 分不参与权重；其余表现分按角色系数放大；胜方额外 +30。
   分钱权重：活鼠 5.0，出局鼠 1.0，猫 2.0 + 0.4×抓捕数。 */
function roleScoreWeight(p) {
  const def = p ? roleDef(p.rc) : null;
  const w = def ? Number(def.scoreWeight) : 1;
  return Number.isFinite(w) && w > 0 ? w : 1;
}
function mouseContributionIndex(p) {
  return Math.max(0, (p.oilStolen || 0) + 5 * (p.cheeseEaten || 0));
}
function mouseOutComp(p) {
  // 出局鼠重大贡献补偿：综合贡献 ≥100 才有，封顶 8 分。
  if (mouseContributionIndex(p) < 100) return 0;
  return Math.min(8, Math.round(((p.oilStolen || 0) * 0.02 + (p.cheeseEaten || 0) * 0.3) * 10) / 10);
}
function payoutCoef(p) {
  if (p.guest) return 0;
  if (p.role === 'cat') return 2.0 + 0.4 * (p.captures || 0);
  return p.spectator ? 1.0 : 5.0;
}
function outMouseZero(s, p) {
  if (!p || p.role !== 'mouse' || !p.spectator) return false;
  // 综合贡献 <70、又没有任何道具/躲避贡献的早出局鼠，允许 0 元；活鼠和猫永远不为 0。
  return mouseContributionIndex(p) < 70 && (s.used || 0) === 0 && (p.escapes || 0) === 0;
}
function scorePlayers(room) {
  const end = room.endedAt || now();
  const start = room.roundStartedAt || room.startedAt || room.createdAt || end;
  const minutes = Math.max(1, (end - start) / 60000);
  const items = room.items || [];
  const list = [...room.players.values()]
    .filter((p) => p.role === 'cat' || p.role === 'mouse')
    .map((p) => {
      const used = items.filter((i) => i.usedBy === p.id);
      const picked = items.filter((i) => i.pickedBy === p.id);
      let itemScore = 0;
      used.forEach((it) => {
        itemScore += 3;
        if (it.type === 'cloak' && it.useNearDist != null && it.useNearDist <= 80) itemScore += 4;
        if (it.type === 'hunt' && it.huntHit) itemScore += 5;
        if (it.type === 'life' && it.lifeSaved) itemScore += 5;
      });
      itemScore = Math.min(25, Math.round(itemScore));
      let survivalScore = 0, evadeScore = 0, captureScore = 0, cheeseScore = 0, oilScore = 0, bonusScore = 0, finalScore = 0, penalty = 0, victoryBonus = 0, compScore = 0;
      if (p.role === 'mouse') {
        const aliveSec = Math.max(0, ((p.spectator ? (p.outAt || end) : end) - start) / 1000);
        survivalScore = Math.min(35, Math.round((aliveSec / Math.max(1, minutes * 60)) * 35));
        evadeScore = Math.min(25, Math.round((p.escapes || 0) * 5));
        cheeseScore = Math.min(10, Math.round((p.cheeseEaten || 0) * 2));
        oilScore = Math.min(30, Math.round((p.oilStolen || 0) * 0.8));
        finalScore = (room.finalPhase && !p.spectator) ? 15 : 0;
        bonusScore = (!p.spectator ? 10 : 0) + Math.min(10, Math.round((p.lifeSaves || 0) * 5));
        if (p.spectator) compScore = mouseOutComp(p);
      } else {
        // 每抓 1 只 +10，不设 45 分上限；猫抓得越多分越高
        captureScore = Math.round((p.captures || 0) * 10);
        const remainRatio = room.oilTotal ? Math.max(0, room.oilTotal - (room.oilStolen || 0)) / room.oilTotal : 0;
        const oilTimeFactor = Math.min(1, Math.max(0, minutes / 5));
        oilScore = Math.min(25, Math.round(remainRatio * 25 * oilTimeFactor));
        bonusScore = Math.min(15, Math.round((p.huntCaptures || 0) * 5) + Math.round((p.cloneHits || 0) * 5));
      }
      penalty = Math.min(30, Math.round((p.warnings || 0) * 5));
      const perfScore = Math.max(0, survivalScore + evadeScore + captureScore + itemScore + cheeseScore + oilScore + bonusScore + finalScore + compScore - penalty);
      const roleWeight = roleScoreWeight(p);
      const weightedPerf = Math.round(perfScore * roleWeight);
      const roleBonus = weightedPerf - perfScore;
      let total = 20 + weightedPerf;
      const winnerRole = room.winner || '';
      if (winnerRole && p.role === winnerRole) {
        victoryBonus = 30;
        total += victoryBonus;
      }
      const coef = payoutCoef(p);
      const shareScore = Math.max(0, Math.round(total));
      // 奖金按「总分占比」分配：分数高就多拿，不再乘角色系数（否则低分高系数会反超高分）。
      // coef 仅保留在战绩表里做参考，不参与分钱计算。
      // 评分明细要让玩家一眼算得出来：先列表现分，再写乘权重，最后才是基础分和胜方加成，
      // 不能把「权重」写成加号（旧文案 “×1.50 +3” 会被读成加 3 分）。
      const perfParts = [
        [p.role === 'mouse' ? '生存' : '抓捕', p.role === 'mouse' ? survivalScore : captureScore],
        ['躲避', p.role === 'mouse' ? evadeScore : 0],
        ['道具', itemScore],
        ['奶酪', p.role === 'mouse' ? cheeseScore : 0],
        [p.role === 'mouse' ? '偷黄油' : '守油', oilScore],
        ['终局生存', finalScore],
        ['奖励', bonusScore],
        ['出局补偿', compScore],
        ['警告', -penalty]
      ].filter((x) => x[1] !== 0).map((x) => `${x[0]} ${x[1] > 0 ? '' : '-'}${Math.abs(x[1])}`);
      const detail = [
        `表现分 ${perfScore}${perfParts.length ? `（${perfParts.join(' + ')}）` : ''}`,
        `× 角色权重 ${roleWeight.toFixed(2)} = ${weightedPerf}`,
        `+ 基础分 20`,
        victoryBonus ? `+ 胜方加成 ${victoryBonus}` : null,
        `= 总分 ${total}`,
        `分成：按总分占比（总分 ${total}）`
      ].filter(Boolean).join('；');
      return {
        id: p.id, name: p.name, role: p.role, rc: p.rc || '', total,
        roleWeight, roleBonus,
        survivalScore, evadeScore, captureScore, itemScore, cheeseScore, oilScore, bonusScore, finalScore, compScore, penalty, victoryBonus,
        winnerRole, coef, shareScore, weight: shareScore,
        picks: picked.length, used: used.length, captures: p.captures || 0,
        escapes: p.escapes || 0, lifeSaves: p.lifeSaves || 0, huntCaptures: p.huntCaptures || 0,
        cheeseEaten: p.cheeseEaten || 0, cheeseLost: p.cheeseLost || 0, cloneHits: p.cloneHits || 0,
        oilStolen: p.oilStolen || 0,
        prize: Math.round((p.prize || 0) * 100) / 100,
        pct: room.prizePool ? Math.round(((p.prize || 0) / room.prizePool) * 1000) / 10 : null,
        survivedSec: Math.round(Math.max(0, ((p.spectator ? (p.outAt || end) : end) - start) / 1000)),
        status: p.role === 'cat' ? '猫' : (p.spectator ? '已出局' : '存活'), guest: !!p.guest,
        detail, winBonus: 0, outZero: false
      };
    });
  // 胜方领跑保障：胜方最强者至少领先败方最强者 3 分（不再受 110 分封顶限制）
  if (room.winner) {
    const winTop = list.filter((x) => x.role === room.winner).sort((a, b) => b.total - a.total)[0];
    const loseTop = list.filter((x) => x.role !== room.winner).sort((a, b) => b.total - a.total)[0];
    if (winTop && loseTop && winTop.total <= loseTop.total) {
      const delta = loseTop.total - winTop.total + 3;
      winTop.total += delta;
      winTop.winBonus = delta;
      winTop.detail += `；胜方领跑加成 +${delta} → 总分 ${winTop.total}（奖金按总分占比分配）`;
    }
  }
  list.forEach((s) => {
    const p = room.players.get(s.id);
    s.outZero = !!(p && outMouseZero(s, p));
    s.coef = p ? payoutCoef(p) : 0;
    s.shareScore = Math.max(0, Math.round(s.total));
    s.weight = s.outZero ? 0 : s.shareScore;
  });
  return list.sort((a, b) => b.total - a.total || b.captures - a.captures);
}

function doCapture(room, actor, target, dist) {
  if (!actor || !target || target.role !== 'mouse' || target.spectator) return false;
  markCatchCooldown(room, actor);
  markHuntCapture(room, actor);
  const amount = movePrizeToPot(room, target);
  target.spectator = true;
  target.outAt = now();
  target.outBy = actor.name;
  target.killedBy = actor.name;
  target.capturedAt = now();
  target.reviving = false;
  target.reviveStartedAt = 0;
  target.ghostUntil = 0;
  target.huntUntil = 0;
  target.lives = 0;
  target.oilAuto = false; target.oilHolding = false; target.oilHoldUntil = 0; target.oilPointId = null;
  target.inv = [];
  target.escapeUntil = 0; target.escapeNextAt = 0; target.escapeJumps = 0;
  target.deathLat = target.lat;
  target.deathLng = target.lng;
  target.deathByLat = actor.lat;
  target.deathByLng = actor.lng;
  target.deathDist = Math.round(dist * 10) / 10;
  actor.captures = (actor.captures || 0) + 1;
  if (!actor.caught) actor.caught = [];
  actor.caught.push({ n: target.name, t: now(), d: Math.round(dist * 10) / 10 });
  room.captures.push({
    n: target.name, by: actor.name, byId: actor.id, t: now(), d: Math.round(dist * 10) / 10,
    lat: target.lat, lng: target.lng, acc: target.acc == null ? null : Math.round(target.acc),
    catLat: actor.lat, catLng: actor.lng, catAcc: actor.acc == null ? null : Math.round(actor.acc),
    survivedSec: room.roundStartedAt ? Math.max(0, Math.round((now() - room.roundStartedAt) / 1000)) : null
  });
  if (room.captures.length > 80) room.captures.shift();
  if (room.testMode && room.testDual && target.id === room.testMouseId) switchTestMouseAfterCapture(room, target);
  if (roleCode(target) === 'king') {
    room.kingDead = 1;
    room.kingOilSlowUntil = now() + 5 * 60 * 1000;
    room.players.forEach((p) => { if (p.role === 'mouse') p.lives = Math.min(p.lives || 0, 1); });
    pushSystem(room, '👑 鼠王阵亡：其他鼠失去本局第二条命，地图不再刷新额外生命；鼠群士气崩溃，所有鼠偷油速度 -30%，持续 5 分钟；本局不会因此提前进入狂暴终局');
  }
  pushSystem(room, `⚡ ${actor.emoji} ${actor.name} 抓住了 ${target.emoji} ${target.name}（${dist.toFixed(1)}m）· ${target.name} 进入观战`);
  const miceLeft = activeMice(room);
  const kingSlowText = roleCode(target) === 'king' ? ' · 鼠王陨落：全鼠偷油 -30% / 5 分钟' : '';
  setBroadcast(room, {
    kind: 'capture', tone: 'danger', kicker: '抓捕战报', icon: '⚡',
    title: `${target.name} 已出局`,
    detail: `${actor.name} 在 ${dist.toFixed(1)} 米抓住 · ${miceLeft > 0 ? `场上还剩 ${miceLeft} 只鼠` : '鼠已全部出局'} · 被抓者进入观战${kingSlowText}`
  });
  room.chat.push({ id: 'evt', n: '战报', e: '⚡', t: now(), text: `${actor.name} → ${target.name}`, evt: true });
  if (room.chat.length > 80) room.chat.splice(0, room.chat.length - 80);
  if (amount > 0) pushSystem(room, `💰 ${target.name} 的 ¥${amount} 进入奖池，结算时统一分配`);
  if (activeMice(room) === 0 && (room.phase === 'run' || room.phase === 'hide')) {
    endGame(room, 'cat', 'all-caught');
  }
  broadcast(room);
  return true;
}
/* 总测试的测试鼠被抓后，自动把右摇杆交给下一只还活着的鼠；避免测试台只剩一只出局鼠不能继续测。 */
function switchTestMouseAfterCapture(room, oldMouse) {
  const next = [...room.players.values()].find((p) => p.role === 'mouse' && !p.spectator && p.testBot && p.id !== oldMouse.id);
  if (!next) {
    pushSystem(room, '🧪 测试鼠已出局，场上没有可接替的测试鼠了');
    return null;
  }
  oldMouse.testCtl = '';
  oldMouse.testBot = true;
  next.testCtl = 'mouse';
  next.testBot = false;
  room.testMouseId = next.id;
  room.dirty = true;
  pushSystem(room, `🧪 测试鼠出局，右摇杆已自动切换到 ${next.name}（${next.rc}）`);
  return next;
}
function countRole(room, role) {
  return activeRole(room, role);
}
function activeRole(room, role) {
  let n = 0;
  room.players.forEach((p) => { if (p.role === role && !p.spectator) n++; });
  return n;
}
function activeMice(room) { return activeRole(room, 'mouse'); }
function oilGoalDone(room) {
  const goal = Number(room.oilThreshold) || 0;
  return goal > 0 && (Number(room.oilBarrelsDone) || 0) >= goal;
}
function endWinnerFor(room) {
  if (activeMice(room) <= 0) return { winner: 'cat', reason: 'all-caught' };
  if (!oilGoalDone(room)) return { winner: 'cat', reason: 'oil-unmet' };
  return { winner: 'mouse', reason: 'final' };
}

function endGame(room, winner, reason) {
  if (room.phase === 'ended') return;
  room.phase = 'ended';
  room.endedAt = now();
  room.winner = winner;
  room.winReason = reason || (winner === 'cat' ? 'all-caught' : 'time');
  room.prizePool = Math.round(sumPrize(room));
  settleByScore(room);
  // 结束即视为关闭：不再接受加入，也不占账号；前端仍可看本局结算，不会被踢回首页。
  room.closedAt = room.closedAt || now();
  room.closedBy = room.closedBy || 'game-end';
  const reasonText = reason === 'all-caught'
    ? '鼠已全部出局'
    : reason === 'final'
      ? `偷满 ${room.oilThreshold} 块黄油，终场仍有鼠存活`
      : reason === 'oil-unmet'
        ? `终场油量未达标（${room.oilBarrelsDone || 0}/${room.oilThreshold || 0} 块）`
        : '时间到，仍有鼠存活';
  pushSystem(room, `🏁 ${reasonText}，${winner === 'cat' ? '猫队' : '鼠队'}胜利！奖金按评分和胜负权重分配`);
  setBroadcast(room, {
    kind: 'end', tone: winner === 'cat' ? 'danger' : 'gold', kicker: '对局结果', icon: '🏁',
    title: `${winner === 'cat' ? '猫队' : '鼠队'}胜利`,
    detail: `${reasonText} · 奖金按评分和胜负权重分配`
  });
  broadcast(room);
}

function allocatePool(pool, items) {
  const cents = Math.max(0, Math.round(pool * 100));
  const sum = items.reduce((n, x) => n + x.weight, 0);
  if (cents <= 0 || sum <= 0 || !items.length) return;
  let left = cents;
  items.forEach((x) => {
    x.cents = Math.floor(cents * x.weight / sum);
    left -= x.cents;
  });
  const sorted = items.slice().sort((a, b) => b.weight - a.weight);
  for (let i = 0; i < left; i++) sorted[i % sorted.length].cents += 1;
}
function addCents(items, cents) {
  if (!items.length || cents <= 0) return;
  const sum = items.reduce((n, x) => n + (x.weight || 1), 0) || items.length;
  let left = cents;
  items.forEach((x) => {
    const add = Math.floor(cents * ((x.weight || 1) / sum));
    x.cents = (x.cents || 0) + add;
    left -= add;
  });
  const sorted = items.slice().sort((a, b) => (b.weight || 1) - (a.weight || 1));
  for (let i = 0; i < left; i++) sorted[i % sorted.length].cents = (sorted[i % sorted.length].cents || 0) + 1;
}
function settleByScore(room) {
  const total = Math.max(0, sumPrize(room));
  const scores = scorePlayers(room);
  room.players.forEach((p) => { p.prize = 0; });
  if (total <= 0) { room.pot = 0; return; }

  // 按分数占比：全场参赛者（猫 + 鼠，嘉宾与观战不参与）直接按各自总分切整个奖池。
  // 不再有猫/鼠队池、活鼠/出局鼠分池，也不再乘角色系数 —— 分数高的人一定拿得多。
  const items = scores
    .filter((x) => !x.guest && (x.role === 'cat' || x.role === 'mouse'))
    .map((x) => ({ s: x, weight: Math.max(0, x.total), cents: 0 }));
  if (!items.length) { room.pot = 0; return; }
  if (items.every((x) => x.weight <= 0)) items.forEach((x) => { x.weight = 1; });
  // 先把奖池换成「分」，再按权重切；余下的 1 分硬币从分最高的人开始补，保证一分不差。
  const totalCents = Math.round(total * 100);
  const sumW = items.reduce((n, x) => n + x.weight, 0);
  let left = totalCents;
  items.forEach((x) => {
    x.cents = Math.floor(totalCents * (x.weight / sumW));
    left -= x.cents;
  });
  const sorted = items.slice().sort((a, b) => b.weight - a.weight);
  for (let i = 0; i < left; i++) sorted[i % sorted.length].cents += 1;
  items.forEach((x) => {
    const p = room.players.get(x.s.id);
    if (p) p.prize = x.cents / 100;
    x.s.prize = x.cents / 100;
    x.s.pct = total ? Math.round((x.s.prize / total) * 1000) / 10 : 0;
  });
  room.pot = 0;
  const board = sorted.map((x) => `${x.s.name} ¥${(x.cents / 100).toFixed(2)}（${x.s.total} 分 · ${x.s.pct}%）`).join('、');
  pushSystem(room, `💰 奖池 ¥${(total).toFixed(2)} 按分数占比分配：${board}；嘉宾与观战不参与分钱`);
}

function basePlayerRows(room, t) {
  const key = Math.floor(t / 500);
  if (room._rowCache && room._rowCache.key === key) return room._rowCache.rows;
  const rows = [];
  const kingP = [...room.players.values()].find((x) => !x.spectator && roleCode(x) === 'king' && x.lat != null);
  const kingR = tuneOf(room, 'king', 'shelterR');
  room.players.forEach((p) => {
    const ghosted = (p.ghostUntil || 0) > t;
    const reviving = !!p.reviving;
    const inKingShelter = !!(kingP && kingP !== p && p.role === 'mouse' && !p.spectator
      && roleCode(p) !== 'engineer' && roleCode(p) !== 'king' && p.lat != null
      && haversine(p.lat, p.lng, kingP.lat, kingP.lng) <= kingR);
    rows.push({
      p, lat: p.lat, lng: p.lng, spectator: !!p.spectator, ghosted, reviving,
      base: {
        id: p.id, n: p.name, e: (p.emoji || roleEmoji(p.role)), r: p.role,
        acc: p.acc == null ? null : Math.round(p.acc),
        ts: p.ts || 0, c: p.captures || 0,
        on: t - p.lastSeen < 45000, off: p.offline ? 1 : 0,
        oob: p.lat == null ? 0 : (p.oob ? 1 : 0),
        dz: p.lat == null ? 0 : (p.dz || 0),
        sp: p.speed == null ? null : Math.round(p.speed * 10) / 10,
        gh: Math.max(0, Math.round(((p.ghostUntil || 0) - t) / 1000)),
        hn: Math.max(0, Math.round(((p.huntUntil || 0) - t) / 1000)),
        lv: p.role === 'mouse' ? (p.lives || 0) : 0, rv: reviving ? 1 : 0,
        rvl: reviving ? Math.max(0, Math.round((20000 - (t - (p.reviveStartedAt || t))) / 1000)) : 0,
        pz: Math.round((p.prize || 0) * 100) / 100, bn: Math.round((p.bonus || 0) * 100) / 100,
        gst: p.guest ? 1 : 0, spect: p.spectator ? 1 : 0, oby: p.spectator ? (p.outBy || '') : '',
        rc: p.rc || '', av: p.avatar || p.rc || '',
        mk: Math.max(0, Math.round(((p.markedUntil || 0) - t) / 1000)),
        sh: Math.max(0, Math.round(((p.shieldUntil || 0) - t) / 1000)),
        dn: Math.max(0, Math.round(((p.denyUntil || 0) - t) / 1000)),
        lm: p.laserMarked ? 1 : 0,
        lc: p.laserHitCount || 0,
        cc: p.cloneCaughtCount || 0,
        sb: (inKingShelter && !p.shelterUsed) ? 1 : 0
      }
    });
  });
  room._rowCache = { key, rows };
  return rows;
}

function stateFor(room, viewerId, viewMode, viewPlayerId, opts) {
  const o = opts || {};
  const adminObserve = !!o.adminObserve;   // 管理员用只读方式看真实玩家视角
  const viewer = room.players.get(viewerId);
  const viewerRole = viewer ? viewer.role : 'mouse';
  const viewerIsHost = viewerId === room.hostId;
  // 测试房房主在视角条点“观战”不需要 adminToken；真实房间的观战视角仍必须带 adminToken。
  const spectatorView = !!o.spectator || (viewMode === 'spectator' && viewerIsHost && !!room.testMode);
  // 真实玩家视角必须严格沿用该玩家自己的可见性；只有房主/管理员观战才额外放开上帝信息。
  const viewerIsAdmin = viewerIsHost || spectatorView;
  const requestedViewer = viewPlayerId ? room.players.get(viewPlayerId) : null;
  const t = now();
  // 总测试房主是“观战控制台”，本人没有定位；梦魇/胆小鼠可见性必须锚定到当前选择的测试角色，
  // 否则会拿 null 坐标做距离判断，把圈内所有人（包括自己）全部过滤掉。
  const testCat = room.players.get(room.testCatId);
  const testMouse = room.players.get(room.testMouseId) || [...room.players.values()].find((p) => p.testMouse && p.role === 'mouse' && !p.spectator);
  let testViewer = null;
  if (spectatorView) testViewer = null; // 真实观战视角不锚定到某个测试角色
  else if (room.testMode && viewerIsHost && requestedViewer && !requestedViewer.spectator) testViewer = requestedViewer;
  else if (adminObserve && requestedViewer && !requestedViewer.spectator) testViewer = requestedViewer;
  else if (room.testMode && viewerIsHost && room.testDual) testViewer = (viewMode === 'mouse') ? testMouse : testCat;
  else if (room.testMode && viewerIsHost && viewer && viewer.spectator && (room.testCatId || room.testMouseId)) {
    testViewer = (viewMode === 'mouse') ? testMouse : testCat;
  }
  const visViewer = spectatorView ? null : (testViewer && testViewer.lat != null ? testViewer : viewer);
  const visRole = spectatorView ? 'spectator' : (visViewer ? visViewer.role : viewerRole);
  // 测试台切到梦魇视角时，视野圈也要按梦魇本人的 150 米算，而不是管理员/旁观者的 100 米。
  const visionSelf = !!(room.vision && (room.vision.ownerId === viewerId || (viewerIsHost && room.testMode && testViewer && testViewer.id === room.vision.ownerId)));
  const players = [];
  // 性能：玩家行按 500ms 缓存一份“与观察者无关”的基础行；
  // 每个 SSE 客户端只做一次浅拷贝 + 视野裁剪，避免 50 人 × N 客户端重复拼 20 多个字段。
  const rows = basePlayerRows(room, t);
  rows.forEach((item) => {
    const p = item.p;
    const isSelf = p.id === viewerId;
    const isAdmin = p.id === room.hostId;
    // 真实观战视角要能看到包括观战者在内的全场；真实玩家视角仍按该玩家自己的规则隐藏观战者。
    let hidden = (((item.ghosted || item.reviving || (item.spectator && !spectatorView)) && p.id !== viewerId)
      || (item.spectator && p.id === viewerId && !spectatorView));
    let maskedName = false;
    // 梦魇：除发动者与管理员外，只能看到半径内的人
    // 房主如果正在场上参战，也必须遵守梦魇视野；只有观战管理员能看全图
    if (!hidden && room.vision && room.vision.until > t && p.id !== viewerId && !(isAdmin && item.spectator)) {
      // 梦魇开技能后：梦魇本人 150 米，其它所有人（猫/鼠/观战）100 米。
      // 视野按每个客户端自己算，不共享；管理员观战仍可看全图。
      const visionR = visionSelf
        ? tuneOf(room, 'nightmare', 'radius')
        : tuneOf(room, 'nightmare', 'otherRadius');
      if (item.lat == null || visViewer?.lat == null || haversine(visViewer.lat, visViewer.lng, item.lat, item.lng) > visionR) hidden = true;
    }
    // 胆小鼠隐身圈：猫只有进入圈内才看得见；猫的视野不共享（按每个客户端单独算）
    // 测试房主没有定位时，用测试猫作为“猫视角”的锚点，保证测试台看到的就是猫能看到的。
    if (!hidden && visRole === 'cat' && roleCode(p) === 'shy' && p.role === 'mouse' && p.id !== viewerId) {
      const rr = stageOf(room) === 'late' ? tuneOf(room, 'shy', 'rLate') : tuneOf(room, 'shy', 'rEarly');
      if (visViewer?.lat == null || item.lat == null || haversine(visViewer.lat, visViewer.lng, item.lat, item.lng) > rr) {
        hidden = true; maskedName = true;
      }
    }
    const row = Object.assign({}, item.base);
    if (maskedName) row.n = '？';
    row.lat = hidden ? null : item.lat;
    row.lng = hidden ? null : item.lng;
    if (isSelf || isAdmin) row.wn = p.warnings || 0;
    if (isSelf || isAdmin) row.ch = p.cheese || 0;
    if (isSelf) {
      row.inv = (p.inv || []).map((x) => ({ id: x.id, t: x.t }));
      row.caught = (p.caught || []).slice(-30);
    }
    players.push(row);
  });
  const kingAlive = [...room.players.values()].find((p) => p.role === 'mouse' && roleCode(p) === 'king' && !p.spectator && !p.reviving && p.lat != null);
  if (kingAlive) {
    const shelterR = tuneOf(room, 'king', 'shelterR');
    players.forEach((row) => {
      const p = room.players.get(row.id);
      if (!p || p.role !== 'mouse' || roleCode(p) === 'engineer' || roleCode(p) === 'king' || p.spectator) return;
      // 人还在圈里且这次庇护没用过才亮庇护标；触发过一次后光环和“庇”标立即消失。
      if (!p.shelterUsed && p.lat != null && kingAlive.lat != null && haversine(kingAlive.lat, kingAlive.lng, p.lat, p.lng) <= shelterR) row.sb = 1;
    });
  }
  // 假分身伪装成和猫同名的第二个猫标记；不参与猫/鼠人数统计，但地图上可见
  if (room.phase === 'run') {
    (room.clones || []).filter((c) => c.until > t).forEach((c) => {
      players.push({
        id: c.id, n: c.name, e: c.emoji || '🐱', r: 'cat', lat: c.lat, lng: c.lng,
        acc: 5, ts: c.createdAt, c: 0, on: true, off: 0, oob: 0, dz: 0, sp: 0,
        gh: 0, hn: 0, lv: 0, rv: 0, rvl: 0, pz: 0, bn: 0, spect: 0, oby: '', clone: 1
      });
    });
  }
  // 假老鼠伪装成鼠：猫只看到“正常鼠”，只有鼠方能看到“假”字角标。
  if (room.phase === 'run' && room.decoys && room.decoys.length) {
    (room.decoys || []).filter((d) => d.until > t).forEach((d) => {
      const asFake = visRole === 'mouse';
      players.push({
        id: d.id, n: d.name, e: '🐭', r: 'mouse', lat: d.lat, lng: d.lng,
        acc: 5, ts: d.at, c: 0, on: true, off: 0, oob: 0, dz: 0, sp: 0,
        gh: 0, hn: 0, lv: 1, rv: 0, rvl: 0, pz: 0, bn: 0, spect: 0, oby: '', decoy: asFake ? 1 : 0,
        rc: asFake ? 'fake' : (d.ownerRc || 'toy'), av: d.ownerRc || 'toy', mk: 0, sh: 0, dn: 0, lm: 0
      });
    });
  }
  let remaining = 0;
  if (room.phase === 'hide') remaining = Math.max(0, room.hideEndsAt - now()) / 1000;
  else if (room.phase === 'run') remaining = Math.max(0, room.endAt - now()) / 1000;
  const viewerDeath = viewer && viewer.deathLat != null ? {
    lat: viewer.deathLat, lng: viewer.deathLng,
    by: viewer.deathBy, d: viewer.deathDist,
    catLat: viewer.deathByLat, catLng: viewer.deathByLng,
    t: viewer.capturedAt || 0, outBy: viewer.outBy || ''
  } : null;
  const itemTotal = (room.items || []).length;
  const itemUsed = (room.items || []).filter((i) => i.usedAt).length;
  let scoreList = [];
  if (room.phase === 'ended') {
    // 结算分数对同一局所有观众都一样，缓存一份，避免 27 个 SSE 客户端重复算几十次。
    if (!room._scoreCache || room._scoreCache.at !== room.endedAt) {
      room._scoreCache = { at: room.endedAt, list: scorePlayers(room) };
    }
    scoreList = room._scoreCache.list;
  }
  const stateAt = now();
  const oilHolders = {};
  const oilGroups = {};
  room.players.forEach((p) => {
    if (p.role === 'mouse' && !p.spectator && p.oilHolding && (p.oilHoldUntil || 0) > stateAt && p.oilPointId) {
      oilHolders[p.oilPointId] = (oilHolders[p.oilPointId] || 0) + 1;
      (oilGroups[p.oilPointId] = oilGroups[p.oilPointId] || []).push(p);
    }
  });
  return {
    type: 'state',
    now: now(),
    room: {
      code: room.code, phase: room.phase,
      roundStartedAt: room.roundStartedAt || 0,
      hideEndsAt: room.hideEndsAt || 0,
      startAt: room.startAt || room.startedAt || 0,
      endAt: room.endAt || 0,
      testMode: !!room.testMode, testRole: room.testRole || null,
      viewId: requestedViewer ? requestedViewer.id : '',
      hostRole: room.hostRole || 'pending',
      itemTotal, itemUsed, scores: scoreList,
      itemStage: room.itemStage || 'early',
      winReason: room.winReason || '',
      oilCountSetting: room.oilCountSetting || 0,
      oilSeconds: room.oilSeconds || 0,
      oilThresholdSetting: room.oilFinalThresholdSetting || 0,
      oilPositions: (viewerId === room.hostId || viewerIsAdmin) ? (room.oilPositions || []).slice(0, 24) : [],
      oil: {
        total: room.oilTotal || 0, stolen: Math.round((room.oilStolen || 0) * 10) / 10,
        remaining: Math.round(Math.max(0, (room.oilTotal || 0) - (room.oilStolen || 0)) * 10) / 10,
        barrelCount: room.oilBarrelCount || 0, barrelsDone: room.oilBarrelsDone || 0,
        threshold: room.oilThreshold || 0, open: !!room.finalPhase,
        canSteal: room.phase === 'run' && (room.oilStartedAt > 0),
        final: !!room.finalPhase, finalAt: room.finalAt || 0, finalEndsAt: room.endAt || 0, finalDuration: room.finalDurationMs || 0,
        rage: !!room.rage, rageCatchBonus: room.rageCatchBonus || OIL_RAGE_CATCH_BONUS,
        slowPct: oilKingSlowMul(room, t) < 1 ? 30 : 0,
        slowLeft: Math.max(0, Math.ceil((((room.kingOilSlowUntil || 0) - t) / 1000))),
        points: (room.oilPoints || []).map((p) => ({
          id: p.id, lat: p.lat, lng: p.lng, total: p.total,
          stolen: Math.round((p.stolen || 0) * 10) / 10,
          remaining: Math.round(Math.max(0, p.total - p.stolen) * 10) / 10,
          complete: !!p.complete, percent: Math.round(((p.stolen || 0) / p.total) * 100),
          broken: !!p.broken, repairing: !!p.repairAt, repairBy: p.repairBy || '',
          // 修油进度是累计保存的：即使人走开了，repairPct 仍然保留已修的百分比
          repairPct: p.broken ? Math.max(0, Math.min(100, Math.round(((p.repairMs || 0) / (tuneOf(room, 'mao', 'repairSec') * 1000)) * 100))) : 0,
          repairLeft: p.broken ? Math.max(0, Math.ceil(tuneOf(room, 'mao', 'repairSec') - (p.repairMs || 0) / 1000)) : 0,
          coop: oilHolders[p.id] || 0,
          coopSpeed: Math.round(oilGroupSpeed(room, p, oilGroups[p.id] || [], t) * 100) / 100
        }))
      },
      remaining: Math.round(remaining),
      hideLeft: room.phase === 'hide' ? Math.max(0, Math.round(((room.hideEndsAt || 0) - t) / 1000)) : 0,
      itemStage: itemStageFor(room, t),
      durationMin: room.durationMin, catsCount: room.catsCount,
      cats: activeRole(room, 'cat'), mice: activeMice(room),
      spectators: [...room.players.values()].filter((p) => p.spectator).length,
      pendingCount: activeRole(room, 'pending'),
      radius: room.radius, catchRadius: effectiveCatchRadius(room), baseCatchRadius: room.catchRadius || 20,
      rage: !!room.rage, rageCatchBonus: room.rageCatchBonus || OIL_RAGE_CATCH_BONUS, center: room.center, hostId: room.hostId,
      prize: room.prize, miceCount: room.miceCount, pot: Math.round(sumPrize(room)), prizePool: room.prizePool || 0,
      oilCountSetting: room.oilCountSetting || 0, oilSeconds: room.oilSeconds || 0,
      mouseCloakUses: mouseCloakMax(room), catCloakUses: catCloakMax(room), mouseCloakSeconds: room.mouseCloakSeconds || 0,
      catCloakSeconds: room.catCloakSeconds || 0, catHuntSeconds: room.catHuntSeconds || 0,
      itemIntervalSec: room.itemIntervalSec || 0, itemGapM: itemGapM(room),
      itemCloakM: itemSpawnDistance(room, 'cloak'), itemHuntM: itemSpawnDistance(room, 'hunt'), itemLifeM: itemSpawnDistance(room, 'life'),
      mouseEscapeJump: room.mouseEscapeJump || 120,
      uiOpacity: room.uiOpacity == null ? 0.5 : room.uiOpacity,
      broadcast: room.broadcast || null,
      hideSec: room.hideSec, winner: room.winner || null,
      hasPassword: !!room.password, password: viewerId === room.hostId ? (room.password || '') : undefined, closed: !!room.closedAt, closedAt: room.closedAt || 0, closedBy: room.closedBy || '',
      allowLateJoin: !!room.allowLateJoin, boundary: room.boundary || AREA.boundary, campus: AREA.name,
      openFaction: room.openFaction || 'both', testDual: !!room.testDual, trapMax: trapMaxFor(room),
      kingShelterR: Math.round(tuneOf(room, 'king', 'shelterR')),
      trapCatchR: Math.round(tuneOf(room, 'trap', 'catchR')),
    trapSeeR: Math.round(tuneOf(room, 'trap', 'seeR')),
      // 准备阶段猫的出发圈：前端据此画圈 + 遮住圈外视野。
      // left/at 是服务端算好的剩余秒数 + 服务器时间戳：手机与服务端时钟有偏差时，
      // 光用 endsAt - 本地时间会显示成 44s（本该 40s），前端以 left 为基准逐秒递减。
      hold: (room.phase === 'hide' && visViewer && visViewer.role === 'cat' && !visViewer.spectator && visViewer.holdLat != null)
        ? { lat: visViewer.holdLat, lng: visViewer.holdLng, r: CAT_HOLD_R, endsAt: room.hideEndsAt || 0, left: Math.max(0, Math.round(((room.hideEndsAt || 0) - now()) / 1000)), at: now() }
        : null,
      punchR: Math.round(tuneOf(room, 'southern', 'punchR')),
      rolesAssigned: !!room.rolesAssigned,
      viewZoom: tuneOf(room, 'map', 'zoom'),
      laserAimZoom: tuneOf(room, 'laser', 'aimZoom'),
      kingBondR: Math.round(tuneOf(room, 'king', 'bondR')),
      kingDead: !!(room.kingDead || room.finalPhase),
      vision: room.vision && room.vision.until > t ? {
        r: visionSelf
          ? tuneOf(room, 'nightmare', 'radius')
          : tuneOf(room, 'nightmare', 'otherRadius'),
        nightmareR: tuneOf(room, 'nightmare', 'radius'),
        otherR: tuneOf(room, 'nightmare', 'otherRadius'),
        catchBonus: tuneOf(room, 'nightmare', 'catchBonus'),
        duration: Math.round(tuneOf(room, 'nightmare', 'duration')),
        until: room.vision.until,
        mine: room.vision.ownerId === viewerId,
        by: room.players.get(room.vision.ownerId)?.name || ''
      } : null,
      tune: viewerId === room.hostId ? room.tune : undefined,
      tuneSpec: viewerId === room.hostId ? ROLES.TUNE_SPEC : undefined,
      online: [...room.players.values()].filter((p) => now() - p.lastSeen < 45000).length,
      total: room.players.size,
      bonus: room.hiddenBonus ? (viewerIsAdmin
        ? { lat: room.hiddenBonus.lat, lng: room.hiddenBonus.lng, amount: room.hiddenBonus.amount, count: room.hiddenBonus.count, remaining: room.hiddenBonus.remaining, claims: (room.hiddenBonus.claims || []).length }
        : { amount: room.hiddenBonus.amount, count: room.hiddenBonus.count, remaining: room.hiddenBonus.remaining }) : null
    },
    me: {
      id: viewerId, role: viewerRole,
      spectator: !!(viewer && viewer.spectator), guest: !!(viewer && viewer.guest), outBy: viewer ? (viewer.outBy || '') : '',
      warnings: viewer ? (viewer.warnings || 0) : 0,
      inv: viewer ? (viewer.inv || []).map((x) => ({ id: x.id, t: x.t, stage: x.stage || '' })) : [],
      caught: viewer ? (viewer.caught || []).slice(-30) : [],
      cheese: viewer ? (viewer.cheese || 0) : 0,
      cheeseNeed: cheeseNeedFor(room), cheeseCost: cheeseNeedFor(room),
      cheeseEaten: viewer ? (viewer.cheeseEaten || 0) : 0,
      cheeseLost: viewer ? (viewer.cheeseLost || 0) : 0,
      oilStolen: viewer ? (viewer.oilStolen || 0) : 0,
      cheeses: (visRole === 'mouse' && visViewer && roleCode(visViewer) === 'white') ? (visViewer.cheeses || []).filter((c) => !c.eaten).map((c) => ({ id: c.id, lat: c.lat, lng: c.lng })) : [],
      skillType: viewerRole === 'cat' ? 'clone' : 'escape',
      skillReadyIn: viewer && (viewerRole === 'cat' || viewerRole === 'mouse') ? Math.max(0, Math.ceil(((viewer.skillReadyAt || 0) - t) / 1000)) : 0,
      catchReadyIn: viewerRole === 'cat' && viewer ? catchReadyIn(viewer, t) : 0,
      catchReadyAt: viewer ? (viewer.catchReadyAt || 0) : 0,
      denyUntil: viewer ? (viewer.denyUntil || 0) : 0,
      catchCd: viewerRole === 'cat' ? Math.round(catchCooldownMs(room, viewer) / 1000) : 0,
      skillCd: Math.round((viewerRole === 'cat' ? cloneCooldown(room) : 0) / 1000),
      rc: viewer ? (viewer.rc || '') : '',
      stage: stageOf(room),
      catchR: viewerRole === 'cat' ? Math.round(catchRadiusForCat(room, viewer, t)) : 0,
      roleName: roleDef(viewer ? viewer.rc : '')?.name || '',
      laserM: viewer ? Math.round(viewer.laserM || 0) : 0,
      laserNeed: Math.round(tuneOf(room, 'laser', 'chargeM')),
      laserCharged: !!(viewer && (viewer.laserM || 0) >= tuneOf(room, 'laser', 'chargeM')),
      laserWidth: stageOf(room) === 'late' ? tuneOf(room, 'laser', 'widthLate') : tuneOf(room, 'laser', 'widthEarly'),
      laserLen: tuneOf(room, 'laser', 'len'),
      laserAiming: !!(viewer && viewer.laserAimUntil && viewer.laserAimUntil > t),
      laserAimLeft: viewer && viewer.laserAimUntil && viewer.laserAimUntil > t ? Math.max(0, Math.ceil((viewer.laserAimUntil - t) / 1000)) : 0,
      laserAimTotal: 30,
      laserAimZoom: tuneOf(room, 'laser', 'aimZoom'),
      laserWarnEarly: tuneOf(room, 'laser', 'warnEarly'),
      laserWarnLate: tuneOf(room, 'laser', 'warnLate'),
      punchM: viewer ? Math.round(viewer.punchM || 0) : 0,
      punchNeed: Math.round(tuneOf(room, 'southern', 'distM')),
      punchReady: !!(viewer && viewer.punchReady),
      shieldIn: viewer ? Math.max(0, Math.round(((viewer.shieldUntil || 0) - t) / 1000)) : 0,
      shieldCharge: !!(viewer && viewer.shieldCharge),
      denyIn: viewer ? Math.max(0, Math.round(((viewer.denyUntil || 0) - t) / 1000)) : 0,
      markedIn: viewer ? Math.max(0, Math.round(((viewer.markedUntil || 0) - t) / 1000)) : 0,
      huntIn: viewer ? Math.max(0, Math.round(((viewer.huntUntil || 0) - t) / 1000)) : 0,
      laserMarked: !!(viewer && viewer.laserMarked),
      laserHitCount: viewer ? (viewer.laserHitCount || 0) : 0,
      shelterReady: shelterReadyFor(room, viewer),
      trapMax: viewerRole === 'cat' && viewer && roleCode(viewer) === 'trap' ? trapMaxFor(room) : 0,
      trapLeft: viewerRole === 'cat' && viewer && roleCode(viewer) === 'trap' ? (room.traps || []).filter((x) => !x.used).length : 0,
      shyR: Math.round(stageOf(room) === 'late' ? tuneOf(room, 'shy', 'rLate') : tuneOf(room, 'shy', 'rEarly')),
      maoCasting: viewer && viewer.maoChannel ? Math.max(0, Math.round((viewer.maoChannel.endAt - t) / 1000)) : 0,
      maoUsed: !!(viewer && viewer.maoUsed),
      nightUsed: !!(viewer && (stageOf(room) === 'late' ? viewer.nightLateUsed : viewer.nightEarlyUsed)),
      nightEarlyUsed: !!(viewer && viewer.nightEarlyUsed),
      nightLateUsed: !!(viewer && viewer.nightLateUsed),
      brokenOil: viewer ? (room.oilPoints || []).filter((x) => x.broken).map((x) => x.id) : [],
      kingLives: viewer ? (viewer.lives || 0) : 0,
      nearest: viewerRole === 'cat' && viewer && viewer.lat != null
        ? nearestMouseInfo(room, viewer, t)
        : null,
      alert: dangerInfo(room, viewer, t),
      shyAlert: shyCatAlert(room, viewer, t),
      skillUses: viewer ? (viewer.skillUses || 0) : 0,
      oilHolding: !!(viewer && viewer.oilHolding && (viewer.oilHoldUntil || 0) > t),
      oilAuto: !!(viewer && viewer.oilAuto), oilAutoSince: viewer ? (viewer.oilAutoSince || 0) : 0, oilPointId: viewer ? (viewer.oilPointId || null) : null,
      oilBarrels: viewer ? (viewer.oilBarrels || 0) : 0,
      cloneHits: viewer ? (viewer.cloneHits || 0) : 0,
      cloneLastLost: viewer ? (viewer.cloneLastLost || 0) : 0,
      cloneLastBy: viewer ? (viewer.cloneLastBy || '') : 0,
      cloneLastEffect: viewer ? (viewer.cloneLastEffect || '') : '',
      cloneCaughtCount: viewer ? (viewer.cloneCaughtCount || 0) : 0,
      cloneActiveIn: room.clones ? Math.max(0, Math.max(0, ...room.clones.filter((c) => c.ownerId === viewerId).map((c) => Math.ceil((c.until - t) / 1000)))) : 0,
      cloneHitAt: viewer ? (viewer.cloneHitAt || 0) : 0,
      escapeIn: viewer ? Math.max(0, Math.ceil(((viewer.escapeUntil || 0) - t) / 1000)) : 0,
      escapeJumps: viewer ? (viewer.escapeJumps || 0) : 0,
      escapeHops: viewer ? (viewer.escapeHops || 0) : 0,
      death: viewerDeath,
      rv: viewer && viewer.reviving ? 1 : 0,
      rvl: viewer && viewer.reviving ? Math.max(0, Math.round((20000 - (now() - (viewer.reviveStartedAt || now()))) / 1000)) : 0
    },
    players,
    captures: (room.captures || []).slice(-30),
    items: room.items.filter((i) => i.active)
      .filter((i) => {
        // 测试房按当前被观察角色过滤；管理员不再“看到所有人的私有道具”，
        // 否则会出现地图上有爱心但本人走过去捡不到。
        const itemViewer = room.testMode ? (testViewer || viewer) : viewer;
        const itemViewerId = itemViewer ? itemViewer.id : viewerId;
        const itemViewerRole = itemViewer ? (itemViewer.role || 'mouse') : viewerRole;
        if (i.type === 'life') {
          if (room.lifeTaken) return false;
          if ((i.stage || 'early') !== itemStageFor(room, t)) return false;
          if (itemViewerRole !== 'mouse') return false;
          return roleCode(itemViewer) !== 'king' && roleCode(itemViewer) !== 'engineer';
        }
        // 个人专属道具：只下发给主人；普通玩家地图上不会看到别人的道具
        if (i.private || i.ownerId) return i.ownerId === itemViewerId;
        const def = ITEMS[i.type];
        if (itemViewerRole === 'cat' || itemViewerRole === 'mouse') return def.roles.includes(itemViewerRole);
        return true;
      })
      .map((i) => ({ id: i.id, t: i.type, lat: i.lat, lng: i.lng,
        mine: !!(i.ownerId && i.ownerId === (room.testMode ? (testViewer || viewer) : viewer).id) })),
    // 管理员测试局的敌对视角：包含双方道具与使用记录，普通玩家不下发
    allItems: viewerIsAdmin ? room.items.map((i) => ({
      id: i.id, t: i.type, lat: i.lat, lng: i.lng, active: !!i.active,
      ownerId: i.ownerId || '', ownerName: i.ownerName || '', ownerRole: i.ownerRole || '', stage: i.stage || '',
      testGrant: !!i.testGrant,
      pickedBy: i.pickedBy || '', pickedByName: i.pickedBy && room.players.get(i.pickedBy) ? room.players.get(i.pickedBy).name : '',
      pickedByRole: i.pickedBy && room.players.get(i.pickedBy) ? room.players.get(i.pickedBy).role : '',
      pickedAt: i.pickedAt || 0,
      usedBy: i.usedBy || '', usedByName: i.usedBy && room.players.get(i.usedBy) ? room.players.get(i.usedBy).name : '',
      usedByRole: i.usedBy && room.players.get(i.usedBy) ? room.players.get(i.usedBy).role : '',
      usedAt: i.usedAt || 0, useLat: i.useLat == null ? null : i.useLat, useLng: i.useLng == null ? null : i.useLng,
      useNearDist: i.useNearDist == null ? null : i.useNearDist, huntHit: !!i.huntHit, lifeSaved: !!i.lifeSaved
    })) : [],
    traps: visRole === 'cat'
      ? (room.traps || []).filter((x) => !x.used).map((x) => ({
        id: x.id, lat: x.lat, lng: x.lng, used: false,
        mine: x.ownerId === viewerId
          || !!(room.testMode && (testViewer || viewer) && x.ownerId === (testViewer || viewer).id)
          || !!(room.testMode && viewerId === room.hostId
            && (x.ownerId === room.testCatId || x.ownerId === room.testMouseId))
      }))
      : (room.traps || []).filter((x) => !x.used).filter((x) => visViewer && visViewer.lat != null && haversine(visViewer.lat, visViewer.lng, x.lat, x.lng) <= tuneOf(room, 'trap', 'seeR'))
        .map((x) => ({ id: x.id, lat: x.lat, lng: x.lng, mine: false, used: false })),
    lasers: (room.lasers || []).filter((l) => t < l.fireAt + 5000).map((l) => ({
      id: l.id, lat: l.lat, lng: l.lng, angle: l.angle, width: l.width,
      widthLate: l.widthLate || tuneOf(room, 'laser', 'widthLate'),
      len: l.len, killLen: l.killLen || Math.round((l.len || 1800) / 3),
      fireAt: l.fireAt, resolved: !!l.resolved, ownerId: l.ownerId || '', ownerName: l.ownerName
    })),
    test: (viewerId === room.hostId && room.testMode) ? (() => {
      const pickCat = requestedViewer && requestedViewer.role === 'cat' ? requestedViewer : room.players.get(room.testCatId);
      const pickMouse = requestedViewer && requestedViewer.role === 'mouse' ? requestedViewer : room.players.get(room.testMouseId);
      if (requestedViewer) return {
        cat: ctlInfo(pickCat, t, room),
        mouse: ctlInfo(pickMouse, t, room),
        view: ctlInfo(requestedViewer, t, room),
        viewId: requestedViewer.id,
        viewRole: requestedViewer.role
      };
      if (room.testDual) return {
        cat: ctlInfo(room.players.get(room.testCatId), t, room),
        mouse: ctlInfo(room.players.get(room.testMouseId), t, room)
      };
      const host = room.players.get(room.hostId);
      const cat = host && host.role === 'cat' ? host : [...room.players.values()].find((x) => x.role === 'cat' && !x.spectator);
      const mouse = host && host.role === 'mouse' ? host : [...room.players.values()].find((x) => x.role === 'mouse' && !x.spectator);
      return { cat: ctlInfo(cat, t, room), mouse: ctlInfo(mouse, t, room) };
    })() : null,
    persp: (viewerId === room.hostId && room.testMode) ? (() => {
      const all = [...room.players.values()].filter((p) => !p.spectator && p.lat != null && p.role);
      const pick = (role) => all.filter((p) => p.role === role).slice(0, 2)
        .map((p) => ({ id: p.id, n: p.name, r: p.role, rc: roleCode(p), lat: p.lat }));
      return [...pick('cat'), ...pick('mouse')];
    })() : null,
    notices: (viewerId === room.hostId) ? (room.notices || []).slice(-30) : [],
    lifeDisabled: lifeDisabled(room),
    chat: room.chat.slice(-25)
  };
}

/* 猫头像的箭头目标：指向“此刻能看见”的最近老鼠；只有隐身鼠在场时指向最近隐身鼠 */
function shelterReadyFor(room, p) {
  if (!p || p.role !== 'mouse' || roleCode(p) === 'engineer' || roleCode(p) === 'king' || p.spectator || p.shelterUsed) return false;
  const king = [...room.players.values()].find((x) => x.role === 'mouse' && roleCode(x) === 'king' && !x.spectator && x.lat != null);
  return !!(king && p.lat != null && haversine(king.lat, king.lng, p.lat, p.lng) <= tuneOf(room, 'king', 'shelterR'));
}
function ctlInfo(p, t, room) {
  if (!p) return null;
  return {
    id: p.id, n: p.name, rc: p.rc || '', role: p.role, lv: p.lives || 0,
    stage: stageOf(room),
    catchR: p.role === 'cat' ? Math.round(catchRadiusForCat(room, p, t)) : 0,
    lat: p.lat, lng: p.lng,
    inv: (p.inv || []).map((x) => ({ id: x.id, t: x.t, stage: x.stage || '' })),
    catchReadyIn: p.role === 'cat' ? catchReadyIn(p, t) : 0,
    skillReadyIn: Math.max(0, Math.ceil(((p.skillReadyAt || 0) - t) / 1000)),
    trapMax: p.role === 'cat' && roleCode(p) === 'trap' ? trapMaxFor(room) : 0,
    trapLeft: p.role === 'cat' && roleCode(p) === 'trap' ? (room.traps || []).filter((x) => !x.used).length : 0,
    cheeses: p.role === 'mouse' && roleCode(p) === 'white' ? (p.cheeses || []).filter((c) => !c.eaten).map((c) => ({ id: c.id, lat: c.lat, lng: c.lng })) : [],
    cd: Math.max(0, Math.ceil(((p.skillReadyAt || 0) - t) / 1000)),
    laserM: Math.round(p.laserM || 0), laserNeed: Math.round(tuneOf(room, 'laser', 'chargeM')),
    laserWidth: Math.round(tuneOf(room, 'laser', stageOf(room) === 'late' ? 'widthLate' : 'widthEarly')),
    laserWidthLate: Math.round(tuneOf(room, 'laser', 'widthLate')),
    laserLen: Math.round(tuneOf(room, 'laser', 'len')),
    laserKill: Math.round(tuneOf(room, 'laser', 'len') / 3),
    laserAimZoom: Number(tuneOf(room, 'laser', 'aimZoom')) || 16,
    laserWarnEarly: Number(tuneOf(room, 'laser', 'warnEarly')) || 6,
    laserWarnLate: Number(tuneOf(room, 'laser', 'warnLate')) || 5,
    laserAiming: !!(p.laserAimUntil && p.laserAimUntil > t),
    laserAimLeft: p.laserAimUntil && p.laserAimUntil > t ? Math.max(0, Math.ceil((p.laserAimUntil - t) / 1000)) : 0,
    punchM: Math.round(p.punchM || 0), punchNeed: Math.round(tuneOf(room, 'southern', 'distM')), punchReady: !!p.punchReady,
    cheese: p.cheese || 0, cheeseNeed: cheeseNeedFor(room), escapeIn: Math.max(0, Math.round(((p.escapeUntil || 0) - t) / 1000)),
    cloneActiveIn: (room.clones || []).filter((c) => c.ownerId === p.id).reduce((m, c) => Math.max(m, Math.round((c.until - t) / 1000)), 0),
    shyR: Math.round(tuneOf(room, 'shy', stageOf(room) === 'late' ? 'rLate' : 'rEarly')),
    shield: Math.max(0, Math.round(((p.shieldUntil || 0) - t) / 1000)), shieldCharge: !!p.shieldCharge,
    deny: Math.max(0, Math.round(((p.denyUntil || 0) - t) / 1000)),
    marked: Math.max(0, Math.round(((p.markedUntil || 0) - t) / 1000)),
    mao: p.maoChannel ? Math.max(0, Math.round((p.maoChannel.endAt - t) / 1000)) : 0,
    maoNear: p.role === 'cat' && roleCode(p) === 'mao' && p.lat != null
      ? (room.oilPoints || []).some((pt) => !pt.complete && !pt.broken && haversine(p.lat, p.lng, pt.lat, pt.lng) <= tuneOf(room, 'mao', 'range'))
      : false,
    maoUsed: !!p.maoUsed,
    nightUsed: !!(stageOf(room) === 'late' ? p.nightLateUsed : p.nightEarlyUsed),
    nightEarlyUsed: !!p.nightEarlyUsed, nightLateUsed: !!p.nightLateUsed,
    laserMarked: !!p.laserMarked,
    laserHitCount: p.laserHitCount || 0,
    cloneCaughtCount: p.cloneCaughtCount || 0,
    cloneLastEffect: p.cloneLastEffect || '',
    cloneHitAt: p.cloneHitAt || 0,
    cloneLastBy: p.cloneLastBy || '',
    cloneLastLost: p.cloneLastLost || 0,
    shelterReady: shelterReadyFor(room, p),
    shyAlert: shyCatAlert(room, p, t),
    alert: dangerInfo(room, p, t),
    nearest: p.role === 'cat' && p.lat != null ? nearestMouseInfo(room, p, t) : null,
    huntIn: Math.max(0, Math.round(((p.huntUntil || 0) - t) / 1000)),
    oilAuto: !!p.oilAuto, oilHolding: !!(p.oilHolding && (p.oilHoldUntil || 0) > t),
    oilPointId: p.oilPointId || null
  };
}

function nearestMouseInfo(room, viewer, t) {
  let best = null, bd = Infinity;
  const stageLate = stageOf(room) === 'late';
  const shyR = stageLate ? tuneOf(room, 'shy', 'rLate') : tuneOf(room, 'shy', 'rEarly');
  room.players.forEach((m) => {
    if (m.role !== 'mouse' || m.spectator || m.lat == null) return;
    if ((m.ghostUntil || 0) > t || m.reviving) return;
    const d = haversine(viewer.lat, viewer.lng, m.lat, m.lng);
    // 胆小鼠即使还在隐身圈外，也要作为“最近目标”参与箭头瞄准；否则猫会被空气墙骗走方向。
    if (d < bd) { bd = d; best = { id: m.id, n: m.name, d: Math.round(d), rc: m.rc || '', hiddenShy: roleCode(m) === 'shy' && d > shyR ? 1 : 0, ang: Math.round(Math.atan2(m.lat - viewer.lat, (m.lng - viewer.lng) * Math.cos(viewer.lat * Math.PI / 180)) * 180 / Math.PI) }; }
  });
  if (!best && room.decoys) {
    room.decoys.filter((x) => x.until > t).forEach((x) => {
      const d = haversine(viewer.lat, viewer.lng, x.lat, x.lng);
      if (d < bd) { bd = d; best = { id: x.id, n: x.name, d: Math.round(d), rc: 'toy', decoy: 1, ang: Math.round(Math.atan2(x.lat - viewer.lat, (x.lng - viewer.lng) * Math.cos(viewer.lat * Math.PI / 180)) * 180 / Math.PI) }; }
    });
  }
  return best;
}

function laserBeamHit(lz, lat, lng, t) {
  if (!lz || lz.lat == null || lz.lng == null) return false;
  if (t > (lz.fireAt || 0) + 5000) return false;
  const cos = Math.cos(lat * Math.PI / 180);
  const dx = (lng - lz.lng) * cos * 111320;
  const dy = (lat - lz.lat) * 110540;
  const rad = (Number(lz.angle) || 0) * Math.PI / 180;
  const ux = Math.sin(rad), uy = Math.cos(rad);
  const along = dx * ux + dy * uy;
  const perp = Math.abs(-dx * uy + dy * ux);
  const len = Number(lz.len) || 600;
  if (along < 0 || along > len) return false;
  const killLen = Number(lz.killLen) || len / 3;
  const width = along <= killLen ? (Number(lz.width) || 20) : (Number(lz.widthLate) || Number(lz.width) || 40);
  return perp <= width / 2;
}
function dangerInfo(room, p, t) {
  if (!p || p.role !== 'mouse' || p.lat == null || p.spectator) return null;
  let catDist = null;
  room.players.forEach((c) => {
    if (c.role !== 'cat' || c.spectator || c.lat == null) return;
    const d = haversine(p.lat, p.lng, c.lat, c.lng);
    if (catDist == null || d < catDist) catDist = d;
  });
  const laser = (room.lasers || []).some((lz) => laserBeamHit(lz, p.lat, p.lng, t));
  const trap = (p.markedUntil || 0) > t;
  const cat = catDist != null && catDist <= 60;
  return { red: laser || trap || cat, laser: laser ? 1 : 0, trap: trap ? 1 : 0, cat: cat ? 1 : 0, dist: catDist == null ? null : Math.round(catDist) };
}
function shyCatAlert(room, p, t) {
  if (!p || roleCode(p) !== 'shy' || p.lat == null) return null;
  const rr = stageOf(room) === 'late' ? tuneOf(room, 'shy', 'rLate') : tuneOf(room, 'shy', 'rEarly');
  let n = 0, best = null, bd = Infinity;
  room.players.forEach((c) => {
    if (c.role !== 'cat' || c.spectator || c.lat == null) return;
    const d = haversine(p.lat, p.lng, c.lat, c.lng);
    if (d > rr) return;
    n++;
    if (d < bd) {
      bd = d;
      best = Math.round(Math.atan2(c.lat - p.lat, (c.lng - p.lng) * Math.cos(p.lat * Math.PI / 180)) * 180 / Math.PI);
    }
  });
  return n ? { n, ang: best, d: Math.round(bd), r: Math.round(rr) } : null;
}

const SSE_MAX_BUFFER = 256 * 1024;
function pushStateToClient(room, client, t, force) {
  if (!room.clients.has(client) || client.closed) return;
  // 慢客户端不能无限堆状态：队列超过 256KB 直接断开；未 drain 时本轮先跳过，下一轮再追。
  const buffered = (client.res && client.res.writableLength) || 0;
  if (!force && (client.needDrain || buffered > SSE_MAX_BUFFER)) {
    if (buffered > SSE_MAX_BUFFER) {
      client.closed = true;
      try { client.end(); } catch (e) {}
      room.clients.delete(client);
    }
    return;
  }
  try {
    const ok = client.write(`data: ${JSON.stringify(stateFor(room, client.id, client.view, client.viewId, { adminObserve: client.adminObserve, spectator: client.spectator }))}\n\n`);
    if (ok === false) client.needDrain = true;
  } catch (e) { /* ignore */ }
}
function endRoomClients(room) {
  (room.clients || new Set()).forEach((client) => {
    client.closed = true;
    try { client.end(); } catch (e) {}
  });
  room.clients.clear();
}
function broadcast(room, opts) {
  opts = opts || {};
  if (!room.clients.size) { room._rowCache = null; room.lastPush = now(); room.dirty = false; return; }
  // 每次广播都重算一遍成员基础行：本次广播内多个客户端仍共享同一份（stateFor 里再用缓存），
  // 但绝不能把上一次广播前算好的行发给客户端 —— 否则刚掉命/刚改名/刚切角色会显示旧值最多半秒。
  room._rowCache = null;
  const stamp = now();
  room.clients.forEach((client) => pushStateToClient(room, client, stamp, !!opts.force));
  room.lastPush = stamp;
  room.dirty = false;
}

/* ---------------- 循环 ---------------- */
setInterval(() => {
  const t = now();
  rooms.forEach((room, code) => {
    if (t - room.createdAt > ROOM_TTL) {
      archiveRoom(room);
      endRoomClients(room);
      rooms.delete(code);
      return;
    }
    // 结束后不再进入主循环广播/刷新：结算页靠最后一条 end 状态和 /api/state，
    // 否则 ended 房会每 4 秒继续序列化全场，形成“幽灵房间”CPU 占用。
    if (room.phase === 'ended') return;
    if (room.phase === 'hide' && t >= room.hideEndsAt) {
      beginRunPhase(room, t);
      broadcast(room);
      return;
    }
    // 点击开始/停止偷黄油和动态奶酪都在主循环推进，客户端负责开始/停止心跳
    if (room.phase === 'run') {
      tickOil(room, t);
      refreshAllCheese(room, t);
      // 没有偷黄油达标也会在自然剩余 5 分钟时进入终局狂暴（不延长结束时间）
      if (!room.finalPhase && room.endAt - t <= OIL_FINAL_MS) startFinalPhase(room, t, false);
    }
    if (room.phase === 'run' && t >= room.endAt) {
      // 终场同时检查：①偷满指定油量 ②至少 1 只鼠存活。
      // 任一条件不满足，猫队获胜；鼠队不能只靠“躲到最后”取胜。
      const result = endWinnerFor(room);
      endGame(room, result.winner, result.reason);
      return;
    }
    // 复活超时自动落地（20 秒），避免玩家忘了点按钮卡住
    room.players.forEach((p) => {
      if (p.reviving && t - p.reviveStartedAt > 20000) revivePlayer(room, p, null, null);
      // 逃生本能：前期 6 秒 5 跳；中后期 9 秒 6 跳。真实位置跳，抓捕也按新位置算
      if (p.escapeUntil > t) {
        if (t >= (p.escapeNextAt || 0) && (p.escapeJumps || 0) < (p.escapeHops || MOUSE_SKILL_EARLY.hops)) {
          if (escapeHop(room, p)) {
            p.escapeJumps = (p.escapeJumps || 0) + 1;
            p.escapeNextAt = t + 1200;
          }
        }
      } else if (p.escapeUntil) {
        p.escapeUntil = 0; p.escapeJumps = 0; p.escapeHops = 0;
      }
    });
    cloneTick(room, t);
    AB.roleTick(room, t);
    // 人机保活：普通房也能加人机，人机不会发心跳，不保活就会在 90 秒后集体“掉线”，
    // 表现为 HUD 在线人数掉到 1/3、播报刷「xx 掉线了」，还会影响存活/在线判定。
    room.players.forEach((p) => { if (p.testBot) { p.lastSeen = t; p.offline = false; } });
    // 掉线保护：90 秒没心跳只标记离线，绝不自动把鼠变成猫；重进仍是原角色
    if (room.phase === 'hide' || room.phase === 'run') {
      room.players.forEach((p) => {
        if (p.testBot) return;   // 人机由服务器托管，永远算在线
        const idle = t - (p.lastSeen || 0);
        if (idle > 90000 && !p.offline) {
          p.offline = true;
          pushSystem(room, `📴 ${p.name} 掉线了（角色保留，回来还能继续）`);
        }
      });
    }
    // 个人道具：前期全员隐身，正式阶段剩余60%时切中后期，猫狩猎/鼠生命
    if (room.phase === 'hide' || room.phase === 'run') {
      updateItemStage(room, t);
      if (t - (room.lastStageItemAt || 0) > ITEM_MAINTAIN_MS) {
        room.lastStageItemAt = t;
        ensureStageItems(room, room.itemStage || 'early', t);
        relocateStalePrivateItems(room, t);
      }
    }
    // 技能/鼠夹/黄油引导都有秒级倒计时：正在对局时至少每秒推一次，避免 4 秒跳一次
    if (room.phase === 'run' && t - (room.lastTimerPush || 0) >= 1000) {
      room.lastTimerPush = t;
      room.dirty = true;
    }
    // 人多时自动降频：>30 个客户端改为 2 秒一推，优先保证移动端流畅
    const pushGap = room.clients.size > 30 ? 2000 : 1000;
    if ((room.dirty && t - (room.lastPush || 0) >= pushGap) || t - room.lastPush > 4000) broadcast(room);
  });
}, 500);

/* ---------------- HTTP ---------------- */
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
  '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8'
};

function serveStatic(req, res) {
  let p = decodeURIComponent((req.url || '/').split('?')[0]);
  if (p === '/' || p === '') p = '/index.html';
  const file = path.normalize(path.join(PUBLIC_DIR, p));
  if (!file.startsWith(PUBLIC_DIR)) { res.writeHead(403); res.end('403'); return; }
  const isAsset = file.startsWith(path.join(PUBLIC_DIR, 'assets'));
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('404 页面不存在'); return; }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
      // 修复包上线后客户端可能还抓着旧 app.js/app.css 一小时，导致“代码已经改了但页面没变”。
      // 静态资源改为每次回源校验（304 仍然复用），保证部署后下一次刷新就生效。
      'Cache-Control': isAsset ? 'no-cache, max-age=0, must-revalidate' : 'no-cache'
    });
    res.end(data);
  });
}

function exportTime(t) {
  if (!t) return '';
  try {
    return new Date(t).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false });
  } catch (e) { return new Date(t).toISOString(); }
}
function exportCell(v) { return v == null || v === '' ? '' : v; }

function exportRoomXlsx(req, res, url) {
  const token = url.searchParams.get('adminToken') || '';
  if (!adminTokenValid(token)) return json(res, 403, { ok: false, err: '只有管理员可以导出战绩' });
  const code = url.searchParams.get('code') || '';
  const room = getRoom(code);
  if (!room) {
    const snap = roomArchive.find((x) => x.summary && x.summary.code === code);
    if (!snap) return json(res, 404, { ok: false, err: '房间不存在或历史快照已清理' });
    const sm = snap.summary || {};
    const scoreRows = [['昵称', '角色', '评分', '权重', '奖金（元）', '嘉宾', '出局0元']];
    (snap.scores || []).forEach((x) => scoreRows.push([
      x.name, x.role === 'cat' ? '猫' : x.role === 'mouse' ? '鼠' : '待分配',
      x.total, x.weight, x.prize == null ? 0 : x.prize, x.guest ? '是' : '否', x.outZero ? '是' : '否'
    ]));
    const playerRows = [['昵称', '角色', '观战', '嘉宾', '抓捕', '偷油', '吃奶酪', '奖金（元）', '隐藏奖金（元）', '状态', '出局时间']];
    (snap.players || []).forEach((x) => playerRows.push([
      x.name, x.role === 'cat' ? '猫' : x.role === 'mouse' ? '鼠' : '待分配',
      x.spectator ? '是' : '否', x.guest ? '是' : '否', x.captures || 0, x.oilStolen || 0,
      x.cheeseEaten || 0, x.prize || 0, x.bonus || 0, x.outAt ? '已出局' : '在场', x.outAt ? adminExportTime(x.outAt) : ''
    ]));
    const sumRows = [
      ['项目', '内容'], ['房间号', code], ['房主', sm.hostName || ''],
      ['阶段', sm.phase === 'ended' ? '已结束' : sm.phase || ''], ['开房时间', adminExportTime(sm.createdAt)],
      ['结束时间', adminExportTime(sm.endedAt)], ['关闭时间', adminExportTime(sm.closedAt)],
      ['关闭来源', sm.closedBy === 'game-end' ? '正常结束' : sm.closedBy || ''],
      ['总人数', sm.players || 0], ['猫', sm.cats || 0], ['鼠', sm.mice || 0],
      ['胜负', sm.winner === 'cat' ? '猫队胜利' : sm.winner === 'mouse' ? '鼠队胜利' : '未结束'],
      ['奖池（元）', sm.prize || 0], ['抓捕次数', sm.captures || 0],
      ['黄油', `${(sm.oil && sm.oil.barrelsDone) || 0}/${(sm.oil && sm.oil.barrelCount) || 0}`]
    ];
    const buf = buildXlsx([
      { name: '房间汇总', widths: [18, 44], rows: sumRows },
      { name: '玩家明细', widths: [16, 10, 8, 8, 8, 10, 10, 12, 14, 10, 20], rows: playerRows },
      { name: '评分与奖金', widths: [16, 8, 8, 8, 12, 8, 10], rows: scoreRows }
    ]);
    const fname = `猫鼠游戏-${code}-历史.xlsx`;
    res.writeHead(200, {
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename="catmouse-${code}.xlsx"; filename*=UTF-8''${encodeURIComponent(fname)}`,
      'Content-Length': buf.length, 'Cache-Control': 'no-store'
    });
    return res.end(buf);
  }
  const day = new Date().toLocaleDateString('zh-CN', { timeZone: 'Asia/Shanghai' }).replace(/\//g, '-');
  const defaultName = `猫鼠游戏-${code}-${day}`;
  const rawName = String(url.searchParams.get('name') || '').trim();
  const reportName = (rawName || defaultName).replace(/\.xlsx$/i, '').replace(/[\\/:*?"<>|\r\n]/g, '_').slice(0, 60) || defaultName;
  const players = [...room.players.values()];
  const cats = players.filter((p) => p.role === 'cat');
  const mice = players.filter((p) => p.role === 'mouse');
  const roleText = (r) => (r === 'cat' ? '猫' : r === 'mouse' ? '鼠' : '待分配');
  const winnerText = room.winner === 'cat' ? '猫队胜利' : room.winner === 'mouse' ? '鼠队胜利' : '未结束';
  const startAt = room.roundStartedAt || room.createdAt || room.players.get(room.hostId)?.joinedAt;
  const endAt = room.endedAt || now();
  const scores = scorePlayers(room);
  const scoreMap = new Map(scores.map((s) => [s.id, s]));
  const playerById = new Map(players.map((p) => [p.id, p]));
  const itemName = (type) => (ITEMS[type] ? ITEMS[type].label : String(type));
  const itemStatus = (it) => it.usedAt ? '已使用' : (it.pickedBy ? (it.testGrant ? '测试发放' : '已拾取未使用') : '未拾取');
  const itemRows = [['序号', '道具ID', '道具', '作用', '刷新/发放时间', '状态', '纬度', '经度', '高德地图链接', '拾取人', '拾取时间', '使用人', '使用时间', '使用地点纬度', '使用地点经度', '使用地点链接', '测试发放']];
  (room.items || []).forEach((it, i) => {
    const spawnMap = it.lat != null && it.lng != null
      ? `https://uri.amap.com/marker?position=${Number(it.lng).toFixed(6)},${Number(it.lat).toFixed(6)}&name=${encodeURIComponent('道具位置')}`
      : '';
    const useMap = it.useLat != null && it.useLng != null
      ? `https://uri.amap.com/marker?position=${Number(it.useLng).toFixed(6)},${Number(it.useLat).toFixed(6)}&name=${encodeURIComponent('道具使用位置')}`
      : '';
    const picker = it.pickedBy && playerById.get(it.pickedBy) ? playerById.get(it.pickedBy).name : '';
    const user = it.usedBy && playerById.get(it.usedBy) ? playerById.get(it.usedBy).name : '';
    itemRows.push([
      i + 1, it.id, itemName(it.type), ITEMS[it.type] ? ITEMS[it.type].desc : '',
      exportTime(it.spawnedAt || it.pickedAt), itemStatus(it),
      it.lat == null ? '' : Number(it.lat).toFixed(6), it.lng == null ? '' : Number(it.lng).toFixed(6), spawnMap,
      picker, exportTime(it.pickedAt), user, exportTime(it.usedAt),
      it.useLat == null ? '' : Number(it.useLat).toFixed(6), it.useLng == null ? '' : Number(it.useLng).toFixed(6), useMap,
      it.testGrant ? '是' : ''
    ]);
  });
  const useRows = [['序号', '玩家', '角色', '道具', '使用时间', '使用纬度', '使用经度', '高德地图链接', '使用时就近敌人距离（米）', '是否命中/生效', '备注']];
  (room.items || []).filter((it) => it.usedAt).forEach((it, i) => {
    const user = it.usedBy && playerById.get(it.usedBy) ? playerById.get(it.usedBy) : null;
    const mapUrl = it.useLat != null && it.useLng != null
      ? `https://uri.amap.com/marker?position=${Number(it.useLng).toFixed(6)},${Number(it.useLat).toFixed(6)}&name=${encodeURIComponent('道具使用位置')}`
      : '';
    useRows.push([
      i + 1, user ? user.name : (it.usedBy || ''), roleText(user ? user.role : ''),
      itemName(it.type), exportTime(it.usedAt),
      it.useLat == null ? '' : Number(it.useLat).toFixed(6), it.useLng == null ? '' : Number(it.useLng).toFixed(6), mapUrl,
      it.useNearDist == null ? '' : it.useNearDist,
      it.huntHit || it.lifeSaved ? '是' : '', it.huntHit ? `命中抓捕：${it.huntHitAt ? exportTime(it.huntHitAt) : ''}` : (it.lifeSaved ? '额外生命生效' : (it.type === 'cloak' ? '隐身已触发' : '已使用'))
    ]);
  });
  const scoreRows = [['排名', '昵称', '角色', '总分', '角色评分权重', '角色权重加成', '生存/参与', '躲避', '抓捕', '道具', '奶酪', '偷黄油/守油', '终局生存', '奖励', '胜方加成', '警告扣分', '分成权重分', '奖金占比%', '实际奖金（元）', '道具拾取', '道具使用', '抓捕数', '躲避次数', '奶酪吃掉', '奶酪被抢', '分身命中', '偷黄油数量', '存活时间（秒）', '状态', '评分明细']];
  scores.forEach((s, i) => {
    const p = room.players.get(s.id);
    scoreRows.push([
      i + 1, s.name, roleText(s.role), s.total, s.roleWeight, s.roleBonus, s.survivalScore, s.evadeScore, s.captureScore,
      s.itemScore, s.cheeseScore, s.oilScore, s.finalScore || 0, s.bonusScore, s.victoryBonus || 0, s.penalty, s.shareScore, s.pct == null ? '' : s.pct, p ? Math.round((p.prize || 0) * 100) / 100 : 0,
      s.picks, s.used, s.captures, s.escapes, s.cheeseEaten, s.cheeseLost, s.cloneHits, s.oilStolen,
      s.survivedSec, (s.status || '') + (s.guest ? ' · 嘉宾' : ''), s.detail
    ]);
  });
  const captureRows = [['序号', '抓捕时间', '猫（抓捕者）', '鼠（被抓者）', '距离（米）', '被抓地点纬度', '被抓地点经度', '高德地图链接', '被抓者定位精度（米）', '猫当时纬度', '猫当时经度', '猫定位精度（米）', '存活时间（秒）', '房间号']];
  (room.captures || []).forEach((c, i) => {
    const lat = c.lat == null ? '' : Number(c.lat).toFixed(6);
    const lng = c.lng == null ? '' : Number(c.lng).toFixed(6);
    const mapUrl = c.lat != null && c.lng != null
      ? `https://uri.amap.com/marker?position=${Number(c.lng).toFixed(6)},${Number(c.lat).toFixed(6)}&name=${encodeURIComponent('抓鼠地点')}`
      : '';
    captureRows.push([
      i + 1, exportTime(c.t), c.by || '', c.n || '', c.d == null ? '' : Number(c.d),
      c.lat == null ? '' : Number(c.lat), c.lng == null ? '' : Number(c.lng), mapUrl,
      c.acc == null ? '' : Number(c.acc), c.catLat == null ? '' : Number(c.catLat), c.catLng == null ? '' : Number(c.catLng),
      c.catAcc == null ? '' : Number(c.catAcc), c.survivedSec == null ? '' : Number(c.survivedSec), room.code
    ]);
  });
  const escapeRows = [['序号', '时间', '鼠（躲避者）', '猫（追击者）', '最近距离（米）', '鼠纬度', '鼠经度', '高德地图链接']];
  (room.escapes || []).forEach((e, i) => {
    const mapUrl = e.lat != null && e.lng != null
      ? `https://uri.amap.com/marker?position=${Number(e.lng).toFixed(6)},${Number(e.lat).toFixed(6)}&name=${encodeURIComponent('躲避位置')}`
      : '';
    escapeRows.push([i + 1, exportTime(e.t), e.mouse || '', e.cat || '', e.d == null ? '' : e.d,
      e.lat == null ? '' : Number(e.lat).toFixed(6), e.lng == null ? '' : Number(e.lng).toFixed(6), mapUrl]);
  });
  const summaryRows = [
    ['项目', '内容'],
    ['战绩名称', reportName],
    ['房间号', room.code],
    ['导出时间', exportTime(now())],
    ['开始时间', exportTime(startAt)],
    ['结束时间', exportTime(room.endedAt)],
    ['胜负', winnerText],
    ['胜利方式', room.winReason === 'final' ? '偷满油量且终场有鼠存活' : room.winReason === 'oil-unmet' ? '终场油量未达标' : room.winReason === 'all-caught' ? '鼠全部被抓' : '时间到（仍有鼠存活）'],
    ['黄油总油量', room.oilTotal || 0],
    ['已偷黄油量', Math.round((room.oilStolen || 0) * 10) / 10],
    ['剩余油量', Math.round(Math.max(0, (room.oilTotal || 0) - (room.oilStolen || 0)) * 10) / 10],
    ['黄油总数', room.oilBarrelCount || 0],
    ['已搬空黄油', room.oilBarrelsDone || 0],
    ['触发终局所需块数', room.oilThreshold || 0],
    ['是否进入狂暴终局', room.finalPhase ? '是' : '否'],
    ['终局开始时间', room.finalAt ? exportTime(room.finalAt) : ''],
    ['终局剩余时间（秒）', room.finalPhase ? Math.max(0, Math.round((room.endAt - (room.endedAt || now())) / 1000)) : 0],
    ['猫队人数', cats.length],
    ['鼠队人数', mice.length],
    ['总人数', players.length],
    ['奖池（元）', Math.round(sumPrize(room))],
    ['抓捕总次数', (room.captures || []).length],
    ['近距离躲避次数', (room.escapes || []).length],
    ['奶酪被吃掉', players.filter((p) => p.role === 'mouse').reduce((n, p) => n + (p.cheeseEaten || 0), 0)],
    ['奶酪被分身抢走', players.reduce((n, p) => n + (p.cheeseLost || 0), 0)],
    ['假分身命中', (room.cloneCaptures || []).length],
    ['本局道具总数', (room.items || []).length],
    ['已拾取道具数', (room.items || []).filter((i) => i.pickedBy).length],
    ['已使用道具数', (room.items || []).filter((i) => i.usedAt).length],
    ['道具使用率', (room.items || []).length ? `${Math.round(((room.items || []).filter((i) => i.usedAt).length / room.items.length) * 100)}%` : '0%'],
    ['平均评分', scores.length ? Math.round(scores.reduce((n, s) => n + s.total, 0) / scores.length) : 0],
    ['最高评分', scores.length ? scores[0].total : 0],
    ['测试局', room.testMode ? `是（管理员当${room.testRole === 'cat' ? '猫' : '鼠'}）` : '否'],
    ['隐藏奖金份数', room.hiddenBonus ? room.hiddenBonus.count : 0],
    ['隐藏奖金已领', room.hiddenBonus ? (room.hiddenBonus.claims || []).length : 0],
    ['活动范围', room.boundary && room.boundary.length ? AREA.name : '未设置'],
    ['说明', '本表由管理员导出；抓捕时间与坐标均来自抓捕发生时的服务器记录。']
  ];
  const playerRows = [['昵称', '角色', '评分', '偷黄油数量', '分成权重分', '奶酪', '奶酪被抢', '分身命中', '抓捕数', '道具拾取', '道具使用', '公共奖金（元）', '隐藏奖金（元）', '合计（元）', '状态', '定位警告次数', '最近定位精度（米）', '是否存活']];
  players.slice().sort((a, b) => {
    const sa = scoreMap.get(a.id), sb = scoreMap.get(b.id);
    return (sb ? sb.total : -1) - (sa ? sa.total : -1) || (b.prize || 0) + (b.bonus || 0) - ((a.prize || 0) + (a.bonus || 0));
  }).forEach((p) => {
    const sc = scoreMap.get(p.id);
    playerRows.push([
      p.name, roleText(p.role), sc ? sc.total : '', sc ? sc.oilStolen : (p.oilStolen || 0),
      sc ? sc.shareScore : '', sc ? sc.cheeseEaten : (p.cheeseEaten || 0),
      sc ? sc.cheeseLost : (p.cheeseLost || 0), sc ? sc.cloneHits : (p.cloneHits || 0), p.captures || 0,
      sc ? sc.picks : (p.itemsPicked || 0), sc ? sc.used : (p.itemsUsed || 0),
      Math.round((p.prize || 0) * 100) / 100, Math.round((p.bonus || 0) * 100) / 100,
      Math.round(((p.prize || 0) + (p.bonus || 0)) * 100) / 100, p.spectator ? '已出局' : '在场',
      p.warnings || 0, p.acc == null ? '' : Math.round(p.acc), p.spectator ? '否' : '是'
    ]);
  });
  const oilRows = [['序号', '黄油ID', '纬度', '经度', '高德地图链接', '总油量', '已偷', '剩余', '是否搬空', '贡献者（鼠:油量）', '完成人', '完成时间']];
  (room.oilPoints || []).forEach((p, i) => {
    const mapUrl = `https://uri.amap.com/marker?position=${Number(p.lng).toFixed(6)},${Number(p.lat).toFixed(6)}&name=${encodeURIComponent('偷黄油点')}`;
    const contributors = Object.entries(p.contributors || {}).map(([id, v]) => {
      const who = room.players.get(id);
      return `${who ? who.name : id}:${v}`;
    }).join('、');
    const completer = p.completedBy && room.players.get(p.completedBy) ? room.players.get(p.completedBy).name : '';
    oilRows.push([i + 1, p.id, Number(p.lat).toFixed(6), Number(p.lng).toFixed(6), mapUrl, p.total, p.stolen,
      Math.max(0, p.total - p.stolen), p.complete ? '是' : '否', contributors, completer, exportTime(p.completedAt)]);
  });
  const oilPlayerRows = [['序号', '鼠玩家', '黄油序号', '黄油ID', '黄油纬度', '黄油经度', '高德地图链接', '本鼠偷油量', '占该块比例（%）', '是否完成人', '完成时间']];
  let oilPlayerNo = 0;
  (room.oilPoints || []).forEach((p, oilIndex) => {
    const mapUrl = `https://uri.amap.com/marker?position=${Number(p.lng).toFixed(6)},${Number(p.lat).toFixed(6)}&name=${encodeURIComponent('偷黄油点')}`;
    Object.entries(p.contributors || {}).forEach(([id, amount]) => {
      const who = room.players.get(id);
      if (!who) return;
      oilPlayerRows.push([
        ++oilPlayerNo, who.name, oilIndex + 1, p.id, Number(p.lat).toFixed(6), Number(p.lng).toFixed(6), mapUrl,
        Math.round((Number(amount) || 0) * 10) / 10,
        p.total ? Math.round(((Number(amount) || 0) / p.total) * 1000) / 10 : 0,
        p.completedBy === id ? '是' : '', exportTime(p.completedAt)
      ]);
    });
  });
  const cheeseRows = [['序号', '鼠玩家', '奶酪ID', '纬度', '经度', '高德地图链接', '状态', '吃掉时间', '测试发放']];
  let cheeseNo = 0;
  players.filter((p) => p.role === 'mouse').forEach((p) => {
    (p.cheeses || []).forEach((c) => {
      const mapUrl = c.lat != null && c.lng != null
        ? `https://uri.amap.com/marker?position=${Number(c.lng).toFixed(6)},${Number(c.lat).toFixed(6)}&name=${encodeURIComponent('奶酪位置')}`
        : '';
      cheeseRows.push([++cheeseNo, p.name, c.id, c.lat == null ? '' : Number(c.lat).toFixed(6),
        c.lng == null ? '' : Number(c.lng).toFixed(6), mapUrl,
        c.eaten ? (c.testGrant ? '测试发放' : '已吃掉') : '未吃掉', exportTime(c.eatenAt), c.testGrant ? '是' : '']);
    });
  });
  const cloneRows = [['序号', '时间', '猫（分身主人）', '鼠（被抢者）', '抢走奶酪', '最近距离（米）', '是否消耗生命', '剩余生命', '鼠纬度', '鼠经度', '高德地图链接']];
  (room.cloneCaptures || []).forEach((c, i) => {
    const mapUrl = c.lat != null && c.lng != null
      ? `https://uri.amap.com/marker?position=${Number(c.lng).toFixed(6)},${Number(c.lat).toFixed(6)}&name=${encodeURIComponent('分身抓鼠位置')}`
      : '';
    cloneRows.push([i + 1, exportTime(c.t), c.owner || '', c.mouse || '', c.cheeseLost || 0,
      c.dist == null ? '' : c.dist, c.lifeConsumed ? '是' : '否', c.livesLeft == null ? '' : c.livesLeft,
      c.lat == null ? '' : Number(c.lat).toFixed(6),
      c.lng == null ? '' : Number(c.lng).toFixed(6), mapUrl]);
  });
  const sheets = [
    { name: '汇总', widths: [22, 52], rows: summaryRows },
    { name: '玩家战绩', widths: [16, 10, 8, 10, 10, 8, 10, 8, 10, 10, 10, 14, 14, 12, 10, 14, 16, 10], rows: playerRows },
    { name: '评分', widths: [6, 16, 8, 8, 9, 9, 12, 8, 8, 8, 8, 8, 8, 10, 10, 14, 10, 10, 8, 8, 10, 10, 8, 10, 12, 10, 10, 10, 8, 64], rows: scoreRows },
    { name: '本局道具', widths: [6, 12, 14, 30, 22, 14, 12, 12, 58, 14, 22, 14, 22, 14, 14, 58, 10], rows: itemRows },
    { name: '道具使用', widths: [6, 16, 8, 14, 22, 12, 12, 58, 18, 12, 36], rows: useRows },
    { name: '偷黄油点', widths: [6, 12, 14, 14, 58, 10, 10, 10, 10, 30, 14, 22], rows: oilRows },
    { name: '偷油明细', widths: [6, 16, 10, 12, 14, 14, 58, 12, 16, 12, 22], rows: oilPlayerRows },
    { name: '奶酪明细', widths: [6, 16, 12, 14, 14, 58, 12, 22, 10], rows: cheeseRows },
    { name: '分身抢奶酪', widths: [6, 22, 16, 16, 12, 14, 14, 12, 14, 14, 58], rows: cloneRows },
    { name: '抓捕明细', widths: [6, 22, 16, 16, 10, 16, 16, 58, 18, 16, 16, 18, 14, 12], rows: captureRows },
    { name: '躲避记录', widths: [6, 22, 16, 16, 14, 14, 14, 58], rows: escapeRows }
  ];
  const hb = room.hiddenBonus;
  const bonusRows = [['项目', '内容']];
  if (hb) {
    bonusRows.push(['设置位置纬度', Number(hb.lat).toFixed(6)], ['设置位置经度', Number(hb.lng).toFixed(6)],
      ['地图链接', `https://uri.amap.com/marker?position=${Number(hb.lng).toFixed(6)},${Number(hb.lat).toFixed(6)}&name=${encodeURIComponent('隐藏奖金')}`],
      ['每份金额（元）', hb.amount], ['总份数', hb.count], ['剩余份数', hb.remaining], ['设置时间', exportTime(hb.setAt)]);
    bonusRows.push([]);
    bonusRows.push(['领取人', '领取时间', '金额（元）', '领取纬度', '领取经度', '定位精度（米）', '祝福语']);
    (hb.claims || []).forEach((c) => bonusRows.push([
      c.name, exportTime(c.t), hb.amount, c.lat == null ? '' : Number(c.lat), c.lng == null ? '' : Number(c.lng),
      c.acc == null ? '' : Number(c.acc), c.blessing || ''
    ]));
  } else {
    bonusRows.push(['状态', '本局没有设置隐藏奖金']);
  }
  sheets.push({ name: '隐藏奖金', widths: [16, 22, 10, 14, 14, 18, 52], rows: bonusRows });
  const buf = buildXlsx(sheets);
  const fname = `${reportName}.xlsx`;
  res.writeHead(200, {
    'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'Content-Disposition': `attachment; filename="catmouse-${room.code}.xlsx"; filename*=UTF-8''${encodeURIComponent(fname)}`,
    'Content-Length': buf.length,
    'Cache-Control': 'no-store'
  });
  res.end(buf);
}

function adminExportTime(t) {
  if (!t) return '';
  try {
    const d = new Date(t);
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  } catch (e) { return ''; }
}
function exportAdminRoomsXlsx(req, res, url) {
  if (!adminTokenValid(url.searchParams.get('adminToken') || '')) {
    return json(res, 403, { ok: false, err: '管理员登录已过期' });
  }
  const active = [...rooms.values()];
  const activeCodes = new Set(active.map((r) => r.code));
  const snaps = active.map((r) => roomData(r)).concat(roomArchive.filter((x) => !activeCodes.has(x.summary.code)));
  const summaryRows = [['房间号', '房主', '阶段', '是否关闭', '开房时间', '开始时间', '结束时间', '人数', '猫', '鼠', '奖池（元）', '胜方', '抓捕数', '黄油完成/总数', '关闭时间']];
  const playerRows = [['房间号', '房主', '昵称', '角色', '嘉宾', '在线', '入场/分成奖金（元）', '隐藏奖金（元）', '抓捕数', '偷油量', '是否出局']];
  const scoreRows = [['房间号', '昵称', '角色', '嘉宾', '总分', '角色评分权重', '角色权重加成', '分成权重分', '分成系数', '实际奖金（元）', '评分明细']];
  snaps.forEach((snap) => {
    const sm = snap.summary || {};
    summaryRows.push([
      sm.code || '', sm.hostName || '', ({ lobby: '等待中', hide: '躲藏期', run: '游戏中', ended: '已结束' })[sm.phase] || sm.phase || '',
      sm.closed ? '是' : '否', adminExportTime(sm.createdAt), adminExportTime(sm.startedAt), adminExportTime(sm.endedAt),
      sm.players || 0, sm.cats || 0, sm.mice || 0, sm.prize == null ? 0 : sm.prize,
      sm.winner === 'cat' ? '猫胜' : (sm.winner === 'mouse' ? '鼠胜' : ''), sm.captures || 0,
      `${(sm.oil && sm.oil.barrelsDone) || 0}/${(sm.oil && sm.oil.barrelCount) || 0}`, adminExportTime(sm.closedAt)
    ]);
    (snap.players || []).forEach((p) => playerRows.push([
      sm.code || '', sm.hostName || '', p.name || '', p.role === 'cat' ? '猫' : (p.role === 'mouse' ? '鼠' : '待分配'),
      p.guest ? '是' : '否', p.online ? '在线' : '离线', p.prize == null ? 0 : p.prize, p.bonus == null ? 0 : p.bonus,
      p.captures || 0, p.oilStolen || 0, p.spectator ? '是' : '否'
    ]));
    (snap.scores || []).forEach((x) => scoreRows.push([
      sm.code || '', x.name || '', x.role === 'cat' ? '猫' : (x.role === 'mouse' ? '鼠' : '待分配'),
      x.guest ? '是' : '否', x.total == null ? 0 : x.total, x.roleWeight == null ? 1 : x.roleWeight, x.roleBonus == null ? 0 : x.roleBonus,
      x.weight == null ? 0 : x.weight, x.coef == null ? '' : x.coef,
      x.prize == null ? 0 : x.prize, x.detail || ''
    ]));
  });
  const sheet = [
    { name: '房间汇总', widths: [12, 16, 10, 10, 20, 20, 20, 8, 8, 8, 12, 10, 10, 16, 20], rows: summaryRows },
    { name: '玩家明细', widths: [12, 16, 16, 8, 8, 8, 18, 14, 10, 12, 10], rows: playerRows },
    { name: '评分与奖金', widths: [12, 16, 8, 8, 10, 10, 10, 12, 10, 16, 64], rows: scoreRows }
  ];
  const buf = buildXlsx(sheet);
  const n = new Date();
  const stamp = `${n.getFullYear()}${String(n.getMonth() + 1).padStart(2, '0')}${String(n.getDate()).padStart(2, '0')}-${String(n.getHours()).padStart(2, '0')}${String(n.getMinutes()).padStart(2, '0')}`;
  res.writeHead(200, {
    'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'Content-Disposition': `attachment; filename="catmouse-rooms-${stamp}.xlsx"; filename*=UTF-8''${encodeURIComponent('猫鼠游戏-房间数据-' + stamp + '.xlsx')}`,
    'Content-Length': buf.length, 'Cache-Control': 'no-store'
  });
  res.end(buf);
}

async function api(req, res, pathname) {
  const url = new URL(req.url, 'http://localhost');
  if (pathname === '/api/export/xlsx') {
    return exportRoomXlsx(req, res, url);
  }
  if (pathname === '/api/admin/export-all') {
    return exportAdminRoomsXlsx(req, res, url);
  }
  const b = req.method === 'POST' ? await readBody(req) : {};
  const room = getRoom(b.code || b.room);
  const needRoom = () => { if (!room) { json(res, 404, { ok: false, err: '房间号不存在' }); return false; } return true; };

  switch (pathname) {
    case '/api/register': {
      const r = registerAccount(b.token, b.emoji);
      return json(res, 200, { ok: true, token: r.token, account: r.account });
    }
    case '/api/admin/login': {
      const ip = clientIp(req);
      const f = loginFails.get(ip);
      if (f && f.n >= 6 && Date.now() < f.until) {
        return json(res, 429, { ok: false, err: `尝试次数过多，请 ${Math.ceil((f.until - Date.now()) / 60000)} 分钟后再试` });
      }
      const user = String(b.user || '').trim();
      const pass = String(b.pass || '');
      if (user !== ADMIN_USER || pass !== ADMIN_PASS) {
        const cur = { n: (f && Date.now() >= f.until ? 0 : (f ? f.n : 0)) + 1, until: Date.now() + 10 * 60000 };
        loginFails.set(ip, cur);
        return json(res, 401, { ok: false, err: '管理员账号或密码不对' });
      }
      loginFails.delete(ip);
      return json(res, 200, { ok: true, token: issueAdminToken(ip), user: ADMIN_USER });
    }
    case '/api/admin/check': {
      // 兼容两种传参：老客户端传 token，新客户端和其他管理接口一样传 adminToken
      return json(res, 200, { ok: adminTokenValid(b.token || b.adminToken) });
    }
    case '/api/admin/messages': {
      if (!adminTokenValid(b.adminToken)) return json(res, 403, { ok: false, err: '管理员登录已过期' });
      return json(res, 200, { ok: true, messages: adminMessages });
    }
    case '/api/admin/messages/clear': {
      if (!adminTokenValid(b.adminToken)) return json(res, 403, { ok: false, err: '管理员登录已过期' });
      adminMessages.length = 0;
      return json(res, 200, { ok: true });
    }
    case '/api/admin/gamecfg': {
      if (!adminTokenValid(b.adminToken)) return json(res, 403, { ok: false, err: '管理员登录已过期' });
      if (!needRoom()) return;
      if (room.phase === 'ended') return json(res, 400, { ok: false, err: '本局已结束，不能局中调参；请先重开' });
      const result = applyAdminGameConfig(room, b);
      if (result && result.ok === false) return json(res, 400, result);
      broadcast(room);
      return json(res, 200, { ok: true, room: room.code, phase: room.phase, ...result });
    }
    case '/api/admin/rooms': {
      if (!adminTokenValid(b.adminToken)) return json(res, 403, { ok: false, err: '管理员登录已过期' });
      const active = [...rooms.values()].map(roomSummary);
      const archived = roomArchive.map((x) => x.summary).filter((x) => !active.some((a) => a.code === x.code));
      const list = [...active, ...archived].sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
      return json(res, 200, { ok: true, rooms: list, archiveCount: roomArchive.length });
    }
    case '/api/admin/activation/list': {
      if (!adminTokenValid(b.adminToken)) return json(res, 403, { ok: false, err: '管理员登录已过期' });
      const list = [...activationCodes.values()]
        .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
        .slice(0, 80)
        .map((x) => ({ code: x.code, createdAt: x.createdAt || 0, usedAt: x.usedAt || 0, room: x.room || '', used: !!x.usedAt }));
      return json(res, 200, { ok: true, codes: list, unused: list.filter((x) => !x.used).length });
    }
    case '/api/admin/activation/generate': {
      if (!adminTokenValid(b.adminToken)) return json(res, 403, { ok: false, err: '管理员登录已过期' });
      const codes = issueActivationCodes(b.count);
      return json(res, 200, { ok: true, codes });
    }
    case '/api/admin/rooms-clear': {
      if (!adminTokenValid(b.adminToken)) return json(res, 403, { ok: false, err: '管理员登录已过期' });
      const archiveRemoved = roomArchive.length;
      roomArchive.length = 0;
      let roomsRemoved = 0;
      rooms.forEach((room, code) => { if (room.closedAt) { rooms.delete(code); roomsRemoved++; } });
      return json(res, 200, { ok: true, removedRooms: roomsRemoved, archiveRemoved });
    }
    case '/api/admin/room-data': {
      if (!adminTokenValid(b.adminToken)) return json(res, 403, { ok: false, err: '管理员登录已过期' });
      const code = cleanRoom(b.code || b.room);
      const live = rooms.get(code);
      if (live) return json(res, 200, { ok: true, ...roomData(live), archived: false });
      const snap = roomArchive.find((x) => x.summary.code === code);
      if (snap) return json(res, 200, { ok: true, ...snap, archived: true });
      return json(res, 404, { ok: false, err: '没有找到这个房间的数据' });
    }
    case '/api/admin/room-close': {
      if (!adminTokenValid(b.adminToken)) return json(res, 403, { ok: false, err: '管理员登录已过期' });
      const code = cleanRoom(b.code || b.room);
      const target = rooms.get(code);
      if (!target) return json(res, 404, { ok: false, err: '房间不存在或已经过期' });
      const summary = closeRoom(target, 'admin');
      return json(res, 200, { ok: true, room: summary });
    }
    case '/api/myroom': {
      const uid = String(b.uid || '').trim();
      const hit = activeRoomForUid(uid);
      if (!hit) return json(res, 200, { ok: true, room: null });
      const room = hit.room;
      const me = [...room.players.values()].find((p) => p.uid === uid);
      const host = room.players.get(room.hostId);
      const activePlayers = [...room.players.values()].filter((p) => !p.spectator).length;
      return json(res, 200, {
        ok: true,
        room: {
          code: room.code,
          phase: hit.phase,
          phaseText: hit.phaseText,
          hostName: (host && host.name) || '房主',
          isHost: !!(me && me.id === room.hostId),
          canDissolve: !!(me && me.id === room.hostId) || adminTokenValid(b.adminToken),
          players: activePlayers,
          total: room.players.size,
          role: me ? me.role : '',
          spectator: me ? !!me.spectator : false
        }
      });
    }
    case '/api/myroom/dissolve': {
      const code = cleanRoom(b.code);
      const target = rooms.get(code);
      if (!target) return json(res, 404, { ok: false, err: '房间不存在或已经结束' });
      const uid = String(b.uid || '').trim();
      const host = target.players.get(target.hostId);
      const byHost = !!(uid && host && host.uid === uid);
      const byAdmin = adminTokenValid(b.adminToken);
      if (!byHost && !byAdmin) return json(res, 403, { ok: false, err: '只有房主或管理员能解散这个房间' });
      const note = byHost ? '🧹 房主从首页解散了房间' : '🧹 管理员从首页解散了房间';
      const summary = closeRoom(target, byHost ? 'host' : 'admin', note);
      return json(res, 200, { ok: true, code, closedBy: byHost ? 'host' : 'admin', room: summary });
    }
    case '/api/testroom': {
      if (!adminTokenValid(b.adminToken)) {
        return json(res, 403, { ok: false, err: '只有管理员才能开测试局，请先用管理员账号登录' });
      }
      if (!b.name || !b.uid) return json(res, 400, { ok: false, err: '缺少账号信息' });
      if (isPlaceholderName(b.name)) return json(res, 400, { ok: false, err: '请先在首页改成真实姓名，再开测试局' });
      const busy = activeRoomForUid(b.uid);
      if (busy) return json(res, 409, { ok: false, err: `这个账号已在房间 ${busy.code}（${busy.phaseText}），同一账号只能进入一个房间。请先退出原房间。` });
      if (b.mode === 'dual') {
        const d = createDualTestRoom(b.name, b.emoji, b.uid, num(b.lat, -90, 90), num(b.lng, -180, 180), b.acc, b.catRc, b.mouseRc, b.cats, b.mice, b.catRcs, b.mouseRcs, b.hideSec);
        return json(res, 200, { ok: true, code: d.room.code, id: d.id, host: true, dual: true, catId: d.catId, mouseId: d.mouseId, hideSec: d.room.hideSec });
      }
      const r = createTestRoom(
        b.name, b.emoji, b.uid, b.role, num(b.lat, -90, 90), num(b.lng, -180, 180), b.acc,
        b.cats, b.mice, b.catRcs, b.mouseRcs, b.adminRc, b.hideSec
      );
      return json(res, 200, {
        ok: true, code: r.room.code, id: r.id, host: true,
        role: r.role, cats: r.cats, mice: r.mice, fallback: r.fallback, hideSec: r.room.hideSec
      });
    }
    case '/api/testbot': {
      if (!needRoom()) return;
      const p = room.players.get(b.id);
      const adminOk = adminTokenValid(b.adminToken);
      if (!p) return json(res, 404, { ok: false, err: '你不在这个房间，不能添加测试人机' });
      if (!adminOk && b.id !== room.hostId) return json(res, 403, { ok: false, err: '只有房主或管理员能加测试人机' });
      if (!room.testMode && !adminOk) return json(res, 400, { ok: false, err: '普通房间加人机需要管理员登录' });
      if (room.testMode && room.phase !== 'run' && room.phase !== 'hide') return json(res, 400, { ok: false, err: '只在测试局里可以加机器人' });
      if (!room.testMode && room.phase !== 'run' && room.phase !== 'lobby') return json(res, 400, { ok: false, err: '当前阶段不能加人机' });
      if (!room.testMode && room.phase === 'lobby' && !room.rolesAssigned) {
        return json(res, 400, { ok: false, err: '请先让房主分配猫队/鼠队，再添加测试人机' });
      }
      const role = b.role === 'cat' ? 'cat' : 'mouse';
      const roleList = role === 'cat' ? ROLES.CAT_ROLES : ROLES.MOUSE_ROLES;
      let rc = String(b.rc || '');
      if (rc && !roleList.some((x) => x.code === rc)) {
        return json(res, 400, { ok: false, err: `${role === 'cat' ? '猫' : '鼠'}阵营没有这个角色` });
      }
      // 人机必须像真人一样占角色位：普通局与测试局都校验，避免“真人已选某角色，加人机后
      // 出现两个一模一样的角色”。猫数量 > 5 时按规则允许同种猫重复。
      const dupCats = role === 'cat' && catsAllowDup(room);
      const holderOf = (code) => {
        let who = '';
        room.players.forEach((x) => {
          if (x.spectator || x.role !== role) return;
          if (!x.rc || x.rc === 'random') return;
          if (!who && roleCode(x) === code) who = x.name || '其他玩家';
        });
        return who;
      };
      if (!rc) {
        const openList = roleList.filter((x) => dupCats || !holderOf(x.code));
        if (!openList.length) return json(res, 400, { ok: false, err: `${role === 'cat' ? '猫' : '鼠'}的角色名额已全部占满` });
        const botN = [...room.players.values()].filter((x) => x.testBot && x.role === role).length;
        rc = openList[botN % openList.length].code;
      } else {
        const holder = holderOf(rc);
        const def = roleDef(rc);
        if (holder && !dupCats) {
          return json(res, 400, { ok: false, err: `${def ? def.name : rc} 已经被「${holder}」选走，人机不能再选同一个${role === 'cat' ? '猫' : '鼠'}角色` });
        }
        if (!dupCats && def && def.quota > 0 && roleCount(room, rc) >= def.quota && !holder) {
          return json(res, 400, { ok: false, err: `${def.name} 的名额已满，不能再加人机` });
        }
      }
      if (!room.testMode && room.phase === 'lobby') {
        const cap = role === 'cat'
          ? (dupCats ? catSeatCap(room) : Math.min(5, Math.max(1, Math.round(Number(room.catsCount) || 1))))
          : Math.max(1, Math.round(Number(room.miceCount) || 30));
        if (activeRole(room, role) >= cap) {
          return json(res, 400, { ok: false, err: `${role === 'cat' ? '猫' : '鼠'}队已满（${cap} 只），不能再加人机` });
        }
      }
      const bots = [...room.players.values()].filter((x) => x.testBot && x.role === role);
      const catBotCap = dupCats ? Math.max(5, catSeatCap(room)) : 5;
      if (role === 'cat' && bots.length >= catBotCap) return json(res, 400, { ok: false, err: `测试猫已到 ${catBotCap} 只上限` });
      if (role === 'mouse' && bots.length >= 40) return json(res, 400, { ok: false, err: '测试鼠已到 40 只上限' });
      if (typeof room.addTestBot === 'function') room.addTestBot(role, bots.length + 1, rc);
      else addAdminTestBot(room, role, rc);
      ensureStageItems(room, room.itemStage || 'early', now());
      seedTestItems(room);
      const nm = roleDef(rc) ? roleDef(rc).name : rc;
      pushSystem(room, `🤖 ${adminOk ? '管理员' : '房主'}加入测试${role === 'cat' ? '猫' : '鼠'}机器人「${nm}」`);
      broadcast(room);
      return json(res, 200, { ok: true, role, rc });
    }
    case '/api/roles': {
      if (!needRoom()) return;
      const p = room.players.get(b.id);
      if (!p) return json(res, 404, { ok: false, err: '你不在这个房间' });
      return json(res, 200, { ok: true, ...roleCatalog(room), me: { id: p.id, role: p.role, rc: p.rc || '', avatar: p.avatar || '' } });
    }
    case '/api/choose': {
      if (!needRoom()) return;
      const p = room.players.get(b.id);
      if (!p) return json(res, 404, { ok: false, err: '你不在这个房间' });
      // 房主没有分配猫/鼠之前，任何人不允许进猫房/鼠房选角，避免抢按错阵营。
      if (!room.rolesAssigned && !room.testMode && room.phase === 'lobby') {
        return json(res, 400, { ok: false, err: '房主还没分配猫队/鼠队，暂时不能选角色' });
      }
      const r = chooseRole(room, p, String(b.rc || ''), b.faction);
      if (r.err) return json(res, 400, { ok: false, err: r.err });
      const pickedName = p.rc === 'random' ? '随机角色（开局自动分配）' : roleDef(p.rc).name;
      pushSystem(room, `🎭 ${p.name} 进入${p.role === 'cat' ? '猫的房间' : '鼠的房间'}，选择「${pickedName}」`);
      broadcast(room);
      return json(res, 200, { ok: true, ...r });
    }
    case '/api/openfaction': {
      if (!needRoom()) return;
      if (b.id !== room.hostId) return json(res, 403, { ok: false, err: '只有房主能设置开放哪个房间' });
      if (room.phase !== 'lobby') return json(res, 400, { ok: false, err: '开局后不能改' });
      const f = b.faction === 'cat' || b.faction === 'mouse' ? b.faction : 'both';
      room.openFaction = f;
      pushSystem(room, `🎭 房主把选角开放范围设为：${f === 'both' ? '猫的房间 + 鼠的房间' : f === 'cat' ? '只开猫的房间' : '只开鼠的房间'}`);
      broadcast(room);
      return json(res, 200, { ok: true, openFaction: f });
    }
    case '/api/admin/tune': {
      if (!adminTokenValid(b.adminToken)) return json(res, 403, { ok: false, err: '管理员登录已过期' });
      if (!needRoom()) return;
      const r = applyAdminTune(room, b);
      broadcast(room);
      return json(res, 200, { ok: true, changed: r.changed, tune: room.tune, spec: ROLES.TUNE_SPEC });
    }
    case '/api/create': {
      const adminOk = adminTokenValid(b.adminToken);
      const activation = String(b.activationCode || '').trim().toUpperCase();
      const actRow = activation ? activationCodes.get(activation) : null;
      if (!adminOk) {
        if (!activation) return json(res, 403, { ok: false, err: '请输入管理员发给你的游戏激活码' });
        if (!actRow) return json(res, 403, { ok: false, err: '游戏激活码不存在，请向管理员确认' });
        if (actRow.usedAt) return json(res, 403, { ok: false, err: `这个游戏激活码已经在房间 ${actRow.room || ''} 用过，只能用一次` });
      }
      if (!b.name || !b.uid) return json(res, 400, { ok: false, err: '缺少账号信息' });
      if (isPlaceholderName(b.name)) return json(res, 400, { ok: false, err: '请先在首页改成真实姓名，再创建房间' });
      const busy = activeRoomForUid(b.uid);
      if (busy) return json(res, 409, { ok: false, err: `这个账号已在房间 ${busy.code}（${busy.phaseText}），同一账号只能进入一个房间。请先退出原房间。` });
      const hostRole = b.hostRole === 'spectator' ? 'spectator' : 'pending';
      // 第一次开房、还没配置过范围：用房主当前位置生成默认方形范围，之后一切以房主自绘的范围为准
      if (!AREA.configured) {
        const hLat = num(b.lat, -85, 85), hLng = num(b.lng, -180, 180);
        if (hLat != null && hLng != null) setAreaByCenter(hLat, hLng, AREA_SIZE_M);
      }
      const { room: r, id } = createRoom(b.name, b.emoji, b.uid, hostRole);
      const pass = String(b.password || '').trim();
      if (pass && /^[0-9]{4,8}$/.test(pass)) r.password = pass;
      if (!adminOk && actRow) {
        actRow.usedAt = now();
        actRow.room = r.code;
        actRow.uid = b.uid;
        saveActivationCodes();
      }
      return json(res, 200, {
        ok: true, code: r.code, id, host: true, password: r.password,
        hostRole: hostRole, activationLeft: adminOk ? null : [...activationCodes.values()].filter((x) => !x.usedAt).length
      });
    }
    case '/api/rename': {
      const name = cleanName(b.name, '');
      if (!name) return json(res, 400, { ok: false, err: '名字不能为空' });
      if (name.length < 2) return json(res, 400, { ok: false, err: '名字至少 2 个字' });
      if (isPlaceholderName(name)) return json(res, 400, { ok: false, err: '请填写真实姓名，不要用系统默认昵称' });
      if (b.code && room && room.phase !== 'lobby') return json(res, 400, { ok: false, err: '游戏开始后不能改名' });
      if (b.token) {
        const acc = accounts.get(String(b.token));
        if (acc) { acc.nick = name; saveAccounts(); }
      }
      if (room && b.id) {
        const p = room.players.get(b.id);
        if (p) {
          const old = p.name; p.name = name;
          room._rowCache = null;   // 成员列表是 500ms 行缓存，改名后必须立刻刷新，否则最长半秒还显示旧名字
          pushSystem(room, `✏️ ${old} 改名为 ${name}`);
          broadcast(room);
        }
      }
      return json(res, 200, { ok: true, name });
    }
    case '/api/setpassword': {
      if (!needRoom()) return;
      if (b.id !== room.hostId) return json(res, 403, { ok: false, err: '只有房主能设置房间密码' });
      const pass = String(b.password || '').trim();
      if (pass && !/^[0-9]{4,8}$/.test(pass)) {
        return json(res, 400, { ok: false, err: '房间密码请设置 4–8 位数字，留空表示取消密码' });
      }
      room.password = pass;
      pushSystem(room, pass ? '🔒 房主设置了房间密码，新房成员需要输入密码' : '🔓 房主取消了房间密码');
      broadcast(room);
      return json(res, 200, { ok: true, password: room.password });
    }
    case '/api/latejoin': {
      if (!needRoom()) return;
      if (b.id !== room.hostId) return json(res, 403, { ok: false, err: '只有房主能修改' });
      room.allowLateJoin = !!b.on;
      pushSystem(room, room.allowLateJoin ? '🔓 已允许中途加入' : '🔒 已关闭中途加入');
      broadcast(room);
      return json(res, 200, { ok: true, allowLateJoin: room.allowLateJoin });
    }
    case '/api/hostrole': {
      if (!needRoom()) return;
      if (b.id !== room.hostId) return json(res, 403, { ok: false, err: '只有房主能设置自己的身份' });
      if (room.phase !== 'lobby') return json(res, 400, { ok: false, err: '开局后不能切换房主身份' });
      const role = b.role === 'spectator' ? 'spectator' : b.role === 'cat' ? 'cat' : b.role === 'mouse' ? 'mouse' : 'pending';
      const host = room.players.get(room.hostId);
      if (!host) return json(res, 404, { ok: false, err: '房主不在房间' });
      const wasSpectator = !!host.spectator;
      host.role = role === 'spectator' ? 'pending' : role;
      host.spectator = role === 'spectator';
      host.volunteerSpec = role === 'spectator';   // 主动观战：重开一局也要保持观战，不能自动回到场上
      host.guest = role === 'spectator';
      host.outAt = role === 'spectator' ? now() : 0;
      host.outBy = role === 'spectator' ? '房主观战' : null;
      host.prize = role === 'spectator' ? 0 : (room.prize || 3);
      host.emoji = role === 'spectator' ? '👀' : roleEmoji(host.role === 'pending' ? 'mouse' : host.role);
      room.hostRole = role;
      if (wasSpectator !== (role === 'spectator')) {
        pushSystem(room, role === 'spectator'
          ? '👀 房主已切换为观战：不占猫鼠人数、不参与分钱'
          : `👤 房主已重新参战：${role === 'cat' ? '猫' : role === 'mouse' ? '鼠' : '等待分配'}`);
      }
      room.dirty = true;
      broadcast(room);
      return json(res, 200, { ok: true, role, spectator: role === 'spectator' });
    }
    case '/api/join': {
      if (!needRoom()) return;
      if (room.closedAt) return json(res, 403, { ok: false, err: '房间已被管理员关闭' });
      if (isPlaceholderName(b.name)) return json(res, 400, { ok: false, err: '请先改成真实姓名，再加入房间' });
      const same = b.uid ? [...room.players.values()].find((x) => x.uid === b.uid) : null;
      if (!same && room.password) {
        const pass = String(b.password || '').trim();
        if (pass !== room.password) return json(res, 403, { ok: false, err: '房间密码不对' });
      }
      const r = joinRoom(room, b.name, b.emoji, b.uid);
      if (r.err) return json(res, 400, { ok: false, err: r.err });
      return json(res, 200, { ok: true, code: room.code, id: r.id, host: false, rejoined: !!r.rejoined, spectator: !!r.spectator });
    }
    case '/api/revive': {
      if (!needRoom()) return;
      const p = room.players.get(b.id);
      if (!p) return json(res, 404, { ok: false, err: '玩家不存在' });
      if (!p.reviving) return json(res, 400, { ok: false, err: '你不需要复活' });
      const useLat = b.lat != null ? num(b.lat, -90, 90) : p.lat;
      const useLng = b.lng != null ? num(b.lng, -180, 180) : p.lng;
      if (useLat == null || useLng == null) return json(res, 400, { ok: false, err: '还没有定位，走到室外再复活' });
      // 复活点不能随便挑：最多离倒下的位置 80 米（20 秒隐身期间能走的路程），
      // 否则被抓一次就能一键跳出几公里，等于白送一次逃生。
      if (b.lat != null && b.lng != null && p.deathLat != null && p.deathLng != null) {
        const moved = haversine(useLat, useLng, p.deathLat, p.deathLng);
        if (moved > 80) {
          return json(res, 400, {
            ok: false,
            err: `复活点离你倒下的位置 ${Math.round(moved)} 米，太远了（最多 80 米），请靠近一些再复活`
          });
        }
      }
      if (room.center) {
        const dc = haversine(useLat, useLng, room.center.lat, room.center.lng);
        if (!inCampus(useLat, useLng)) return json(res, 400, { ok: false, err: '复活点要在活动范围内' });
        if (riskFor(useLat, useLng) === 2) return json(res, 400, { ok: false, err: '这个位置靠近水域，换个安全的地方复活' });
      }
      const waited = now() - (p.reviveStartedAt || 0);
      if (waited < 20000) return json(res, 400, { ok: false, err: `再等 ${Math.ceil((20000 - waited) / 1000)} 秒隐身结束就能复活` });
      // 取消离猫距离限制：即使猫守在原地也能复活，复活后有 8 秒保护
      const ok = revivePlayer(room, p, useLat, useLng);
      if (!ok) return json(res, 400, { ok: false, err: '复活失败，请重试' });
      room._rowCache = null;   // 命数/复活状态刚变，成员列表必须重算，不能吃 500ms 旧缓存
      broadcast(room);
      return json(res, 200, { ok: true });
    }
    case '/api/oilhold': {
      if (!needRoom()) return;
      const p = room.players.get(b.id);
      if (!p) return json(res, 404, { ok: false, err: '玩家不存在' });
      if (room.phase !== 'run' || !(room.oilStartedAt > 0)) return json(res, 400, { ok: false, err: '准备逃跑阶段不能偷黄油，倒计时结束后再按' });
      if (p.role !== 'mouse') return json(res, 403, { ok: false, err: '只有鼠能偷黄油' });
      if (p.spectator || p.reviving) return json(res, 400, { ok: false, err: '现在不能偷黄油' });
      if (b.on === false || b.on === 0) {
        p.oilHolding = false; p.oilHoldUntil = 0; p.oilPointId = null;
        p.oilAuto = false; p.oilAutoSince = 0;
        return json(res, 200, { ok: true, holding: false, auto: false });
      }
      if (p.lat == null || p.lng == null) return json(res, 400, { ok: false, err: '还没有定位' });
      let near = null;
      const wantPointId = String(b.pointId || '');
      if (wantPointId) {
        const pt = (room.oilPoints || []).find((x) => x.id === wantPointId && !x.complete && x.stolen < x.total);
        if (pt) {
          const d = haversine(p.lat, p.lng, pt.lat, pt.lng);
          if (d <= OIL_PICK_R) near = { pt, d };
        }
      }
      if (!near && !wantPointId) near = nearestOilPoint(room, p);
      if (!near) return json(res, 400, { ok: false, err: wantPointId ? `离这块黄油超过 ${OIL_PICK_R} 米，无法开始偷` : `靠近黄油 ${OIL_PICK_R} 米内才能开始偷黄油` });
      // 点一次即进入自动持续模式：服务端每次 tick 自动续期，网络抖动/短时离开范围都不会中断。
      p.oilAuto = true;
      p.oilAutoSince = now();
      p.oilHolding = true;
      p.oilHoldUntil = now() + OIL_AUTO_KEEP_MS;
      p.oilPointId = near.pt.id;
      return json(res, 200, {
        ok: true, holding: true, auto: true, pointId: near.pt.id,
        progress: Math.round(near.pt.stolen * 10) / 10, total: near.pt.total,
        heartbeat: Math.round(OIL_AUTO_KEEP_MS / 1000)
      });
    }
    case '/api/testcharge': {
      // 测试专用：一键把测试猫的激光蓄力补满，方便验证摇杆划线/100 米扣命
      if (!needRoom()) return;
      if (!room.testMode) return json(res, 403, { ok: false, err: '只有测试局能补满蓄力' });
      if (b.id !== room.hostId) return json(res, 403, { ok: false, err: '只有测试房主能补满蓄力' });
      const which = b.which === 'mouse' ? 'mouse' : 'cat';
      // 必须补“按钮实际显示的那只猫”，不能盲补房主：单人测试时房主常常是鼠，
      // 而技能按钮读的是测试台里的猫（room.testCatId / 第一只猫），否则会提示补满但按钮仍是旧值。
      let targetId = '';
      if (room.testDual) targetId = which === 'cat' ? room.testCatId : room.testMouseId;
      else if (which === 'cat') {
        const host = room.players.get(room.hostId);
        const cat = host && host.role === 'cat' ? host : (room.players.get(room.testCatId)
          || [...room.players.values()].find((x) => x.role === 'cat' && !x.spectator));
        targetId = cat ? cat.id : '';
      } else {
        const host = room.players.get(room.hostId);
        const mouse = host && host.role === 'mouse' ? host : (room.players.get(room.testMouseId)
          || [...room.players.values()].find((x) => x.role === 'mouse' && !x.spectator));
        targetId = mouse ? mouse.id : '';
      }
      const p = room.players.get(targetId);
      if (!p) return json(res, 404, { ok: false, err: '测试角色不存在' });
      const need = Math.round(tuneOf(room, 'laser', 'chargeM'));
      p.laserM = need;
      room.dirty = true;
      broadcast(room);
      return json(res, 200, { ok: true, laserM: need, need, targetId });
    }
    case '/api/lasercancel': {
      if (!needRoom()) return;
      const p = room.players.get(b.id);
      if (!p) return json(res, 404, { ok: false, err: '玩家不存在' });
      if (p.role !== 'cat' || roleCode(p) !== 'laser') return json(res, 400, { ok: false, err: '只有激光猫能取消瞄准' });
      if (!(p.laserAimUntil && p.laserAimUntil > now())) return json(res, 200, { ok: true, already: true });
      p.laserAimAt = 0;
      p.laserAimUntil = 0;
      room.dirty = true;
      broadcast(room);
      return json(res, 200, { ok: true, canceled: true });
    }
    case '/api/testmove': {
      if (!needRoom()) return;
      if (!room.testMode) return json(res, 403, { ok: false, err: '只有测试局能用摇杆' });
      const adminOk = adminTokenValid(b.adminToken);
      let p = room.players.get(b.targetId || b.id);
      if (room.testDual) {
        const which = b.which === 'mouse' ? 'mouse' : 'cat';
        if (b.targetId) {
          p = [...room.players.values()].find((x) => x.id === b.targetId && x.role === which);
        } else {
          p = [...room.players.values()].find((x) => x.testCtl === which);
        }
        if (!p) return json(res, 404, { ok: false, err: '总测试的双角色不存在，请重新开总测试' });
      }
      // 测试房管理员可以切到任意鼠/猫的视角，摇杆要真的驱动当前被观察角色。
      if (!p || (p.id !== room.hostId && !p.testCtl && !(room.testMode && adminOk))) return json(res, 403, { ok: false, err: '只有管理员测试角色能移动' });
      let lat = num(b.lat, -90, 90), lng = num(b.lng, -180, 180);
      if (lat == null || lng == null) return json(res, 400, { ok: false, err: '坐标无效' });
      if (!inCampus(lat, lng)) return json(res, 400, { ok: false, err: '测试摇杆只能在活动范围内移动' });
      // 躲藏期测试摇杆同样把猫夹在出发圈内，方便验证「猫不能离开这个区域」
      let holdClamped = false;
      if (room.phase === 'hide' && p.role === 'cat' && !p.spectator && p.holdLat != null) {
        const hd = haversine(p.holdLat, p.holdLng, lat, lng);
        if (hd > CAT_HOLD_R) {
          const k = CAT_HOLD_R / hd;
          lat = p.holdLat + (lat - p.holdLat) * k;
          lng = p.holdLng + (lng - p.holdLng) * k;
          holdClamped = true;
          const _hn = now();
          if (_hn - (p.holdWarnAt || 0) > 5000) {
            p.holdWarn = (p.holdWarn || 0) + 1;
            p.holdWarnAt = _hn;
          }
        }
      }
      // 水域不拦路：湖边也有步道。允许移动，状态里的 dz 会让客户端显示安全提醒。
      const moved = p.lat == null ? 0 : haversine(p.lat, p.lng, lat, lng);
      p.lat = lat; p.lng = lng; p.acc = 5; p.speed = 0;
      p.ts = now(); p.lastSeen = now(); p.offline = false;
      if (!p.trail) p.trail = [];
      p.trail.push({ lat, lng, t: now() }); if (p.trail.length > 40) p.trail.shift();
      if (moved > 0) AB.onMove(room, p, moved);
      if (p.role === 'mouse') pickCheese(room, p, lat, lng);
      // 测试摇杆也必须和真实 GPS 一样触发自动拾取，否则管理员测试局靠近道具永远捡不到
      const picked = autoPickup(room, p);
      room.dirty = true;
      return json(res, 200, { ok: true, lat, lng, picked, holdClamped, holdWarn: p.holdWarn || 0, holdR: CAT_HOLD_R });
    }
    case '/api/testrole': {
      if (!needRoom()) return;
      if (!room.testMode) return json(res, 403, { ok: false, err: '只有测试局能换测试角色' });
      if (b.id !== room.hostId) return json(res, 403, { ok: false, err: '只有管理员能切换测试角色' });
      const which = b.which === 'mouse' ? 'mouse' : 'cat';
      const def = roleDef(String(b.rc || ''));
      if (!def) return json(res, 400, { ok: false, err: '没有这个角色' });
      const isCat = ROLES.CAT_ROLES.some((r) => r.code === def.code);
      if (isCat !== (which === 'cat')) return json(res, 400, { ok: false, err: which === 'cat' ? '猫只能切猫角色' : '鼠只能切鼠角色' });
      let target = null;
      if (room.testDual) target = [...room.players.values()].find((x) => x.testCtl === which);
      else {
        const host = room.players.get(room.hostId);
        // 只当猫测试时，允许把陪练鼠切成任意鼠角色；只当鼠时切自己
        if (which === 'mouse' && host && host.role === 'cat') target = [...room.players.values()].find((x) => x.role === 'mouse' && !x.spectator);
        else target = host;
      }
      if (!target) return json(res, 404, { ok: false, err: '测试角色不存在' });
      // 测试角色改名成“角色本名 + 序号”，保留原来尾号；没有尾号就取当前角色里最小可用序号。
      let suffix = (String(target.name || '').match(/(\d+)$/) || [])[1];
      if (!suffix) {
        const used = new Set([...room.players.values()]
          .filter((x) => x.role === which && roleCode(x) === def.code)
          .map((x) => (String(x.name || '').match(/(\d+)$/) || [])[1])
          .filter(Boolean));
        let n = 1;
        while (used.has(String(n))) n++;
        suffix = String(n);
      }
      target.name = `${def.name}${suffix}`;
      target.role = which;
      target.rc = def.code;
      target.avatar = def.code;
      target.emoji = roleEmoji(which);
      // 命数要和正式选角一致：鼠王/工程鼠都按管理员调的生命数来，不能写死 1
      target.lives = which === 'cat' ? 0 : livesForRole(room, def.code);
      target.spectator = false;
      target.ghostUntil = 0; target.huntUntil = 0; target.reviving = false;
      target.skillReadyAt = 0; target.shieldUntil = 0; target.shieldCharge = 0;
      target.markedUntil = 0; target.markedBy = ''; target.shelterUsed = 0;
      target.laserM = 0; target.punchM = 0; target.punchReady = 0; target.nightUses = 0;
      target.maoChannel = null; target.laserMarked = 0; target.denyUntil = 0;
      if (which === 'mouse') {
        target.cheese = 0; target.cheeseEaten = 0; target.cheeseLost = 0;
        target.cheeses = []; target.cheeseRefreshAt = 0;
        // 测试切到小白鼠等鼠角色时，必须立刻在她脚下刷出可吃奶酪，而不是等下一次全房刷新
        if (target.lat != null && roleCode(target) === 'white') refreshCheeseForMouse(room, target, now());
      }
      room.dirty = true;
      pushSystem(room, `🧪 管理员把${which === 'cat' ? '猫' : '鼠'}测试角色切换为「${def.name}」`);
      broadcast(room);
      return json(res, 200, { ok: true, which, rc: def.code, name: def.name, id: target.id });
    }
    case '/api/trap-pickup': {
      if (!needRoom()) return;
      let p = room.players.get(b.id);
      // 测试局：管理员账号不是鼠夹 owner，允许以当场测试猫身份回收，避免按钮永远 403
      if ((!p || p.role !== 'cat' || roleCode(p) !== 'trap') && room.testMode && b.id === room.hostId) {
        const alt = room.players.get(room.testCatId)
          || [...room.players.values()].find((x) => x.testCtl === 'cat')
          || [...room.players.values()].find((x) => x.role === 'cat' && roleCode(x) === 'trap' && !x.spectator);
        if (alt) p = alt;
      }
      if (!p || p.role !== 'cat' || p.spectator) return json(res, 400, { ok: false, err: '只有场上的陷阱猫能拾取鼠夹' });
      if (roleCode(p) !== 'trap') return json(res, 400, { ok: false, err: '只有陷阱猫能拾取鼠夹' });
      const tr = (room.traps || []).find((x) => x.id === b.trapId);
      if (!tr) return json(res, 404, { ok: false, err: '这个鼠夹不存在' });
      if (tr.ownerId !== p.id) return json(res, 403, { ok: false, err: '只能回收自己放的鼠夹' });
      const pickR = tuneOf(room, 'trap', 'pickR');
      if (p.lat == null || haversine(p.lat, p.lng, tr.lat, tr.lng) > pickR) return json(res, 400, { ok: false, err: `走到鼠夹 ${Math.round(pickR)} 米内才能回收` });
      room.traps = (room.traps || []).filter((x) => x.id !== tr.id);
      p.trapPickedAt = now();
      room.dirty = true;
      pushSystem(room, `♻️ ${p.name} 回收了 1 个鼠夹`);
      broadcast(room);
      return json(res, 200, { ok: true, id: tr.id, left: (room.traps || []).filter((x) => !x.used).length, max: trapMaxFor(room) });
    }
    case '/api/repair': {
      if (!needRoom()) return;
      const p = room.players.get(b.id);
      if (!p || p.role !== 'mouse' || p.spectator) return json(res, 400, { ok: false, err: '只有场上的鼠能修复黄油' });
      const pt = (room.oilPoints || []).find((x) => x.id === b.pointId);
      if (!pt) return json(res, 404, { ok: false, err: '这块黄油不存在' });
      if (!pt.broken) return json(res, 400, { ok: false, err: '这块黄油没有被破坏' });
      if (p.lat == null || haversine(p.lat, p.lng, pt.lat, pt.lng) > OIL_PICK_R + 5) return json(res, 400, { ok: false, err: `靠近黄油 ${OIL_PICK_R + 5} 米内才能修复` });
      if (b.on === false) {
        // 只是暂停：保留 repairMs（已修的进度），回来能接着修
        if (pt.repairBy === p.id) { pt.repairBy = ''; pt.repairAt = 0; }
        room.dirty = true;
        return json(res, 200, { ok: true, repairing: false, pct: Math.round(((pt.repairMs || 0) / (tuneOf(room, 'mao', 'repairSec') * 1000)) * 100) });
      }
      if (!(pt.repairMs > 0)) pt.repairMs = 0;
      pt.repairBy = p.id;
      pt.repairAt = now();
      const savedPct = Math.round((pt.repairMs / (tuneOf(room, 'mao', 'repairSec') * 1000)) * 100);
      const leftSec = Math.max(1, Math.ceil(tuneOf(room, 'mao', 'repairSec') - pt.repairMs / 1000));
      pushSystem(room, `🔧 ${p.name} 开始修复黄油地形${savedPct > 0 ? `（从 ${savedPct}% 接着修）` : ''}，还要 ${leftSec} 秒`);
      room.dirty = true;
      broadcast(room);
      return json(res, 200, { ok: true, repairing: true, sec: leftSec, pct: savedPct });
    }
    case '/api/state': {
      if (!needRoom()) return;
      const p = room.players.get(b.id);
      if (!p) return json(res, 404, { ok: false, err: '你不在这个房间' });
      const adminWatch = !!b.adminToken && adminTokenValid(b.adminToken) && (!!b.viewId || b.view === 'spectator');
      if (!adminWatch) { if (p.offline) p.reconnectCheck = true; p.lastSeen = now(); p.offline = false; }
      return json(res, 200, { ok: true, state: stateFor(room, b.id, b.view, b.viewId, { adminObserve: adminWatch && b.view !== 'spectator', spectator: adminWatch && b.view === 'spectator' }) });
    }
    case '/api/locreport': {
      if (!needRoom()) return;
      const p = room.players.get(b.id);
      if (!p) return json(res, 404, { ok: false, err: '你不在这个房间' });
      const acc = num(b.acc, 0, 5000);
      if (acc != null) p.acc = acc;
      const text = String(b.text || '定位异常').slice(0, 160);
      pushAdminMessage(room, p, String(b.type || 'other'), text);
      return json(res, 200, { ok: true });
    }
    case '/api/bonus/set': {
      if (!needRoom()) return;
      if (!adminTokenValid(b.adminToken)) return json(res, 403, { ok: false, err: '只有管理员能设置隐藏奖金' });
      const lat = num(b.lat, -90, 90), lng = num(b.lng, -180, 180);
      if (lat == null || lng == null) return json(res, 400, { ok: false, err: '请先在地图上选择奖金位置' });
      if (!inCampus(lat, lng)) return json(res, 400, { ok: false, err: '隐藏奖金必须放在活动范围内' });
      if (riskFor(lat, lng) === 2) return json(res, 400, { ok: false, err: '这里靠近水域，不能放隐藏奖金' });
      const amount = Math.max(1, Math.min(5000, Math.round(Number(b.amount) || 5)));
      const count = Math.max(1, Math.min(20, Math.round(Number(b.count) || 1)));
      room.bonusSeq = (room.bonusSeq || 0) + 1;
      room.hiddenBonus = {
        id: 'hb' + room.bonusSeq, lat, lng, amount, count,
        remaining: count, claims: [], setAt: now()
      };
      pushSystem(room, `🎁 管理员在地图上放置了 ${count} 份隐藏奖金，每份 ¥${amount}；只有鼠能找到并领取`);
      room.dirty = true;
      broadcast(room);
      return json(res, 200, { ok: true, bonus: { amount, count, remaining: count } });
    }
    case '/api/bonus/clear': {
      if (!needRoom()) return;
      if (!adminTokenValid(b.adminToken)) return json(res, 403, { ok: false, err: '只有管理员能清除隐藏奖金' });
      room.hiddenBonus = null;
      pushSystem(room, '🧹 管理员收回了地图上的隐藏奖金');
      room.dirty = true;
      broadcast(room);
      return json(res, 200, { ok: true });
    }
    case '/api/bonus/claim': {
      if (!needRoom()) return;
      const p = room.players.get(b.id);
      if (!p) return json(res, 404, { ok: false, err: '你不在这个房间' });
      const hb = room.hiddenBonus;
      if (!hb || hb.remaining <= 0) return json(res, 400, { ok: false, err: '隐藏奖金已经被领完了' });
      if (p.role !== 'mouse' || p.spectator) return json(res, 403, { ok: false, err: '只有还在场上的鼠才能领取隐藏奖金' });
      if ((hb.claims || []).some((c) => c.id === p.id)) return json(res, 400, { ok: false, err: '你已经领过这份隐藏奖金了' });
      if (p.lat == null || p.lng == null) return json(res, 400, { ok: false, err: '定位还没更新，请稍后再试' });
      const d = haversine(p.lat, p.lng, hb.lat, hb.lng);
      if (d > 10) return json(res, 403, { ok: false, err: `你距离隐藏奖金还有 ${Math.round(d)} 米，走到 10 米内才能领取` });
      const blessing = String(b.blessing == null ? '' : b.blessing).replace(/[\u0000-\u001f]/g, '').trim().slice(0, 80);
      if (blessing.length < 6) return json(res, 400, { ok: false, err: '请给这个游戏写一句至少 6 个字的祝福语' });
      hb.remaining -= 1;
      if (!hb.claims) hb.claims = [];
      hb.claims.push({ id: p.id, name: p.name, t: now(), blessing, lat: p.lat, lng: p.lng, acc: p.acc == null ? null : Math.round(p.acc) });
      p.bonus = Math.round((p.bonus || 0) + hb.amount);
      room.dirty = true;
      pushSystem(room, `🎁 ${p.emoji || '🐭'} ${p.name} 领取了隐藏奖金 ¥${hb.amount}！这笔钱就算被抓也不会进入奖池`);
      room.chat.push({ id: 'evt', n: '喜报', e: '🎁', t: now(), text: `${p.name} 获得隐藏奖金 ¥${hb.amount}`, evt: true });
      if (room.chat.length > 80) room.chat.splice(0, room.chat.length - 80);
      broadcast(room);
      return json(res, 200, { ok: true, amount: hb.amount, remaining: hb.remaining, blessing });
    }
    case '/api/pos': {
      if (!needRoom()) return;
      const p = room.players.get(b.id);
      if (!p) return json(res, 404, { ok: false, err: '你不在这个房间' });
      if (p.spectator) {
        // 观战者不参与位置同步/拾取，减少无意义广播；管理员测试摇杆仍可用
        p.lastSeen = now(); p.offline = false;
        return json(res, 200, { ok: true, spectator: true, held: true });
      }
      let lat = num(b.lat, -90, 90), lng = num(b.lng, -180, 180);
      if (lat == null || lng == null) return json(res, 400, { ok: false, err: '坐标无效' });
      // 准备阶段（鼠先躲倒计时）猫只能在出发圈里活动：先夹取，再走防跳点判断。
      // 否则一次 GPS 漂移就会被“跳点忽略”，玩家看到的是人物卡住而不是贴着圈边停住。
      let holdClamped = false;
      if (room.phase === 'hide' && p.role === 'cat' && !p.spectator && p.holdLat != null) {
        const hd = haversine(p.holdLat, p.holdLng, lat, lng);
        if (hd > CAT_HOLD_R) {
          const k = CAT_HOLD_R / hd;
          lat = p.holdLat + (lat - p.holdLat) * k;
          lng = p.holdLng + (lng - p.holdLng) * k;
          holdClamped = true;
          // 越界计数：5 秒内只算一次，避免 GPS 连续推送把「第 N 次」刷成几十次
          const _hn = now();
          if (_hn - (p.holdWarnAt || 0) > 5000) {
            p.holdWarn = (p.holdWarn || 0) + 1;
            p.holdWarnAt = _hn;
          }
        }
      }
      const t = now();
      if (p.lat != null && p.ts && t > p.ts) {
        const d = haversine(p.lat, p.lng, lat, lng);
        p.speed = d / ((t - p.ts) / 1000);
      }
      const prevA = p.lat, prevB = p.lng, prevT = p.ts || 0;
      const jump = prevA == null ? 0 : haversine(prevA, prevB, lat, lng);
      // 逃生本能期间由服务器连续跳点，暂时不接收手机 GPS，避免被真实坐标拉回去
      if ((p.escapeUntil || 0) > t) {
        p.lastSeen = t; p.offline = false;
        return json(res, 200, { ok: true, held: true, cheese: p.cheese || 0 });
      }
      // 防跳点：短时间瞬移太远、或速度明显超出跑步，且精度一般 → 当成漂移忽略
      const accNow = num(b.acc, 0, 5000) || 0;
      // 精度太差的定位一律不采用（PC 的 IP/Wi-Fi 定位经常差几百米，会把玩家丢到别处）。
      // 只刷心跳、不动坐标，等手机 GPS 收敛。
      if (accNow > 60) {
        p.lastSeen = t; p.offline = false;
        return json(res, 200, { ok: true, ignored: true, weak: true, acc: accNow });
      }
      const dtSec = prevT ? Math.max(0.5, (t - prevT) / 1000) : 1;
      const speedNow = prevA == null ? 0 : jump / dtSec;
      const escapeGrace = (p.escapeGraceUntil || 0) > t;
      if (!escapeGrace && !holdClamped && prevT && t - prevT < 4000 && (
        (jump > 55 && accNow > 8) ||
        (jump > 90) ||
        (speedNow > 40 && jump > 20)
      )) {
        // 被忽略的是“坐标”，不是“人”：仍然刷新心跳，否则 45 人房会出现 44 人离线
        p.lastSeen = t; p.offline = false;
        pushAdminMessage(room, p, 'jump', `位置瞬移 ${Math.round(jump)}m（${Math.round(speedNow * 10) / 10} m/s，精度 ±${Math.round(accNow)}m），已忽略`);
        return json(res, 200, { ok: true, ignored: true });
      }
      p.lat = lat; p.lng = lng; p.acc = num(b.acc, 0, 5000) || 0;
      if (escapeGrace) p.reconnectCheck = false;
      p.escapeGraceUntil = escapeGrace ? (p.escapeGraceUntil || 0) : 0;
      p.ts = t; p.lastSeen = t; p.offline = false;
      // 风险计算涉及多边形，缓存到本次定位，广播时直接复用，避免 27 人 × 多客户端重复算。
      const risk = riskFor(lat, lng);
      p.oob = inCampus(lat, lng) ? 0 : 1;
      p.dz = risk;
      if ((p.acc || 0) > 100) {
        pushAdminMessage(room, p, 'weak', `定位精度较宽 ±${Math.round(p.acc)}m，仍在使用；超过 150m 会提示等待 GPS`);
      } else if (p.oob) {
        pushAdminMessage(room, p, 'outside', '定位在活动范围外');
      } else if (risk === 2) {
        pushAdminMessage(room, p, 'danger', '定位靠近水域等危险区域');
      }
      let warnCount = 0;
      if (p.reconnectCheck) {
        p.reconnectCheck = false;
        // 退出重进后第一次定位：偏移超过 30 米且精度正常，记一次警告
        if (prevA != null && jump > 30 && (p.acc || 0) <= 30) {
          warnCount = warnPlayer(room, p, '退出重进后位置偏移超过 30 米');
        }
      }
      // 只记录定位可靠且不在危险区的轨迹，之后道具可以刷在玩家真正走过的安全路线上
      if ((p.acc || 0) <= 25 && risk === 0) {
        const last = p.trail && p.trail.length ? p.trail[p.trail.length - 1] : null;
        if (!last || haversine(last.lat, last.lng, lat, lng) >= 6 || t - last.t > 15000) {
          if (!p.trail) p.trail = [];
          p.trail.push({ lat, lng, t });
          if (p.trail.length > 40) p.trail.shift();
        }
      }
      if (jump > 0) AB.onMove(room, p, jump);
      const picked = autoPickup(room, p);
      const cheesePicked = pickCheese(room, p, lat, lng);
      const cheeseMoved = p.lastCheesePos ? haversine(p.lat, p.lng, p.lastCheesePos.lat, p.lastCheesePos.lng) >= 12 : false;
      if (p.role === 'mouse' && (cheeseMoved || !p.cheeseRefreshAt || t >= p.cheeseRefreshAt)) refreshCheeseForMouse(room, p, t);
      const oilNear = p.role === 'mouse' ? nearestOilPoint(room, p) : null;
      room.dirty = true;
      let bonusFound = null;
      const hb = room.hiddenBonus;
      if (hb && hb.remaining > 0 && p.role === 'mouse' && !p.spectator
          && !(hb.claims || []).some((c) => c.id === p.id)) {
        const bd = haversine(lat, lng, hb.lat, hb.lng);
        if (bd <= 10) bonusFound = { id: hb.id, amount: hb.amount, distance: Math.round(bd * 10) / 10, remaining: hb.remaining };
      }
      return json(res, 200, { ok: true, picked: picked.length, types: picked, cheesePicked: cheesePicked.length,
        cheese: p.cheese || 0, cheeseNeed: cheeseNeedFor(room), cheeseReady: (p.cheese || 0) >= cheeseNeedFor(room),
        oilPicked: 0, oilNear: !!oilNear, oilPointId: oilNear ? oilNear.pt.id : null,
        oilStolen: Math.round((room.oilStolen || 0) * 10) / 10, oilTotal: room.oilTotal,
        warn: warnCount, warnings: p.warnings || 0, bonusFound, holdClamped, holdR: CAT_HOLD_R,
        holdWarn: p.holdWarn || 0 });
    }
    case '/api/testcapture': {
      // 管理员测试观战：测试局房主当鼠时，一键被猫抓并立即进入观战
      if (!needRoom()) return;
      if (!room.testMode) return json(res, 403, { ok: false, err: '只有管理员测试局可以使用一键观战' });
      const p = room.players.get(b.id);
      if (!p) return json(res, 404, { ok: false, err: '玩家不存在' });
      if (p.id !== room.hostId) return json(res, 403, { ok: false, err: '只有测试局房主可以使用' });
      if (p.role !== 'mouse') return json(res, 400, { ok: false, err: '请先创建“测试局·鼠”再进入观战' });
      if (p.spectator) return json(res, 200, { ok: true, already: true });
      const cat = [...room.players.values()].find((x) => x.role === 'cat' && !x.spectator);
      if (!cat) return json(res, 400, { ok: false, err: '测试局里没有猫，无法模拟被抓' });
      doCapture(room, cat, p, 0);
      broadcast(room);
      return json(res, 200, { ok: true, spectator: true, by: cat.name || '测试猫' });
    }
    case '/api/capture': {
      if (!needRoom()) return;
      const actor = room.players.get(b.id);
      const target = room.players.get(b.target);
      if (!actor || !target) return json(res, 400, { ok: false, err: '玩家不存在' });
      if (actor.role !== 'cat' || actor.spectator) return json(res, 400, { ok: false, err: '只有场上的猫能抓人' });
      if (target.role !== 'mouse' || target.spectator) return json(res, 400, { ok: false, err: '他不是场上的老鼠' });
      if (target.id === actor.id) return json(res, 400, { ok: false, err: '不能抓自己' });
      if (room.phase !== 'run') return json(res, 400, { ok: false, err: '现在还不能抓人' });
      if (AB.denied(actor)) return json(res, 400, { ok: false, err: `你被鼠鼠拳击打停，还剩 ${Math.ceil(((actor.denyUntil || 0) - now()) / 1000)} 秒不能攻击` });
      const cd = catchReadyIn(actor);
      if (cd > 0) return json(res, 400, { ok: false, err: `抓捕冷却中，还要 ${cd} 秒` });
      const decoy = (room.decoys || []).find((d) => d.id === b.target && d.until > now());
      if (decoy) {
        room.decoys = room.decoys.filter((d) => d.id !== decoy.id);
        pushSystem(room, `🧸 ${actor.name} 抓到的是 ${decoy.ownerName} 的假老鼠`);
        broadcast(room);
        return json(res, 200, { ok: true, decoy: true, msg: '抓到假老鼠了' });
      }
      const dist = haversine(actor.lat, actor.lng, target.lat, target.lng);
      const huntActive = (actor.huntUntil || 0) > now();
      const aAcc = actor.acc || 0, tAcc = target.acc || 0;
      if (aAcc > 85 || tAcc > 85) {
        return json(res, 400, { ok: false, err: '定位还在校准（±' + Math.round(Math.max(aAcc, tAcc)) + 'm），等几秒 GPS 稳定再抓' });
      }
      const accTol = Math.min(6, (aAcc + tAcc) / 10);
      const radius = AB.captureRadiusFor(room, actor, target, accTol);
      if (target.lat == null || target.lng == null) return json(res, 400, { ok: false, err: '对方还没有定位' });
      if (target.reviving) return json(res, 400, { ok: false, err: '对方正在复活中，暂时抓不到' });
      if ((target.ghostUntil || 0) > now()) {
        const left = Math.ceil(((target.ghostUntil || 0) - now()) / 1000);
        const justRevived = (target.revivedAt || 0) > 0 && now() - (target.revivedAt || 0) < 12000;
        return json(res, 400, {
          ok: false,
          err: justRevived ? `对方刚复活，还在 ${left} 秒无敌保护里，抓不到` : `对方正在隐身斗篷保护中，抓不到（还剩 ${left} 秒）`
        });
      }
      if (dist <= radius) {
        markCatchCooldown(room, actor);
        const dmg = AB.damageMouse(room, target, { reason: '抓捕', byName: actor.name, actor, dist, halveShield: false });
        room._rowCache = null;   // 掉命/出局立刻反映到成员列表，别让 500ms 行缓存发出旧的命数
        if (dmg.blocked) {
          return json(res, 200, { ok: true, blocked: dmg.blocked, dist: Math.round(dist * 10) / 10 });
        }
        return json(res, 200, {
          ok: true, usedLife: !!dmg.lifeLost, captured: !!dmg.captured,
          dist: Math.round(dist * 10) / 10, livesLeft: dmg.livesLeft == null ? null : dmg.livesLeft
        });
      }
      if (dist <= radius + 40) logEscape(room, actor, target, dist);
      return json(res, 400, {
        ok: false,
        err: `距离 ${dist.toFixed(1)}m，超过 ${radius.toFixed(1)}m${huntActive ? '（狩猎本能已翻倍）' : ''}${!huntActive && accTol > 0.2 ? `（含定位补偿 +${accTol.toFixed(1)}m）` : ''}，再靠近一点`,
        dist: Math.round(dist * 10) / 10
      });
    }
    case '/api/catch-nearest': {
      if (!needRoom()) return;
      const actor = room.players.get(b.id);
      if (!actor || actor.role !== 'cat' || actor.spectator) return json(res, 403, { ok: false, err: '只有场上的猫能抓捕' });
      if (room.phase !== 'run') return json(res, 400, { ok: false, err: '现在还不能抓人' });
      const cd = catchReadyIn(actor);
      if (AB.denied(actor)) return json(res, 400, { ok: false, err: '你被鼠鼠拳击打停，暂时不能攻击' });
      if (cd > 0) return json(res, 400, { ok: false, err: `抓捕冷却中，还要 ${cd} 秒` });
      if (actor.lat == null || actor.lng == null) return json(res, 400, { ok: false, err: '你还没有定位' });
      if ((actor.acc || 0) > 85) return json(res, 400, { ok: false, err: '你的定位还在校准，等几秒 GPS 稳定再抓' });
      const huntActive = (actor.huntUntil || 0) > now();
      const cands = [...room.players.values()]
        .filter((p) => p.role === 'mouse' && !p.spectator && p.lat != null && p.lng != null)
        .map((p) => {
          const d = haversine(actor.lat, actor.lng, p.lat, p.lng);
          return { p, d, r: AB.captureRadiusFor(room, actor, p, Math.min(6, ((actor.acc || 0) + (p.acc || 0)) / 10)) };
        })
        .filter((x) => x.d <= x.r && (x.p.ghostUntil || 0) <= now() && !x.p.reviving && (x.p.acc || 0) <= 85)
        .sort((a, b) => a.d - b.d);
      const decoyBest = (room.decoys || [])
        .filter((d) => d.until > now())
        .map((d) => ({ d, dist: haversine(actor.lat, actor.lng, d.lat, d.lng) }))
        .filter((x) => x.dist <= catchRadiusForCat(room, actor, now()) + 6)
        .sort((a, b) => a.dist - b.dist)[0];
      if (decoyBest && (!cands.length || decoyBest.dist <= cands[0].d)) {
        room.decoys = (room.decoys || []).filter((d) => d.id !== decoyBest.d.id);
        markCatchCooldown(room, actor);
        pushSystem(room, `🧸 ${actor.name} 抓到一只假老鼠，假老鼠立即消失`);
        setBroadcast(room, {
          kind: 'capture', tone: 'info', kicker: '假老鼠战报', icon: '🧸',
          title: `${actor.name} 抓到一只假老鼠`,
          detail: `这是 ${decoyBest.d.ownerName} 放出的假老鼠 · 不是真鼠 · 已消失`
        });
        room.dirty = true;
        broadcast(room);
        return json(res, 200, {
          ok: true, captured: true, decoy: true, fake: true, name: '假老鼠',
          owner: decoyBest.d.ownerName, dist: Math.round(decoyBest.dist * 10) / 10,
          msg: `这是一只假老鼠（${decoyBest.d.ownerName}放的），已经消失`
        });
      }
      if (!cands.length) {
        return json(res, 200, { ok: true, captured: false, msg: '抓捕范围内没有可抓的老鼠（隐身/复活中也不算）' });
      }
      const { p: target, d } = cands[0];
      markCatchCooldown(room, actor);
      const dmg = AB.damageMouse(room, target, { reason: '抓捕', byName: actor.name, actor, dist: d, halveShield: false });
      room._rowCache = null;
      if (dmg.blocked) return json(res, 200, { ok: true, blocked: dmg.blocked, name: target.name });
      return json(res, 200, {
        ok: true, usedLife: !!dmg.lifeLost, captured: !!dmg.captured, name: target.name,
        dist: Math.round(d * 10) / 10, captures: actor.captures || 0
      });
    }
    case '/api/skill': {
      if (!needRoom()) return;
      const p = room.players.get(b.id);
      if (!p) return json(res, 404, { ok: false, err: '玩家不存在' });
      if (room.phase !== 'run') return json(res, 400, { ok: false, err: '开局后才能使用技能' });
      if (p.spectator) return json(res, 400, { ok: false, err: '你已进入观战，不能使用技能' });
      if (p.reviving) return json(res, 400, { ok: false, err: '复活中不能使用技能' });
      const cd = Math.max(0, Math.ceil(((p.skillReadyAt || 0) - now()) / 1000));
      const laserAimSubmit = p.role === 'cat' && roleCode(p) === 'laser' && (p.laserAimUntil || 0) > now();
      if (cd > 0 && !laserAimSubmit) return json(res, 400, { ok: false, err: `技能冷却中，还要 ${cd} 秒` });
      if (p.role === 'cat') {
        const r = AB.catSkill(room, p, b);
        if (!r.ok) return json(res, 400, r);
        return json(res, 200, r);
      }
      if (p.role === 'mouse') {
        const r = AB.mouseSkill(room, p, b);
        if (r) {
          if (!r.ok) return json(res, 400, r);
          return json(res, 200, r);
        }
        // 小白鼠：沿用奶酪 → 逃生本能
        const params = mouseSkillParams(room, now());
        if ((p.cheese || 0) < params.need) {
          return json(res, 400, { ok: false, err: `奶酪不够：需要 ${params.need} 块，你现在 ${p.cheese || 0} 块` });
        }
        p.cheese -= params.need;
        p.escapeUntil = now() + params.duration;
        p.escapeNextAt = now() + 800;
        p.escapeJumps = 1;
        p.escapeHops = params.hops;
        p.escapeGraceUntil = now() + params.duration + 30000;
        p.ghostUntil = Math.max(p.ghostUntil || 0, now() + 2000);
        p.skillReadyAt = now() + params.duration + params.cd;
        p.skillUses = (p.skillUses || 0) + 1;
        const jumped = escapeHop(room, p);
        room.dirty = true;
        broadcast(room);
        return json(res, 200, {
          ok: true, type: 'escape', cd: Math.round(params.cd / 1000), duration: Math.round(params.duration / 1000),
          need: params.need, hops: params.hops, jumped, cheeseLeft: p.cheese
        });
      }
      return json(res, 400, { ok: false, err: '这个角色没有技能' });
    }
    case '/api/useitem': {
      if (!needRoom()) return;
      const p = room.players.get(b.id);
      if (!p) return json(res, 404, { ok: false, err: '玩家不存在' });
      if (p.spectator) return json(res, 400, { ok: false, err: '你已进入观战，不能再使用道具' });
      if (p.reviving) return json(res, 400, { ok: false, err: '复活中不能使用道具' });
      const it = (p.inv || []).find((x) => x.id === b.itemId);
      if (!it) return json(res, 400, { ok: false, err: '口袋里没有这个道具' });
      const def = ITEMS[it.t];
      if (!def || !def.roles.includes(p.role)) return json(res, 400, { ok: false, err: '这个道具不能给你用' });
      const itemStage = it.stage || itemStageFor(room, now());
      if (it.t === 'life' && lifeDisabled(room)) return json(res, 400, { ok: false, err: '狂暴终局额外生命值失效' });
      if (it.t === 'life' && !lifeStageAllowed(room, p, itemStage)) return json(res, 400, { ok: false, err: '这个阶段已经拾取过额外生命，或已满 2 条' });
      if (it.t === 'cloak' && (p.cloakUses || 0) >= cloakMaxFor(room, p)) return json(res, 400, { ok: false, err: `${p.role === 'cat' ? '每只猫' : '每只鼠'}最多使用 ${cloakMaxFor(room, p)} 次隐身` });
      // 同种道具效果还在生效时，不能再次使用第二个，避免把道具白白消耗掉。
      if (it.t === 'cloak' && (p.ghostUntil || 0) > now()) {
        return json(res, 400, { ok: false, err: `隐身效果还在生效（剩 ${Math.ceil(((p.ghostUntil || 0) - now()) / 1000)} 秒），不能重复使用隐身` });
      }
      if (it.t === 'hunt' && (p.huntUntil || 0) > now()) {
        return json(res, 400, { ok: false, err: `狩猎本能还在生效（剩 ${Math.ceil(((p.huntUntil || 0) - now()) / 1000)} 秒），不能重复使用狩猎` });
      }
      p.inv = p.inv.filter((x) => x.id !== it.id);
      const rec = (room.items || []).find((x) => x.id === it.id);
      if (rec) {
        rec.usedBy = p.id;
        rec.usedAt = now();
        rec.useLat = p.lat == null ? null : p.lat;
        rec.useLng = p.lng == null ? null : p.lng;
        rec.useAcc = p.acc == null ? null : Math.round(p.acc);
        rec.useNearDist = nearestOpponentDist(room, p);
      }
      p.itemsUsed = (p.itemsUsed || 0) + 1;
      if (it.t === 'cloak') {
        p.ghostUntil = now() + itemDurationMs(room, 'cloak', itemStage, p.role);
        p.cloakUses = (p.cloakUses || 0) + 1;
        // 用掉后按 90 秒重新计时；达到次数上限则不再补隐身。
        if ((p.cloakUses || 0) < cloakMaxFor(room, p)) p.nextPrivateItemAt = now() + 90000;
        else p.nextPrivateItemAt = Math.max(p.nextPrivateItemAt || 0, now() + 90000);
      }
      if (it.t === 'hunt') p.huntUntil = now() + itemDurationMs(room, 'hunt', itemStage, p.role);
      if (it.t === 'life') {
        p.lives = Math.min(2, (p.lives || 0) + 1);
        p.lifePicked = true;
        if (itemStage === 'early') p.lifeEarlyPicked = true; else p.lifeLatePicked = true;
      }
      room.dirty = true;
      broadcast(room);
      return json(res, 200, { ok: true, type: it.t, left: p.inv.length, lives: p.lives || 0 });
    }
    case '/api/locwarn': {
      if (!needRoom()) return;
      const p = room.players.get(b.id);
      if (!p) return json(res, 404, { ok: false, err: '玩家不存在' });
      if (room.phase !== 'run' && room.phase !== 'hide') return json(res, 200, { ok: true, ignored: true });
      const kind = String(b.kind || 'permission');
      if (kind !== 'permission') return json(res, 400, { ok: false, err: '未知提醒类型' });
      const n = warnPlayer(room, p, '反复关闭定位权限');
      broadcast(room);
      return json(res, 200, { ok: true, warnings: n });
    }
    case '/api/notices/clear': {
      if (!needRoom()) return;
      if (b.id !== room.hostId) return json(res, 403, { ok: false, err: '只有房主能清空提醒' });
      room.notices = [];
      room.dirty = true;
      broadcast(room);
      return json(res, 200, { ok: true });
    }
    case '/api/start': {
      if (!needRoom()) return;
      if (b.id !== room.hostId) return json(res, 403, { ok: false, err: '只有房主能开始游戏' });
      // 幂等保护：已经开局后再次点「开始」（手抖双击、弱网重发、两人抢点）绝不能重跑开局流程。
      // 否则会把躲藏/对局计时、道具、油点、抓捕记录全部重置，等于把整局偷偷重开。
      if (room.phase === 'hide' || room.phase === 'run') {
        return json(res, 200, { ok: true, already: true, phase: room.phase, msg: '本局已经开始了' });
      }
      if (room.phase === 'ended') {
        return json(res, 400, { ok: false, err: '本局已结束：请先点“再来一局”回到准备阶段，再开始新的一局' });
      }
      // 开局前只清「双摇杆测试台」的残留标记，绝不能删人机：
      // 人机是房主/管理员特意加来参战的，删掉后只剩房主一个人，会永远开不了局。
      // 需要移除的只有双摇杆测试里那两个被操控的假角色（有 testCtl、又不是房主本人也不是人机）。
      if (room.testDual || room.testCatId || room.testMouseId
          || [...room.players.values()].some((p) => p.testCtl)) {
        room.testDual = false;
        room.testCatId = '';
        room.testMouseId = '';
        for (const [pid, pl] of [...room.players.entries()]) {
          const wasTestCtl = !!pl.testCtl;
          pl.testCtl = '';
          if (pl.testBot) continue;                 // 人机留着打这一局
          if (pid === room.hostId) continue;        // 房主自己的 testCtl 只是单人测试标记
          if (wasTestCtl) room.players.delete(pid); // 双摇杆的假分身不是参战者，真人一律保留
        }
        room._rowCache = null;
      }
      const activePlayers = [...room.players.values()].filter((p) => !p.spectator);
      if (activePlayers.length < 2) return json(res, 400, { ok: false, err: '至少 2 名参战玩家才能开始（观战者不占人数）' });
      const badNames = activePlayers.filter((p) => isPlaceholderName(p.name)).map((p) => p.name);
      if (badNames.length) return json(res, 400, { ok: false, err: '这些人还没改真实姓名：' + badNames.slice(0, 5).join('、') + '，请他们改好再开局' });
      const totalPlayers = activePlayers.length;
      const hasPending = activePlayers.some((p) => p.role === 'pending');
      const explicitCats = countRole(room, 'cat');
      // 房主设置的猫数量：> 5（猫角色种类数）表示本局允许同种猫多只
      const catSetting = Math.max(0, Math.round(Number(b.catsCount != null ? b.catsCount : room.catsCount) || 0));
      let cats;
      if (!hasPending && explicitCats > 0 && totalPlayers - explicitCats > 0) {
        // 管理员已经逐个指定过猫，且至少留了 1 只鼠：保留这些猫，其他人全是鼠
        cats = explicitCats;
      } else {
        const catN = b.catsCount == null ? room.catsCount : Math.max(0, Math.min(MAX_PLAYERS, Number(b.catsCount) || 0));
        const planCats = explicitCats > 0 ? explicitCats : catN;
        if (planCats < 1) return json(res, 400, { ok: false, err: '至少要有 1 只猫才能开局：请先在成员旁点“猫”，或把猫数量设为 1 以上' });
        if (planCats > totalPlayers - 1) return json(res, 400, { ok: false, err: '至少要有 1 只鼠才能开局：猫不能占满全场' });
        const a = assignRoles(room, planCats, room.miceCount);
        cats = a.cats;
      }
      if (cats < 1) return json(res, 400, { ok: false, err: '至少要有 1 只猫才能开局：请先指定猫或设置猫数量' });
      if (totalPlayers - cats < 1) return json(res, 400, { ok: false, err: '至少要有 1 只鼠才能开局：猫不能占满全场' });
      if (cats > ROLES.CAT_ROLES.length) return json(res, 400, { ok: false, err: `猫最多 ${ROLES.CAT_ROLES.length} 只：每种猫只有 1 个` });
      ensureAllRoles(room);
      // 以 ensureAllRoles 实际结算后的猫数为准：角色池满时它可能把猫降成鼠，
      // 不能继续沿用分配前的计划值，否则 HUD 会显示 5 猫、实际只有 4 猫。
      cats = activeRole(room, 'cat');
      if (cats < 1) return json(res, 400, { ok: false, err: '没有可用的猫角色，请重新指定猫' });
      if (totalPlayers - cats < 1) return json(res, 400, { ok: false, err: '至少要有 1 只鼠才能开局：猫不能占满全场' });
      // 猫数量设置 > 5（角色种类数）时视为“故意多开同种猫”，此时不再校验角色唯一性
      const dupOk = catSetting > ROLES.CAT_ROLES.length || cats > ROLES.CAT_ROLES.length;
      const catCodes = [...room.players.values()]
        .filter((p) => !p.spectator && p.role === 'cat')
        .map((p) => roleCode(p));
      const dupCodes = catCodes.filter((c, i) => c && catCodes.indexOf(c) !== i);
      if (dupCodes.length && !dupOk) {
        return json(res, 400, {
          ok: false,
          err: `猫角色重复：${[...new Set(dupCodes)].join('、')}。5 只猫必须分别是分身/梦魇/破坏/陷阱/激光，不能重复。`
        });
      }
      room.catsCount = cats;
      // 设置的猫数量保留下来：> 5 时本局允许同种猫，不会因为实际猫数变化又收回这个放宽
      room.catTarget = Math.max(catSetting || 0, cats);
      room.miceCount = Math.max(0, activePlayers.length - cats);
      room.durationMin = Math.max(5, Math.min(240, Number(b.durationMin) || room.durationMin));
      const hideN = Number(b.hideSec);
      room.hideSec = isFinite(hideN) ? Math.max(0, Math.min(900, hideN)) : room.hideSec;
      room.radius = Math.max(60, Math.min(2000, Number(b.radius) || room.radius));
      const cr = Number(b.catchRadius);
      room.catchRadius = isFinite(cr) ? Math.max(5, Math.min(60, cr)) : room.catchRadius;
      const oc = Number(b.oilCount);
      room.oilCountSetting = isFinite(oc) ? Math.max(0, Math.min(24, Math.round(oc))) : (room.oilCountSetting || 0);
      const ot = Number(b.oilTime);
      room.oilSeconds = isFinite(ot) ? Math.max(0, Math.min(12000, Math.round(ot))) : (room.oilSeconds || 0);
      const og = Number(b.oilThreshold);
      room.oilFinalThresholdSetting = isFinite(og) ? Math.max(0, Math.min(24, Math.round(og))) : (room.oilFinalThresholdSetting || 0);
      applyItemConfig(room, b);
      const host = room.players.get(room.hostId);
      if (host && host.lat != null) room.center = { lat: host.lat, lng: host.lng };
      else if (b.center && num(b.center.lat, -90, 90) != null) room.center = { lat: Number(b.center.lat), lng: Number(b.center.lng) };
      if (!room.center) { const c = areaCenterWgs(); room.center = { lat: c.lat, lng: c.lng }; }  // 未定位时用自绘范围的中心，保证开局道具有刷新中心
      room.phase = 'hide';
      room.oilStartedAt = 0;   // 准备逃跑阶段严禁偷黄油，倒计时结束后才赋值
      room.testMode = false; room.testRole = null; room.testDual = false;
      room.testCatId = ''; room.testMouseId = '';   // 正式局不再有测试台/定向测试角色
      room.winReason = ''; room.prizePool = 0;
      room.roundStartedAt = now();
      room.hideEndsAt = now() + room.hideSec * 1000;
      room.pot = 0;
      room.captures = [];
      room.escapes = [];
      room.clones = []; room.cloneCaptures = [];
      room.traps = []; room.lasers = []; room.decoys = []; room.vision = null;
      room.notices = [];
      room.players.forEach((p) => {
        p.captures = 0; p.catchReadyAt = 0; p.killedBy = null; p.capturedAt = null;
        p.ghostUntil = 0; p.huntUntil = 0;
        p.lives = p.role === 'mouse' ? livesForRole(room, roleCode(p)) : 0;
        p.reviving = false; p.reviveStartedAt = 0; p.lifePicked = false; p.lifeEarlyPicked = false; p.lifeLatePicked = false; p.earlyHuntPicked = false; p.earlySpecialRolled = false; p.earlyHuntEligible = false; p.earlyLifeEligible = false; p.cloakUses = 0; p.skillReadyAt = 0; p.escapeGraceUntil = 0;
        p.escapeHops = 0; p.cloneCaughtCount = 0;
        p.nightEarlyUsed = 0; p.nightLateUsed = 0; p.maoUsed = 0; p.maoChannel = null;
        p.laserHitCount = 0; p.laserMarked = 0; p.shelterUsed = 0; p.skillUses = 0;
        const hostSpectator = p.id === room.hostId && !!p.spectator;
        p.spectator = hostSpectator;
        p.outAt = hostSpectator ? now() : 0;
        p.outBy = hostSpectator ? '房主观战' : null;
        if (hostSpectator) p.role = 'pending';
        p.guest = hostSpectator;
        p.deathLat = null; p.deathLng = null; p.deathByLat = null; p.deathByLng = null; p.deathDist = null; p.deathBy = null;
        p.caught = []; p.inv = []; p.warnings = 0; p.lastWarnAt = 0; p.lastWarnReason = null; p.reconnectCheck = false;
        p.escapes = 0; p.lifeSaves = 0; p.huntCaptures = 0; p.itemsPicked = 0; p.itemsUsed = 0;
        p.itemStageGranted = ''; p.privateItemId = null; p.nextPrivateItemAt = 0;
        p.prize = p.spectator ? 0 : room.prize;   // 观战房主不分钱
        p.bonus = 0;            // 隐藏奖金不进入公共奖池，重新开局清零
        // 准备阶段（“鼠先躲”倒计时）猫的出发圈：以开局瞬间猫的位置为圆心，没定位就用房间中心
        if (p.role === 'cat' && !p.spectator) {
          const src = (p.lat != null ? p : (room.center || null));
          p.holdLat = src && src.lat != null ? Number(src.lat) : null;
          p.holdLng = src && src.lng != null ? Number(src.lng) : null;
        } else {
          p.holdLat = null; p.holdLng = null;
        }
        p.holdWarn = 0; p.holdWarnAt = 0;
      });
      prepareCheese(room);
      prepareOil(room);
      // 0 秒躲藏房（以及管理员测试/演示房）必须立刻进入 run，否则油点已经刷出但
      // oilStartedAt 还是 0，前端会认为“还不能偷黄油”，靠近黄油也不弹偷油面板。
      if (room.hideSec <= 0) beginRunPhase(room, now());
      if (room.hiddenBonus && room.hiddenBonus.remaining <= 0) room.hiddenBonus = null;
      room.items = []; room.itemSeq = 0; room.lifeSpawned = false; room.lifeSpawnedStage = ''; room.lifeTaken = false;
      room.itemStage = 'early'; room.lastStageItemAt = now(); room.lifeCutoffNotified = false;
      ensureStageItems(room, 'early', now());
      if (process.env.ITEM_DEBUG) console.log('[ITEM-STAGE] early', room.items.length, room.items.map(i=>i.type+':'+i.ownerName).join('|'));
      pushSystem(room, `🎬 开局：${cats} 只猫 / ${activePlayers.length - cats} 只鼠，鼠先躲 ${Math.round(room.hideSec / 60)} 分钟，抓捕半径 ${room.catchRadius}m`);
      pushSystem(room, `🎁 道具按个人刷新：大约每 60 秒刷 1 个，不会一次刷 3 个，同一位玩家的道具之间保持距离。前期主要刷隐身斗篷；正式阶段最后 60% 切中后期，猫主要刷狩猎本能、鼠主要刷额外生命，中后期也都会继续刷隐身。地图同种道具每位玩家最多显示 3 个`);
      broadcast(room);
      return json(res, 200, { ok: true });
    }
    case '/api/boundary': {
      if (!needRoom()) return;
      const isHost = b.id && b.id === room.hostId;
      const isAdmin = b.adminToken && adminTokenValid(b.adminToken);
      if (!isHost && !isAdmin) return json(res, 403, { ok: false, err: '只有房主或管理员能圈定边界' });
      if (room.phase !== 'lobby') return json(res, 400, { ok: false, err: '只有开局前能修改活动范围' });
      const pts = b.points;
      if (!validBoundaryPoints(pts)) {
        return json(res, 400, { ok: false, err: '边界无效：至少 3 个点、最多 120 个点，面积 0.02–50 平方公里，单边不超过 12 公里' });
      }
      const clean = pts.map((p) => [Math.round(Number(p[0]) * 1e6) / 1e6, Math.round(Number(p[1]) * 1e6) / 1e6]);
      // 自绘范围就是这一局的唯一范围，同时写进 data/area.json 作为下次开房的默认值
      saveAreaConfig({ boundary: clean, spots: spotsGrid(clean, 0) });
      room.boundary = clean;
      // 其他还在大厅的房间也同步管理员圈定的全局边界；已开局房间不改，避免半途移动油点
      rooms.forEach((r) => { if (r !== room && r.phase === 'lobby') r.boundary = clean; });
      pushSystem(room, `📐 房主重新圈定了活动范围：${clean.length} 个边界点`);
      room.dirty = true;
      broadcast(room);
      return json(res, 200, {
        ok: true, boundary: clean,
        area: Math.round(polygonAreaM2(clean)),
        message: '活动范围已保存，开局后油点/道具/出界提示都会按新边界计算'
      });
    }
    /* 一键生成范围：以房主当前站的位置为中心，直接生成方形范围并保存 */
    case '/api/area/auto': {
      if (!needRoom()) return;
      const isHost = b.id && b.id === room.hostId;
      const isAdmin = b.adminToken && adminTokenValid(b.adminToken);
      if (!isHost && !isAdmin) return json(res, 403, { ok: false, err: '只有房主或管理员能设置活动范围' });
      if (room.phase !== 'lobby') return json(res, 400, { ok: false, err: '只有开局前能修改活动范围' });
      const lat = num(b.lat, -85, 85), lng = num(b.lng, -180, 180);
      if (lat == null || lng == null) return json(res, 400, { ok: false, err: '还没拿到你的位置，请先允许定位' });
      const size = Math.max(100, Math.min(3000, Number(b.size) || 400));
      const made = setAreaByCenter(lat, lng, size);
      room.boundary = made.boundary;
      rooms.forEach((r) => { if (r !== room && r.phase === 'lobby') r.boundary = made.boundary; });
      pushSystem(room, `📐 以房主位置为中心生成了 ${size}×${size} 米的活动范围`);
      room.dirty = true;
      broadcast(room);
      return json(res, 200, {
        ok: true, boundary: made.boundary, size,
        area: Math.round(polygonAreaM2(made.boundary)),
        message: `活动范围已按“以我为中心 ${size} 米”生成并保存`
      });
    }
    case '/api/oil-points': {
      if (!needRoom()) return;
      const isHost = b.id && b.id === room.hostId;
      const isAdmin = b.adminToken && adminTokenValid(b.adminToken);
      if (!isHost && !isAdmin) return json(res, 403, { ok: false, err: '只有房主或管理员能设置黄油位置' });
      if (room.phase !== 'lobby') return json(res, 400, { ok: false, err: '只有开局前能设置黄油位置' });
      const check = normalizeOilPositions(room, b.points || []);
      if (check.err) return json(res, 400, { ok: false, err: check.err });
      room.oilPositions = check.pts;
      room.dirty = true;
      broadcast(room);
      return json(res, 200, {
        ok: true, points: check.pts, count: check.pts.length,
        message: check.pts.length ? `已保存 ${check.pts.length} 个黄油位置；开局不足的数量会自动补点` : '已清空自定义位置，开局自动铺点'
      });
    }
    case '/api/settings': {
      if (!needRoom()) return;
      if (b.id !== room.hostId) return json(res, 403, { ok: false, err: '只有房主能修改' });
      if (room.phase !== 'lobby') return json(res, 400, { ok: false, err: '开局后不能改设置' });
      if (b.catsCount != null) {
        room.catsCount = Math.max(0, Math.min(MAX_PLAYERS - 1, Number(b.catsCount) || 0));
        // catTarget 记住房主真正想要的猫数量：> 5 就放开“每种猫只能 1 只”，
        // 之后有人选猫把 catsCount 覆盖成实际猫数，也不会把这个设置弄丢。
        room.catTarget = room.catsCount;
        // 管理员把猫设为 0：立即把原来指定的猫全部放回鼠，避免“0 只猫仍有人是猫”
        if (room.catsCount === 0) {
          room.players.forEach((p) => {
            if (p.role === 'cat') { p.role = 'mouse'; p.emoji = roleEmoji('mouse'); }
          });
        }
      }
      if (b.miceCount != null) room.miceCount = Math.max(1, Math.min(MAX_PLAYERS - 1, Number(b.miceCount) || 32));
      if (b.catsCount != null || b.miceCount != null) {
        const total = room.catsCount + room.miceCount;
        if (total > MAX_PLAYERS) room.miceCount = Math.max(0, MAX_PLAYERS - room.catsCount);
      }
      if (b.prize != null) {
        room.prize = Math.max(3, Math.min(5000, Math.round(Number(b.prize) || 3)));
        room.players.forEach((p) => { p.prize = room.prize; });
      }
      if (b.durationMin != null) room.durationMin = Math.max(5, Math.min(240, Number(b.durationMin) || 90));
      if (b.hideSec != null) { const n = Number(b.hideSec); if (isFinite(n)) room.hideSec = Math.max(0, Math.min(900, n)); }
      if (b.radius != null) room.radius = Math.max(60, Math.min(2000, Number(b.radius) || 300));
      if (b.catchRadius != null) { const n = Number(b.catchRadius); if (isFinite(n)) room.catchRadius = Math.max(5, Math.min(60, n)); }
      if (b.oilCount != null) { const n = Number(b.oilCount); if (isFinite(n)) room.oilCountSetting = Math.max(0, Math.min(24, Math.round(n))); }
      if (b.oilTime != null) { const n = Number(b.oilTime); if (isFinite(n)) room.oilSeconds = Math.max(0, Math.min(12000, Math.round(n))); }
      if (b.oilThreshold != null) { const n = Number(b.oilThreshold); if (isFinite(n)) room.oilFinalThresholdSetting = Math.max(0, Math.min(24, Math.round(n))); }
      if (b.mouseCloakUses != null || b.mouseCloakSeconds != null || b.catCloakSeconds != null || b.catHuntSeconds != null || b.itemIntervalSec != null
        || b.itemGapM != null || b.itemCloakM != null || b.itemHuntM != null || b.itemLifeM != null) {
        applyItemConfig(room, b);
      }
      room.dirty = true;
      broadcast(room);
      return json(res, 200, { ok: true });
    }
    case '/api/assign': {
      if (!needRoom()) return;
      if (b.id !== room.hostId) return json(res, 403, { ok: false, err: '只有房主能分配' });
      if (room.phase !== 'lobby') return json(res, 400, { ok: false, err: '开局后不能再分配' });
      assignRoles(room, room.catsCount, room.miceCount);
      // assignRoles 只分阵营；这里立刻补上具体角色，房主在准备阶段就能看到真实角色卡
      ensureAllRoles(room);
      const actual = { cats: activeRole(room, 'cat'), mice: activeRole(room, 'mouse') };
      pushSystem(room, `🎲 已随机分配：${actual.cats} 只猫 / ${actual.mice} 只鼠`);
      broadcast(room);
      return json(res, 200, { ok: true, cats: actual.cats });
    }
    case '/api/role': {
      if (!needRoom()) return;
      if (b.id !== room.hostId) return json(res, 403, { ok: false, err: '只有房主能改角色' });
      const t = room.players.get(b.target);
      if (!t) return json(res, 404, { ok: false, err: '玩家不存在' });
      if (room.phase !== 'lobby') return json(res, 400, { ok: false, err: '开局后只能靠抓' });
      t.role = b.role === 'cat' ? 'cat' : b.role === 'mouse' ? 'mouse' : 'pending';
      t.emoji = roleEmoji(t.role);
      syncRoleRc(t);
      if (t.role === 'cat' || t.role === 'mouse') room.rolesAssigned = true;
      room.catsCount = countRole(room, 'cat');
      room._rowCache = null;
      pushSystem(room, `🎯 ${t.name} 被指定为${t.role === 'cat' ? '猫' : t.role === 'mouse' ? '鼠' : '待定'}`);
      broadcast(room);
      return json(res, 200, { ok: true });
    }
    case '/api/guest': {
      if (!needRoom()) return;
      if (b.id !== room.hostId) return json(res, 403, { ok: false, err: '只有房主能设置嘉宾' });
      if (!b.target) return json(res, 400, { ok: false, err: '缺少玩家' });
      if (b.target === room.hostId) return json(res, 400, { ok: false, err: '房主自己不能设为嘉宾' });
      if (room.phase === 'ended') return json(res, 400, { ok: false, err: '本局已结束，不能改嘉宾' });
      const t = room.players.get(b.target);
      if (!t) return json(res, 404, { ok: false, err: '玩家已不在房间' });
      t.guest = !!b.guest;
      pushSystem(room, t.guest ? `🎟️ ${t.name} 已设为嘉宾，入场费 ¥${room.prize} 照常计入奖池，本局不参与分钱` : `🎟️ ${t.name} 已取消嘉宾，重新参与分钱`);
      broadcast(room);
      return json(res, 200, { ok: true, guest: t.guest });
    }
    case '/api/leave': {
      if (!room) return json(res, 200, { ok: true });
      const p = room.players.get(b.id);
      if (!p) return json(res, 200, { ok: true });
      if (p.id === room.hostId) {
        // 房主主动退出：立即关房，避免其他人一直卡在等待/对局里
        closeRoom(room, 'host', '🚪 房主已退出，房间自动关闭');
        return json(res, 200, { ok: true, closed: true });
      }
      if (p.spectator) {
        room.players.delete(p.id);
        room._rowCache = null;
        pushSystem(room, `🚪 ${p.name} 离开观战`);
        broadcast(room);
        return json(res, 200, { ok: true, closed: false, spectator: true });
      }
      if (room.phase === 'hide' || room.phase === 'run') {
        return json(res, 400, { ok: false, err: '游戏进行中不能退出房间；被抓后会自动进入观战，等本局结束再退出。' });
      }
      if ((p.prize || 0) > 0) {
        room.pot = (room.pot || 0) + (p.prize || 0);
        p.prize = 0;
      }
      room.players.delete(p.id);
      room._rowCache = null;
      room.catsCount = countRole(room, 'cat');
      room.miceCount = Math.max(1, countRole(room, 'mouse') || room.miceCount);
      pushSystem(room, `🚪 ${p.name} 退出了房间，入场费留在奖池`);
      broadcast(room);
      return json(res, 200, { ok: true, closed: false });
    }
    case '/api/kick': {
      if (!needRoom()) return;
      if (b.id !== room.hostId) return json(res, 403, { ok: false, err: '只有房主能踢人' });
      if (!b.target) return json(res, 400, { ok: false, err: '缺少要移出的玩家' });
      if (b.target === room.hostId) return json(res, 400, { ok: false, err: '不能移出房主自己' });
      const t = room.players.get(b.target);
      if (!t) return json(res, 404, { ok: false, err: '玩家已不在房间' });
      // 对局中踢掉场上最后一只猫，会变成“没有猫可以抓”的死局：这种局面必须拦住。
      if ((room.phase === 'hide' || room.phase === 'run') && t.role === 'cat') {
        const catsLeft = [...room.players.values()].filter((x) => x.id !== t.id && x.role === 'cat' && !x.spectator).length;
        if (catsLeft < 1) return json(res, 400, { ok: false, err: '场上至少要留 1 只猫，不能在对局中移出最后一只猫（可先结束本局）' });
      }
      // 被踢者已交的奖金回到奖池，不能让这笔钱凭空消失
      if ((t.prize || 0) > 0) {
        room.pot = (room.pot || 0) + (t.prize || 0);
        t.prize = 0;
      }
      t.oilAuto = false; t.oilHolding = false; t.oilHoldUntil = 0; t.oilPointId = null;
      room.players.delete(b.target);
      room._rowCache = null;
      room.catsCount = countRole(room, 'cat');
      room.miceCount = Math.max(1, countRole(room, 'mouse') || room.miceCount);
      pushSystem(room, `👋 ${t.name} 被房主移出房间`);
      if ((room.phase === 'run' || room.phase === 'hide') && activeMice(room) === 0 && activeRole(room, 'cat') > 0) {
        endGame(room, 'cat', 'all-caught');
      } else {
        broadcast(room);
      }
      return json(res, 200, { ok: true });
    }
    case '/api/end': {
      if (!needRoom()) return;
      if (b.id !== room.hostId) return json(res, 403, { ok: false, err: '只有房主能结束' });
      const result = endWinnerFor(room);
      endGame(room, result.winner, result.reason);
      return json(res, 200, { ok: true });
    }
    case '/api/reset': {
      if (!needRoom()) return;
      if (b.id !== room.hostId) return json(res, 403, { ok: false, err: '只有房主能重开' });
      room.phase = 'lobby';
      clearTestRoomState(room);          // 重开必须清掉测试台标记，否则下次开正式局房主还是双角色界面
      room.roundStartedAt = 0;
      room.winner = null; room.winReason = ''; room.prizePool = 0;
      room.endedAt = 0;
      room.closedAt = 0; room.closedBy = ''; room.allowLateJoin = true;
      room.hideEndsAt = 0;
      room.endAt = 0;
      room.items = []; room.itemSeq = 0; room.lifeSpawned = false; room.lifeSpawnedStage = ''; room.lifeTaken = false;
      room.lifeCutoffNotified = false;
      room.escapes = []; room.clones = []; room.cloneCaptures = []; room.broadcast = null; room.broadcastSeq = 0;
      room.oilPoints = []; room.oilTotal = 0; room.oilStolen = 0;
      // 上一局的鼠夹/激光/假分身不属于新一局：虽然 /api/start 也会清，但大厅阶段会先把它们渲染到地图上，
      // 重开后如果不立刻清，玩家会在大厅看到上一局遗留的夹子和激光残留。
      room.traps = []; room.lasers = []; room.decoys = []; room.vision = null;
      room.players.forEach((p) => {
        // 阵营跟着上一局的角色卡恢复：20 人房每局都让房主重新点一遍“猫/鼠”不现实。
        // 选了随机卡或没选过的人保持待定，房主仍可随时改；比赛前也能在各自阵营内换角色。
        const restored = p.spectator ? '' : roleFaction(p.rc);
        p.role = (restored === 'cat' || restored === 'mouse') ? restored : 'pending';
        // 上一局被抓出局的人会留在观战状态，重开后必须放回大厅，否则下一局既不能选角色、也不占人数。
        // 房主主动选的观战（volunteerSpec）要保留，不能因为 outAt 有值就把他拉回场上。
        if (p.spectator && p.outAt && !p.volunteerSpec) {
          p.spectator = false;
          p.outAt = 0; p.outBy = ''; p.outReason = '';
          p.killedBy = null; p.capturedAt = null;
        }
        p.captures = 0;
        p.killedBy = null;
        p.capturedAt = null;
        p.ghostUntil = 0; p.huntUntil = 0; p.lives = 0; p.reviving = false; p.reviveStartedAt = 0; p.lifePicked = false; p.lifeEarlyPicked = false; p.lifeLatePicked = false; p.earlyHuntPicked = false; p.earlySpecialRolled = false; p.earlyHuntEligible = false; p.earlyLifeEligible = false; p.cloakUses = 0; p.skillReadyAt = 0;
        p.prize = p.spectator ? 0 : room.prize;   // 观战者不交入场费，重开后也不能凭空多出一份奖金
        p.bonus = 0;
        p.escapes = 0; p.lifeSaves = 0; p.huntCaptures = 0; p.itemsPicked = 0; p.itemsUsed = 0;
        p.itemStageGranted = ''; p.privateItemId = null; p.nextPrivateItemAt = 0;
        p.cheese = 0; p.cheeseEaten = 0; p.cheeseLost = 0; p.cheeses = [];
        p.skillReadyAt = 0; p.skillUses = 0; p.cloneHits = 0;
        p.escapeUntil = 0; p.escapeNextAt = 0; p.escapeJumps = 0; p.escapeHops = 0; p.escapeGraceUntil = 0; p.cloneCaughtCount = 0;
        p.nightEarlyUsed = 0; p.nightLateUsed = 0; p.maoUsed = 0; p.maoChannel = null; p.laserHitCount = 0; p.laserMarked = 0; p.shelterUsed = 0;
        p.oilStolen = 0; p.oilLastStealAt = 0; p.oilScore = 0; p.oilAuto = false; p.oilHolding = false; p.oilHoldUntil = 0; p.oilPointId = null;
        // 这些状态都是一局内限时生效的，重开后必须归零，否则下一局开局就带着上一局的护盾/禁抓/被标记。
        p.shieldUntil = 0; p.denyUntil = 0; p.markedUntil = 0;
        p.laserAiming = false; p.laserAimUntil = 0; p.laserAlertUntil = 0; p.maoCasting = 0;
        p.trapCount = 0; p.laserShots = 0; p.decoyCount = 0;
        p.holdLat = null; p.holdLng = null;
        p.holdWarn = 0; p.holdWarnAt = 0;
      });
      room.hiddenBonus = null;
      // 恢复出来的阵营要重新登记，否则前端会一直显示“等待房主分配阵营”，角色卡全都点不动。
      room.rolesAssigned = [...room.players.values()].some((p) => !p.spectator && (p.role === 'cat' || p.role === 'mouse'));
      room._rowCache = null;
      pushSystem(room, '🔁 房主重开，所有人回到大厅（保留上局阵营，可在各自阵营内换角色）');
      broadcast(room);
      return json(res, 200, { ok: true });
    }
    case '/api/extend': {
      if (!needRoom()) return;
      if (b.id !== room.hostId) return json(res, 403, { ok: false, err: '只有房主能加时' });
      if (room.phase !== 'run') return json(res, 400, { ok: false, err: '现在不是游戏中' });
      const wantMinutes = Math.round(Number(b.minutes));
      if (!Number.isFinite(wantMinutes) || wantMinutes < 1 || wantMinutes > 240) {
        return json(res, 400, { ok: false, err: '加时时长请填 1–240 分钟' });
      }
      const minutes = wantMinutes;
      room.endAt += minutes * 60000;
      pushSystem(room, `⏱ 房主加时 ${minutes} 分钟`);
      broadcast(room);
      return json(res, 200, { ok: true });
    }
    case '/api/say': {
      if (!needRoom()) return;
      const p = room.players.get(b.id);
      if (!p) return json(res, 404, { ok: false, err: '玩家不存在' });
      const text = String(b.text || '').replace(/[<>]/g, '').trim().slice(0, 40);
      if (!text) return json(res, 400, { ok: false, err: '内容为空' });
      p.lastSeen = now();
      room.chat.push({ id: p.id, n: p.name, e: p.emoji, text, t: now() });
      if (room.chat.length > 80) room.chat.splice(0, room.chat.length - 80);
      room.dirty = true;
      broadcast(room);
      return json(res, 200, { ok: true });
    }
    case '/api/heartbeat': {
      if (!needRoom()) return;
      const p = room.players.get(b.id);
      if (p) { p.lastSeen = now(); p.offline = false; }
      return json(res, 200, { ok: true });
    }
    default:
      return json(res, 404, { ok: false, err: '接口不存在' });
  }
}

function serverPort() { return USE_TLS && fs.existsSync(path.join(CERT_DIR, 'server.crt')) ? PORT : 3000; }

function handler(req, res) {
  try {
    return handleRequest(req, res);
  } catch (err) {
    console.error('[handler]', err && (err.stack || err.message || err));
    try {
      if (!res.headersSent) json(res, 500, { ok: false, err: '服务器暂时处理失败，请稍后重试' });
      else res.end();
    } catch (e) {}
  }
}
function handleRequest(req, res) {
  const u = new URL(req.url, 'http://x');
  const pathname = u.pathname;

  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Access-Control-Allow-Methods': 'GET,POST,OPTIONS'
    });
    return res.end();
  }

  if (pathname === '/api/stream') {
    const room = getRoom(u.searchParams.get('room'));
    const id = u.searchParams.get('id');
    if (!room) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('房间号不存在'); }
    if (room.closedAt && room.closedBy !== 'game-end') {
      res.writeHead(410, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('房间已关闭');
    }
    if (!room.players.has(id)) { res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('你不在这个房间'); }
    const streamAdminWatch = !!u.searchParams.get('adminToken')
      && adminTokenValid(u.searchParams.get('adminToken'))
      && (!!u.searchParams.get('viewId') || u.searchParams.get('view') === 'spectator');
    const useGzip = process.env.SSE_GZIP === '1'
      && /\bgzip\b/.test(req.headers['accept-encoding'] || '');
    const headers = {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      'Connection': 'keep-alive',
      'X-Accel-Buffering': 'no',
      'Access-Control-Allow-Origin': '*'
    };
    if (useGzip) headers['Content-Encoding'] = 'gzip';
    res.writeHead(200, headers);

    let writer;
    if (useGzip) {
      const gz = zlib.createGzip({ level: 1 });
      gz.pipe(res);
      gz.on('error', () => {});
      writer = {
        write: (str) => { try { const ok = gz.write(str); gz.flush(zlib.constants.Z_SYNC_FLUSH); return ok; } catch (e) { return false; } },
        end: () => { try { gz.end(); } catch (e) {} }
      };
    } else {
      writer = {
        write: (str) => { try { return res.write(str); } catch (e) { return false; } },
        end: () => { try { res.end(); } catch (e) {} }
      };
    }

    const client = {
      id, res, view: u.searchParams.get('view') || 'both', viewId: u.searchParams.get('viewId') || '',
      adminObserve: streamAdminWatch && u.searchParams.get('view') !== 'spectator',
      spectator: streamAdminWatch && u.searchParams.get('view') === 'spectator',
      needDrain: false, closed: false,
      write: (str) => {
        if (client.closed) return false;
        const ok = writer.write(str);
        if (ok === false) client.needDrain = true;
        return ok;
      },
      end: () => { client.closed = true; writer.end(); }
    };
    res.on('drain', () => { client.needDrain = false; });
    room.clients.add(client);
    if (!streamAdminWatch) room.players.get(id).lastSeen = now();
    writer.write('retry: 2000\n\n');
    writer.write(`data: ${JSON.stringify(stateFor(room, id, client.view, client.viewId, { adminObserve: client.adminObserve, spectator: client.spectator }))}\n\n`);
    const ka = setInterval(() => writer.write(': ping\n\n'), 15000);
    const cleanup = () => {
      clearInterval(ka);
      client.closed = true;
      room.clients.delete(client);
      writer.end();
    };
    req.on('close', cleanup);
    req.on('error', cleanup);
    res.on('error', cleanup);
    return;
  }

  if (pathname === '/api/health') {
    // 健康统计只看仍在 lobby/hide/run 的活跃房；ended/closed 只留在归档里，
    // 否则管理员会把 15 分钟内未清理的历史房也算成“幽灵房间/人数”。
    const activeRooms = [...rooms.values()].filter((r) => !r.closedAt && r.phase !== 'ended');
    return json(res, 200, {
      ok: true,
      rooms: activeRooms.length,
      archivedRooms: roomArchive.length,
      uptime: Math.round(process.uptime()),
      players: activeRooms.reduce((n, r) => n + r.players.size, 0)
    });
  }

  if (pathname === '/api/info') {
    return json(res, 200, { ok: true, ips: lanIPs(), port: serverPort(), publicUrl: process.env.PUBLIC_URL || '' });
  }

  if (pathname.startsWith('/api/')) {
    Promise.resolve()
      .then(() => api(req, res, pathname))
      .catch((err) => {
        console.error(`[api] ${pathname}`, err && (err.stack || err.message || err));
        if (!res.headersSent) return json(res, 500, { ok: false, err: '服务器暂时处理失败，请稍后重试' });
        try { res.end(); } catch (e) {}
      });
    return;
  }

  return serveStatic(req, res);
}

/* ---------------- 启动 ---------------- */
function lanIPs() {
  const out = [];
  const ifs = os.networkInterfaces();
  Object.keys(ifs).forEach((k) => {
    (ifs[k] || []).forEach((i) => {
      if (i.family === 'IPv4' && !i.internal && i.address && !i.address.startsWith('169.254.')) out.push(i.address);
    });
  });
  const rank = (ip) => (ip.startsWith('192.168.') ? 0 : ip.startsWith('10.') ? 1 : ip.startsWith('172.') ? 2 : 3);
  return out.sort((a, b) => rank(a) - rank(b));
}

process.on('unhandledRejection', (err) => {
  console.error('[unhandledRejection]', err && (err.stack || err.message || err));
});
process.on('uncaughtException', (err) => {
  console.error('[uncaughtException]', err && (err.stack || err.message || err));
});

function start() {
  let server, scheme = 'https';
  if (USE_TLS) {
    try {
      const key = fs.readFileSync(path.join(CERT_DIR, 'server.key'));
      const cert = fs.readFileSync(path.join(CERT_DIR, 'server.crt'));
      server = https.createServer({ key, cert }, handler);
    } catch (e) {
      console.log('⚠️  未找到证书（certs/server.key、server.crt），已退回 http 模式');
      console.log('   http 模式下手机浏览器不会给定位权限，请检查 certs 目录\n');
      scheme = 'http';
      server = http.createServer(handler);
    }
  } else {
    scheme = 'http';
    server = http.createServer(handler);
  }

  const port = USE_TLS && scheme === 'http' ? 3000 : PORT;
  server.keepAliveTimeout = 65000;
  server.headersTimeout = 70000;
  server.requestTimeout = 30000;
  server.on('clientError', (err, socket) => {
    try { socket.end('HTTP/1.1 400 Bad Request\r\n\r\n'); } catch (e) {}
  });
  server.listen(port, '0.0.0.0', () => {
    const ips = lanIPs();
    console.log('');
    console.log('  🐱🐭  猫鼠游戏服务器已启动');
    console.log('  ══════════════════════════════════════');
    if (scheme === 'https') {
      console.log('  手机访问（连同一个 WiFi）：');
      if (ips.length) ips.forEach((ip) => console.log(`    https://${ip}:${port}`));
      else console.log(`    https://<本机IP>:${port}`);
      console.log('');
      console.log('  ⚠️ 首次打开会提示“不安全/证书无效”，点【高级→继续访问】即可，');
      console.log('     必须点继续，否则手机不会授予定位权限。');
    } else {
      console.log('  调试地址（HTTP，只适合调界面）：');
      ips.forEach((ip) => console.log(`    http://${ip}:${port}`));
      console.log('  ⚠️ HTTP 下手机浏览器不会授予定位权限；');
      console.log('     要走真机，请先准备好 certs/ 下的证书再启动；');
      console.log('     若用隧道（cloudflared 等），把隧道打印的 https 地址发给玩家。');
    }
    console.log('');
    console.log('  房主：打开页面 → 创建房间 → 把房间号发群里');
    console.log('  按 Ctrl+C 停止服务');
    console.log('  ══════════════════════════════════════');
    console.log('');
  });
  server.on('error', (e) => {
    if (e.code === 'EADDRINUSE') console.log(`❌ 端口 ${PORT} 被占用，请关掉旧窗口，或用 PORT=3555 node server.js`);
    else console.log('❌ 启动失败：', e.message);
    process.exit(1);
  });
}

if (require.main === module) {
  start();
} else {
  module.exports = {
    createRoom, createTestRoom, prepareOil, tickOil, startOilFinal, startFinalPhase, oilCoopSpeed, oilBarrelAmount, oilBarrelCountFor, oilThresholdFor, finalRageMs,
    oilKingSlowMul, chooseRole, ensureAllRoles, roleCatalog,
    endGame, settleByScore, scorePlayers, stateFor, rooms, now, lakeDist, riskFor, spotsGrid, spawnClone, cloneTick, updateItemStage,
    oilGoalDone, endWinnerFor,
    spawnPrivateItem, pickPrivateType, pickLifeSpawnPoint, relocateStalePrivateItems,
    mouseCloakMax, itemDurationMs, applyItemConfig, applyOilSecondsSetting, applyAdminGameConfig,
    pointSafeForItems, oilPointBlocked, inCampus, escapeHop,
    constants: { OIL_OPEN_RATIO, OIL_FINAL_MS }
  };
}
