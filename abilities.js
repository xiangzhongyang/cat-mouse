'use strict';
/* 猫鼠游戏 2.0 · 角色技能与被动实现（依赖注入，避免与 server.js 循环引用） */

module.exports = function createAbilities(deps) {
  const {
    haversine, now, pushSystem, setBroadcast, broadcast, doCapture,
    startFinalPhase, itemStageFor, oilCoopSpeed, randAround, OIL_PICK_R
  } = deps;

  /* ---------- 参数读取 ---------- */
  function tune(room, group, key) {
    const t = room.tune && room.tune[group];
    const v = t ? t[key] : undefined;
    return v == null ? deps.defaultTune()[group][key] : v;
  }

  function stage(room) { return itemStageFor(room, now()) === 'late' ? 'late' : 'early'; }

  /* ---------- 通用 ---------- */
  function roleCode(p) { return p.rc || (p.role === 'cat' ? 'clone' : 'white'); }

  function isMouseTarget(p) { return p && p.role === 'mouse' && !p.spectator && !p.reviving; }

  function ensureShield(room, p) {
    if ((p.shieldUntil || 0) <= now()) p.shieldUntil = 0;
  }

  /* 猫是否被鼠打停 */
  function denied(p) { return (p.denyUntil || 0) > now(); }

  /* 该鼠此刻对这只猫的有效抓捕半径（含陷阱标记、狩猎本能、定位补偿） */
  function captureRadiusFor(room, cat, mouse, accTol) {
    const huntActive = (cat.huntUntil || 0) > now();
    let r = deps.effectiveCatchRadius(room) * (huntActive ? 2 : 1);
    if (room.vision && room.vision.ownerId === cat.id && (room.vision.until || 0) > now()) {
      r += tune(room, 'nightmare', 'catchBonus');
    }
    if (mouse && (mouse.markedUntil || 0) > now() && mouse.markedBy === cat.id) {
      r = Math.max(r, tune(room, 'trap', 'catchR'));
    }
    return r + (accTol || 0);
  }

  /* 对鼠造成一次“伤害”：护盾 → 鼠王庇护 → 生命 → 出局 */
  function damageMouse(room, target, opts) {
    opts = opts || {};
    const t = now();
    if (!isMouseTarget(target)) return { hit: false, reason: 'invalid' };

    // 工程鼠无敌护盾：护盾期间完全免疫激光；被分身命中只扣 5 秒；抓捕也只扣 5 秒。
    if ((target.shieldUntil || 0) > t) {
      if (opts.immuneShield) {
        pushSystem(room, `🛡️ ${target.name} 的无敌护盾完全免疫了${opts.reason || '激光'}，护盾时长不减少`);
        room.dirty = true;
        return { hit: false, blocked: 'shield-immune' };
      }
      if (opts.halveShield) {
        target.shieldUntil = t + Math.max(0, Math.floor((target.shieldUntil - t) / 2));
      } else if (opts.reason === '抓捕' || opts.shieldCostMs) {
        target.shieldUntil = Math.max(t, target.shieldUntil - (opts.shieldCostMs || 5000));
      } else {
        target.shieldUntil = t + Math.max(0, Math.floor((target.shieldUntil - t) / 2));
      }
      const left = Math.max(0, Math.ceil((target.shieldUntil - t) / 1000));
      pushSystem(room, `🛡️ ${target.name} 的无敌护盾挡下了${opts.reason || '攻击'}${opts.halveShield ? '，护盾时长减半' : `，护盾 -${Math.round((opts.shieldCostMs || 5000) / 1000)} 秒（剩余 ${left} 秒）`}`);
      room.dirty = true;
      return { hit: false, blocked: 'shield' };
    }

    // 鼠王庇护：60 米内除工程鼠外每只鼠闪避一次
    const king = [...room.players.values()].find((k) => roleCode(k) === 'king' && k.role === 'mouse' && !k.spectator && k.lat != null);
    if (king && target.id !== king.id && roleCode(target) !== 'engineer' && !target.shelterUsed && haversine(king.lat, king.lng, target.lat, target.lng) <= tune(room, 'king', 'shelterR')) {
      target.shelterUsed = 1;
      target.laserHitCount = 0;
      target.laserMarked = 0;
      pushSystem(room, `👑 鼠王庇护：${target.name} 闪避了这次${opts.reason || '攻击'}（每只鼠仅一次，激光标记同时清空）`);
      room.dirty = true;
      return { hit: false, blocked: 'shelter' };
    }

    // 鼠王羁绊：只剩 1 命时，庇护范围内除鼠王外、还有第二条命的老鼠自愿献命抵消
    // （含工程鼠：全房只有工程鼠可能带第 2 条命，排除它会让这条机制永远触发不了）
    if (king && target.id === king.id && (target.lives || 0) === 1) {
      const savior = [...room.players.values()]
        .filter((s) => s.role === 'mouse' && !s.spectator && !s.reviving && roleCode(s) !== 'king'
          && (s.lives || 0) > 1 && s.lat != null
          && haversine(target.lat, target.lng, s.lat, s.lng) <= tune(room, 'king', 'bondR'))
        .sort((a, b) => haversine(target.lat, target.lng, a.lat, a.lng) - haversine(target.lat, target.lng, b.lat, b.lng))[0];
      if (savior) {
        savior.lives -= 1;
        target.bondGuardAt = t;
        pushSystem(room, `💞 鼠王羁绊：${savior.name} 自愿献出 1 条命，抵消了对鼠王 ${target.name} 的致命攻击`);
        setBroadcast(room, {
          kind: 'skill', tone: 'good', kicker: '鼠王羁绊', icon: '💞',
          title: `${savior.name} 替鼠王挡下致命一击`,
          detail: `鼠王只剩 1 条命 · ${savior.name} 献出第二条命，剩余 ${savior.lives} 条`
        });
        room.dirty = true;
        broadcast(room);
        return { hit: false, blocked: 'bond' };
      }
    }

    if ((target.lives || 0) > 0) {
      const isKing = roleCode(target) === 'king';
      target.lives -= 1;
      // 掉命即清空激光标记：包括前 1/3 直接扣命，以及两次标记累计扣命。
      target.laserMarked = 0;
      target.laserHitCount = 0;
      const hasExtraLife = (target.lives || 0) > 0;
      if (!isKing && hasExtraLife) {
        /* 额外生命（第二条命）：不留在场上继续跑，而是从地图上隐身 20 秒，
           之后原地自动复活，复活后无敌 8 秒，并且此后只剩 1 条命。 */
        target.reviving = true;
        target.reviveStartedAt = t;
        target.ghostUntil = 0;
      } else {
        target.reviving = false;
        target.reviveStartedAt = 0;
        target.ghostUntil = isKing ? 0 : t + 1500;
      }
      target.deathLat = target.lat; target.deathLng = target.lng;
      target.deathDist = opts.dist == null ? null : Math.round(opts.dist * 10) / 10;
      target.deathBy = opts.byName || '攻击';
      target.oilHolding = false; target.oilAuto = false; target.oilHoldUntil = 0; target.oilPointId = null;
      room.dirty = true;
      if (isKing) {
        pushSystem(room, `👑 鼠王 ${target.name} 被${opts.reason || '攻击'}扣除 1 条命，不复活、不无敌，直接进入下一条命（剩余 ${target.lives} 条）`);
        setBroadcast(room, {
          kind: 'skill', tone: 'danger', kicker: '鼠王掉命', icon: '👑',
          title: `鼠王掉了一条命，直接进入下一条命`,
          detail: `剩余 ${target.lives} 条 · 不进入复活保护 · 鼠王死后所有鼠失去额外生命`
        });
      } else if (hasExtraLife) {
        pushSystem(room, `💖 ${target.name} 的额外生命触发：从地图上隐身 20 秒，之后原地复活并无敌 8 秒（此后只剩 1 条命）`);
        setBroadcast(room, {
          kind: 'skill', tone: 'good', kicker: '额外生命', icon: '💖',
          title: `${target.name} 用掉额外生命，隐身撤离`,
          detail: `20 秒后原地复活 · 复活后无敌 8 秒 · 只剩 1 条命`
        });
      } else {
        pushSystem(room, `💥 ${target.name} 被${opts.reason || '攻击'}击中，损失 1 条命（剩余 ${target.lives} 条）`);
      }
      // 最后一条命被扣完：立即出局，避免“0 条命还留在场上”导致鼠王死后仍能活动
      if ((target.lives || 0) <= 0) {
        const captured = doCapture(room, opts.actor || { name: opts.byName || '攻击', emoji: '🐱', lat: null, lng: null, catches: 0, captures: 0, caught: [] }, target, opts.dist || 0);
        return { hit: true, captured, lifeLost: true, livesLeft: 0 };
      }
      broadcast(room);
      return { hit: true, lifeLost: true, livesLeft: target.lives };
    }

    const captured = doCapture(room, opts.actor || { name: opts.byName || '攻击', emoji: '🐱', lat: null, lng: null, catches: 0, captures: 0, caught: [] }, target, opts.dist || 0);
    return { hit: true, captured };
  }

  /* ---------- 踩夹 / 距离蓄力 ---------- */
  function onMove(room, p, distMoved) {
    if (!p || p.spectator || !(distMoved > 0)) return;
    const t = now();
    if (p.role === 'cat' && roleCode(p) === 'laser') {
      p.laserM = (p.laserM || 0) + distMoved;
    }
    if (p.role === 'mouse' && roleCode(p) === 'southern' && !p.punchReady) {
      p.punchM = (p.punchM || 0) + distMoved;
      if (p.punchM >= tune(room, 'southern', 'distM')) {
        p.punchReady = 1;
        p.punchM = tune(room, 'southern', 'distM');
        pushSystem(room, `🥊 ${p.name} 跑满 ${Math.round(tune(room, 'southern', 'distM'))} 米，鼠鼠拳击已就绪`);
        room.dirty = true;
      }
    }
    if (p.role === 'mouse' && p.lat != null) checkTraps(room, p, t);
  }

  function checkTraps(room, p, t) {
    // 工程鼠脚程稳，能绕开并拆除鼠夹，永远不会触发陷阱猫的夹子。
    if (roleCode(p) === 'engineer') return;
    if (!room.traps || !room.traps.length) return;
    const r = tune(room, 'trap', 'triggerR');
    for (const tr of room.traps) {
      if (tr.used) continue;
      const d = haversine(tr.lat, tr.lng, p.lat, p.lng);
      if (d <= r) {
        tr.used = true; tr.usedBy = p.id; tr.usedAt = t;
        p.markedUntil = t + tune(room, 'trap', 'markSec') * 1000;
        p.markedBy = tr.ownerId;
        room.traps = (room.traps || []).filter((x) => x.id !== tr.id);
        room.dirty = true;
        pushSystem(room, `🪤 ${p.name} 踩中鼠夹，被陷阱猫锁定 ${Math.round(tune(room, 'trap', 'markSec'))} 秒（该猫抓捕范围扩到 ${tune(room, 'trap', 'catchR')} 米）`);
        broadcast(room);
        return;
      }
    }
  }

  /* ---------- 猫技能 ---------- */
  function catSkill(room, p, body) {
    const t = now();
    const code = roleCode(p);

    if (code === 'clone') {
      const clone = deps.spawnClone(room, p);
      if (!clone) return { ok: false, err: '分身生成失败，请换个位置再试' };
      p.skillReadyAt = t + deps.cloneDurationMs(room) + deps.cloneCooldown(room);
      p.skillUses = (p.skillUses || 0) + 1;
      room.dirty = true;
      broadcast(room);
      return { ok: true, type: 'clone', cd: Math.round(deps.cloneCooldown(room) / 1000), duration: Math.round(deps.cloneDurationMs(room) / 1000), cloneId: clone.id };
    }

    if (code === 'nightmare') {
      const late = stage(room) === 'late';
      const used = late ? (p.nightLateUsed || 0) : (p.nightEarlyUsed || 0);
      const cap = tune(room, 'nightmare', late ? 'usesLate' : 'usesEarly');
      if (used >= cap) return { ok: false, err: late ? '梦魇中后期次数已用完' : '梦魇前期次数已用完' };
      if (late) p.nightLateUsed = (p.nightLateUsed || 0) + 1;
      else p.nightEarlyUsed = (p.nightEarlyUsed || 0) + 1;
      p.nightUses = (p.nightUses || 0) + 1;
      const dur = tune(room, 'nightmare', 'duration') * 1000;
      room.vision = { ownerId: p.id, until: t + dur, r: tune(room, 'nightmare', 'radius'), otherR: tune(room, 'nightmare', 'otherRadius'), catchBonus: tune(room, 'nightmare', 'catchBonus') };
      p.skillReadyAt = t + dur;
      p.skillUses = (p.skillUses || 0) + 1;
      room.dirty = true;
      pushSystem(room, `🌑 ${p.name} 发动梦魇：只压暗视野圈外的地图，圈内地图和头像保持原色；持续 ${Math.round(tune(room, 'nightmare', 'duration'))} 秒`);
      setBroadcast(room, {
        kind: 'skill', tone: 'danger', kicker: '梦魇降临', icon: '🌑',
        title: '全图进入梦魇，所有人视野被压暗',
        detail: `圈外压黑 · 圈内保留原色 · 剩余 ${Math.round(tune(room, 'nightmare', 'duration'))} 秒`,
        sec: Math.round(tune(room, 'nightmare', 'duration'))
      });
      broadcast(room);
      return { ok: true, type: 'nightmare', duration: Math.round(dur / 1000), radius: tune(room, 'nightmare', 'radius'), otherRadius: tune(room, 'nightmare', 'otherRadius'), catchBonus: tune(room, 'nightmare', 'catchBonus'), late: late ? 1 : 0 };
    }

    if (code === 'mao') {
      const cdLeft = Math.max(0, Math.ceil(((p.skillReadyAt || 0) - t) / 1000));
      if (cdLeft > 0) return { ok: false, err: `破坏黄油冷却中，还要 ${cdLeft} 秒` };
      if (p.maoChannel) return { ok: false, err: '正在破坏黄油，别走开' };
      const pt = nearestOil(room, p, tune(room, 'mao', 'range'));
      if (!pt) return { ok: false, err: `要在黄油 ${Math.round(tune(room, 'mao', 'range'))} 米内才能破坏` };
      if (pt.broken) return { ok: false, err: '这块黄油已经被破坏，等老鼠修好再来' };
      p.maoChannel = { pointId: pt.id, startAt: t, endAt: t + tune(room, 'mao', 'castSec') * 1000, lat: p.lat, lng: p.lng };
      room.dirty = true;
      broadcast(room);
      return { ok: true, type: 'mao-channel', sec: Math.round(tune(room, 'mao', 'castSec')) };
    }

    if (code === 'trap') {
      if (p.lat == null) return { ok: false, err: '你还没有定位' };
      const cd = Math.max(0, Math.ceil(((p.skillReadyAt || 0) - t) / 1000));
      if (cd > 0) return { ok: false, err: `放夹冷却中，还要 ${cd} 秒` };
      const alive = (room.traps || []).filter((x) => !x.used).length;
      const maxTraps = deps.trapMaxFor(room);
      if (alive >= maxTraps) return { ok: false, err: `场上鼠夹已达上限 ${maxTraps} 个（本局 ${room.miceCount || 0} 只鼠）` };
      const tr = { id: 'tp' + (++room.trapSeq), ownerId: p.id, lat: p.lat, lng: p.lng, at: t, used: false };
      room.traps.push(tr);
      p.skillReadyAt = t + 10 * 1000;
      p.skillUses = (p.skillUses || 0) + 1;
      room.dirty = true;
      pushSystem(room, `🪤 ${p.name} 放下了第 ${(room.traps || []).filter((x) => !x.used).length} 个鼠夹`);
      broadcast(room);
      return { ok: true, type: 'trap', left: maxTraps - (room.traps || []).filter((x) => !x.used).length, max: maxTraps };
    }

    if (code === 'laser') {
      // 测试猫也必须通过“补充蓄力”按钮充能，不再开局满蓄力。
      if ((p.laserM || 0) < tune(room, 'laser', 'chargeM')) {
        return { ok: false, err: `激光还在蓄力：${Math.round(p.laserM || 0)} / ${Math.round(tune(room, 'laser', 'chargeM'))} 米` };
      }
      if (room.lasers && room.lasers.some((l) => l.ownerId === p.id && !l.resolved)) return { ok: false, err: '上一次激光还没发射完' };
      const angle = Number(body && body.angle);
      // 第一次按技能：只进入 30 秒瞄准阶段，全图播报，不立刻生成激光，也不进冷却。
      // 这样激光猫可以在拉远的视野里看完 600 米轨迹后再提交方向；技能按钮只算按了一次。
      if (!isFinite(angle)) {
        if (p.laserAimUntil && p.laserAimUntil > t) {
          return { ok: true, type: 'laser-aim', aiming: true, aimSec: Math.max(0, Math.ceil((p.laserAimUntil - t) / 1000)), angle: null };
        }
        p.laserAimAt = t;
        p.laserAimUntil = t + 30 * 1000;
        p.skillUses = (p.skillUses || 0) + 1;
        room.dirty = true;
        pushSystem(room, `🔺 ${p.name} 启动了激光瞄准，30 秒内必须选择发射方向`);
        setBroadcast(room, {
          kind: 'warn', tone: 'danger', kicker: '激光预警', icon: '🔺',
          title: '激光猫要发射激光了',
          detail: `${p.name} 已进入瞄准，30 秒内选择方向；瞄准期间会显示整条激光轨迹`,
          sec: 30
        });
        broadcast(room);
        return { ok: true, type: 'laser-aim-start', aiming: true, aimSec: 30, angle: null };
      }
      if (!(p.laserAimUntil && p.laserAimUntil >= t)) return { ok: false, err: '先按一次技能进入 30 秒瞄准阶段，再选择方向' };
      const width = stage(room) === 'late' ? tune(room, 'laser', 'widthLate') : tune(room, 'laser', 'widthEarly');
      const warn = tune(room, 'laser', stage(room) === 'late' ? 'warnLate' : 'warnEarly') * 1000;
      const len = tune(room, 'laser', 'len');
      const lz = {
        id: 'lz' + (++room.laserSeq), ownerId: p.id, ownerName: p.name,
        lat: p.lat, lng: p.lng, angle: ((angle % 360) + 360) % 360,
        width, widthLate: tune(room, 'laser', 'widthLate'),
        len, killLen: Math.round(len / 3),
        fireAt: t + warn, at: t, resolved: false
      };
      room.lasers.push(lz);
      p.laserAimAt = 0; p.laserAimUntil = 0;
      // 冷却从“效果结束”开始算：预警 + 发射后 5 秒光束 + 角色冷却
      p.skillReadyAt = t + warn + 5000 + tune(room, 'laser', 'cd') * 1000;
      // 旁侧 40 米内的猫收到预警
      room.players.forEach((c) => {
        if (c.role === 'cat' && !c.spectator && c.lat != null && haversine(c.lat, c.lng, p.lat, p.lng) <= tune(room, 'laser', 'alertR')) {
          c.laserAlertAt = t; c.laserAlertUntil = t + warn;
        }
      });
      room.dirty = true;
      pushSystem(room, `🔺 ${p.name} 锁定激光方向，${Math.round(warn / 1000)} 秒后发射，宽度 ${width} 米`);
      broadcast(room);
      return { ok: true, type: 'laser-aim', warnSec: Math.round(warn / 1000), angle: lz.angle, width };
    }

    return { ok: false, err: '这个角色没有主动技能' };
  }

  /* ---------- 鼠技能 ---------- */
  function mouseSkill(room, p, body) {
    const t = now();
    const code = roleCode(p);

    if (code === 'engineer') {
      if (!p.shieldCharge) return { ok: false, err: '还没有护盾储备：搬空一块黄油后才会获得' };
      p.shieldCharge = 0;
      const sec = stage(room) === 'late' ? tune(room, 'engineer', 'shieldLate') : tune(room, 'engineer', 'shieldEarly');
      p.shieldUntil = t + sec * 1000;
      p.skillReadyAt = t + sec * 1000;
      p.skillUses = (p.skillUses || 0) + 1;
      room.dirty = true;
      pushSystem(room, `🛡️ ${p.name} 开启无敌护盾 ${sec} 秒`);
      broadcast(room);
      return { ok: true, type: 'shield', duration: sec };
    }

    if (code === 'southern') {
      if (!p.punchReady) {
        return { ok: false, err: `鼠鼠拳击还在蓄力：${Math.round(p.punchM || 0)} / ${Math.round(tune(room, 'southern', 'distM'))} 米` };
      }
      const r = tune(room, 'southern', 'punchR');
      const sec = tune(room, 'southern', 'denySec');
      let n = 0;
      const hitNames = [];
      room.players.forEach((c) => {
        if (c.role === 'cat' && !c.spectator && c.lat != null && haversine(p.lat, p.lng, c.lat, c.lng) <= r) {
          c.denyUntil = t + sec * 1000;
          c.denyBy = p.name;
          n++; hitNames.push(c.name);
        }
      });
      p.punchReady = 0; p.punchM = 0;
      // 冷却必须等“猫失去攻击能力”的效果结束才开始；没打中人时只做 5 秒动作恢复。
      p.skillReadyAt = t + (n > 0 ? sec : 5) * 1000;
      p.skillUses = (p.skillUses || 0) + 1;
      room.dirty = true;
      pushSystem(room, `🥊 ${p.name} 发动拳击：${n} 只猫在 ${Math.round(r)} 米内失去攻击能力 ${Math.round(sec)} 秒`);
      if (n > 0) {
        setBroadcast(room, {
          kind: 'skill', tone: 'danger', kicker: '拳击命中', icon: '🥊',
          title: `${p.name} 打中了 ${n} 只猫`,
          detail: `${hitNames.join('、')} 被拳击鼠命中 · 失去攻击能力 ${Math.round(sec)} 秒（仍可放技能）`
        });
      }
      broadcast(room);
      return { ok: true, type: 'punch', cats: n, sec };
    }

    if (code === 'toy') {
      const cd = Math.max(0, Math.ceil(((p.skillReadyAt || 0) - t) / 1000));
      if (cd > 0) return { ok: false, err: `技能冷却中，还要 ${cd} 秒` };
      const lat = Number(body && body.lat), lng = Number(body && body.lng);
      let pos = null;
      if (isFinite(lat) && isFinite(lng)) {
        if (!deps.inCampus(lat, lng)) return { ok: false, err: '只能把假老鼠放在活动范围内' };
        if (p.lat != null && haversine(p.lat, p.lng, lat, lng) > 400) return { ok: false, err: '假老鼠最多放在离你 400 米的位置' };
        pos = { lat, lng };
      } else {
        pos = randAround(room, p, [], 10, 6, 30) || { lat: p.lat, lng: p.lng };
      }
      const decoy = {
        id: 'dc' + (++room.decoySeq), ownerId: p.id, ownerName: p.name, ownerRc: roleCode(p),
        name: p.name, lat: pos.lat, lng: pos.lng, at: t, until: t + tune(room, 'toy', 'dur') * 1000
      };
      room.decoys.push(decoy);
      const dur = tune(room, 'toy', 'dur');
      // 放完立刻进入 60 秒冷却；假老鼠存在 4 分钟后消失。
      p.skillReadyAt = t + tune(room, 'toy', 'cd') * 1000;
      p.skillUses = (p.skillUses || 0) + 1;
      room.dirty = true;
      pushSystem(room, `🧸 ${p.name} 放出一只假老鼠，存在 ${Math.round(dur)} 秒`);
      broadcast(room);
      return { ok: true, type: 'decoy', duration: dur };
    }

    if (code === 'shy' || code === 'king') {
      return { ok: false, err: code === 'shy' ? '胆小鼠没有主动技能，靠隐身圈走位' : '鼠王没有主动技能，靠庇护与三条命' };
    }

    return null; // white 走原有奶酪逃生逻辑
  }

  /* ---------- 每帧推进 ---------- */
  function roleTick(room, t) {
    // 鼠夹 10 米自动触发：不能只在移动时检查，老鼠站着不动也必须触发
    room.players.forEach((p) => {
      if (p.role === 'mouse' && !p.spectator && !p.reviving && p.lat != null) checkTraps(room, p, t);
    });
    // 激光发射后固定显示“发射瞬间的路径”，不再跟随激光猫移动。
    (room.lasers || []).forEach((lz) => {
      const owner = room.players.get(lz.ownerId);
      if (lz.resolved) return;
      if (t < lz.fireAt) return;
      lz.resolved = true;
      resolveLaser(room, lz, t);
      if (owner) owner.laserM = 0;
    });
    room.lasers = (room.lasers || []).filter((lz) => t < lz.fireAt + 5000);
    // 激光瞄准 30 秒未选方向：自动取消，下一次技能从冷却结束后再按
    room.players.forEach((p) => {
      if (p.role !== 'cat' || !p.laserAimUntil) return;
      if (t <= p.laserAimUntil) return;
      p.laserAimAt = 0; p.laserAimUntil = 0;
      room.dirty = true;
      pushSystem(room, `⌛ ${p.name} 的激光瞄准超时，已自动取消`);
      if (typeof setBroadcast === 'function') setBroadcast(room, {
        kind: 'warn', tone: 'info', kicker: '激光取消', icon: '⌛',
        title: `${p.name} 30 秒内没有选择方向`, detail: '本次激光瞄准已取消'
      });
    });

    // 梦魇到点自动解除
    if (room.vision && room.vision.until <= t) { room.vision = null; room.dirty = true; }

    // 破坏猫破坏完成 / 中断
    room.players.forEach((p) => {
      if (!p.maoChannel) return;
      const pt = (room.oilPoints || []).find((x) => x.id === p.maoChannel.pointId);
      const near = pt && p.lat != null && haversine(p.lat, p.lng, pt.lat, pt.lng) <= tune(room, 'mao', 'range');
      // 破坏引导期间离开黄油范围，立刻作废；回来也不能续上
      if (!near) {
        pushSystem(room, `🧶 ${p.name} 的破坏被打断（离开了黄油 ${Math.round(tune(room, 'mao', 'range'))} 米）`);
        p.maoChannel = null;
        room.dirty = true;
        return;
      }
      if (t >= p.maoChannel.endAt) {
        if (pt && !pt.complete) {
          pt.broken = true; pt.brokenAt = t; pt.brokenBy = p.name; pt.repairAt = 0; pt.repairBy = ''; pt.repairMs = 0;
          const sec = stage(room) === 'late' ? tune(room, 'mao', 'huntSecLate') : tune(room, 'mao', 'huntSecEarly');
          // 破坏完成只发放一次「狩猎本能」道具，不再自动开效果；由猫自己在道具栏使用。
          if (!(p.inv || []).some((x) => x.t === 'hunt')) {
            if (!p.inv) p.inv = [];
            p.inv.push({ id: `hunt-${p.id}-${t}`, t: 'hunt', at: t, stage: stage(room) });
          }
          p.maoUsed = 0;
          p.skillReadyAt = t + tune(room, 'mao', 'cd') * 1000;
          pushSystem(room, `🧶 ${p.name} 破坏了黄油地形：这块油偷油速度降到 ${Math.round(tune(room, 'mao', 'slow') * 100)}%，获得 1 个狩猎本能道具（${sec} 秒，需自己使用）`);
          setBroadcast(room, {
            kind: 'oil', tone: 'danger', kicker: '黄油战报', icon: '🧶',
            title: '黄油地形被破坏', detail: `${p.name} 破坏了一块黄油，获得 1 个狩猎本能道具；鼠需修复 ${Math.round(tune(room, 'mao', 'repairSec'))} 秒才能恢复`
          });
        } else if (pt) {
          pushSystem(room, `🧶 ${p.name} 的破坏被打断（离开了黄油 ${Math.round(tune(room, 'mao', 'range'))} 米）`);
        }
        p.maoChannel = null;
        room.dirty = true;
      }
    });

    // 鼠修复：进度会累计保存——中途走开、掉线只暂停，回来接着修，不清零
    const repairNeed = tune(room, 'mao', 'repairSec') * 1000;
    (room.oilPoints || []).forEach((pt) => {
      if (!pt.broken) return;
      if (!(pt.repairMs > 0)) pt.repairMs = 0;
      const fixer = pt.repairBy ? room.players.get(pt.repairBy) : null;
      const working = !!fixer && !fixer.spectator && fixer.lat != null
        && haversine(fixer.lat, fixer.lng, pt.lat, pt.lng) <= OIL_PICK_R + 5;
      if (!working) {
        // 离开范围：只清“正在修”状态，已修的进度 repairMs 保留
        if (pt.repairBy) pt.repairBy = '';
        pt.repairAt = 0;
        return;
      }
      if (!pt.repairAt) pt.repairAt = t;
      // 按真实经过时间累加（单次最多算 3 秒，服务暂停不会虚增进度）
      const dt = Math.max(0, Math.min(t - pt.repairAt, 3000));
      pt.repairMs = Math.min(repairNeed, pt.repairMs + dt);
      pt.repairAt = t;
      if (pt.repairMs >= repairNeed) {
        pt.broken = false; pt.brokenAt = 0; pt.repairAt = 0; pt.repairBy = ''; pt.repairMs = 0;
        pushSystem(room, `🔧 ${fixer.name} 修好了黄油地形，偷油恢复全速`);
        room.dirty = true;
      }
    });

    // 假老鼠到期
    room.decoys = (room.decoys || []).filter((d) => d.until > t);

    // 护盾/标记过期清理；鼠夹每 tick 也检测一次，站在夹子上不动同样会触发
    room.players.forEach((p) => {
      if (p.shieldUntil && p.shieldUntil <= t) p.shieldUntil = 0;
      if (p.laserAlertUntil && p.laserAlertUntil <= t) p.laserAlertUntil = 0;
      if (p.role === 'mouse' && !p.spectator && p.lat != null) checkTraps(room, p, t);
    });
  }

  function nearestOil(room, p, range) {
    if (p.lat == null) return null;
    let best = null, bd = Infinity;
    (room.oilPoints || []).forEach((pt) => {
      if (pt.complete) return;
      const d = haversine(p.lat, p.lng, pt.lat, pt.lng);
      if (d <= range && d < bd) { bd = d; best = pt; }
    });
    return best;
  }

  function resolveLaser(room, lz, t) {
    // 前 1/3 命中直接扣命、不标记；后 2/3 第一次标记，第二次累计扣命并清空标记。
    const killR = Math.min(tune(room, 'laser', 'killR'), lz.len / 3);
    const half = lz.width / 2;
    const halfLate = (lz.widthLate || lz.width) / 2;
    const rad = lz.angle * Math.PI / 180;
    // 以发射点为原点的局部平面（米）
    const mPerLat = 111320;
    const mPerLng = 111320 * Math.cos(lz.lat * Math.PI / 180);
    let hits = 0, kills = 0, marks = 0;

    const mice = [...room.players.values()].filter((m) => m.role === 'mouse' && !m.spectator && m.lat != null);
    mice.forEach((m) => {
      const dx = (m.lng - lz.lng) * mPerLng;
      const dy = (m.lat - lz.lat) * mPerLat;
      const along = dx * Math.sin(rad) + dy * Math.cos(rad);
      const perp = Math.abs(dx * Math.cos(rad) - dy * Math.sin(rad));
      const beamHalf = along <= killR ? half : halfLate;
      if (along < 0 || along > lz.len || perp > beamHalf) return;
      hits++;
      // 工程鼠开盾时对激光完全免疫：不扣命、不挂标记，也不消耗护盾时长。
      if (roleCode(m) === 'engineer' && (m.shieldUntil || 0) > t) {
        pushSystem(room, `🛡️ ${m.name} 的工程护盾完全免疫了这次激光，护盾时长不变`);
        return;
      }
      if (along <= killR) {
        // 前 1/3 直接扣命，但绝不留下激光标记；避免“扣了命还顶着标记”。
        const r = damageMouse(room, m, { reason: '激光', byName: lz.ownerName, dist: along, immuneShield: true });
        if (r.hit) kills++;
      } else {
        m.laserHitCount = (m.laserHitCount || 0) + 1;
        if (m.laserHitCount >= 2) {
          const r = damageMouse(room, m, { reason: '两次激光标记', byName: lz.ownerName, dist: along, immuneShield: true });
          if (r.hit) kills++;
          const sheltered = r.blocked === 'shelter';
          m.laserHitCount = 0;
          m.laserMarked = 0;
          pushSystem(room, sheltered
            ? `👑 鼠王庇护吸收了 ${m.name} 两次激光标记的扣命，本鼠这次免伤、标记清零`
            : `🔺 ${m.name} 累计 2 次激光标记，扣 1 条命，激光标记清零`);
        } else {
          m.laserMarked = 1; m.laserMarkedAt = t; m.laserMarkedBy = lz.ownerId;
          marks++;
          pushSystem(room, `🔺 ${m.name} 在激光后 2/3 段被命中，标记 ${m.laserHitCount}/2（再中一次扣命）`);
        }
      }
    });

    // 假老鼠被激光命中直接消失（中心线/边界内都算命中）
    room.decoys = (room.decoys || []).filter((d) => {
      const dx = (d.lng - lz.lng) * mPerLng;
      const dy = (d.lat - lz.lat) * mPerLat;
      const along = dx * Math.sin(rad) + dy * Math.cos(rad);
      const perp = Math.abs(dx * Math.cos(rad) - dy * Math.sin(rad));
      const beamHalf = along <= killR ? half : halfLate;
      if (along >= 0 && along <= lz.len && perp <= beamHalf) {
        pushSystem(room, `🧸 激光打中了 ${d.ownerName} 的假老鼠，假老鼠消失`);
        setBroadcast(room, {
          kind: 'skill', tone: 'info', kicker: '假老鼠战报', icon: '🧸',
          title: `激光打中了${d.ownerName}的假老鼠`,
          detail: '这是一只假老鼠，被击中的瞬间消失'
        });
        return false;
      }
      return true;
    });

    pushSystem(room, `🔺 ${lz.ownerName} 的激光发射：命中 ${hits} 只鼠，直接扣命 ${kills} 只，标记 ${marks} 只`);
    setBroadcast(room, {
      kind: 'capture', tone: 'danger', kicker: '激光战报', icon: '🔺',
      title: `${lz.ownerName} 发射激光`,
      detail: `宽度 ${lz.width} 米 · 命中 ${hits} 只 · 扣命 ${kills} 只 · 标记 ${marks} 只`
    });
    room.dirty = true;
    broadcast(room);
  }

  /* ---------- 选角时初始化角色状态 ---------- */
  function initRole(p, code, tuneDefaults) {
    p.rc = code;
    if (code === 'king') p.lives = tuneDefaults.king.lives;
    if (code === 'engineer') p.lives = tuneDefaults.engineer.lives;
    if (code === 'shy') { p.skillReadyAt = 0; }
    if (p.role === 'mouse' && code !== 'king' && code !== 'engineer' && (p.lives || 0) < 1) p.lives = 1;
  }

  return {
    tune, stage, roleCode, onMove, checkTraps, catSkill, mouseSkill, roleTick,
    damageMouse, captureRadiusFor, denied, nearestOil, resolveLaser, initRole,
    tuneDefaults: deps.defaultTune
  };
};
