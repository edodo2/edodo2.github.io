/**
 * 行進2（Parade 2）— 連続描画アップデート版
 *
 * 初代『行進』のルールをベースに、Canvas + requestAnimationFrame で
 * リアルタイムな弾幕ショット・アイテム取得・撃破パーティクルを追加したバージョン。
 */

(() => {
  "use strict";

  // === 定数定義 ===
  const SIZE = 600;
  const ZONE_TOP = SIZE * 0.75;        // 防衛ライン兼・自機操作エリアの上端 (y = 450)
  const PLAYER_RADIUS = 18;
  const PLAYER_MAX_SPEED = 2400;       // 追従の最高速度 (px/s)
  const SHOT_INTERVAL = 0.16;          // 連射間隔 (秒) -> 約6.25発/秒
  const BULLET_SPEED = 680;            // 弾速 (px/s)
  const BEST_STORAGE_KEY = "parade2_best_score_v1";
  const SHARE_URL = "https://edodo2.github.io/other/parade2/";
  const SHARE_HASHTAG = "行進2_edodo2";

  // === DOM 参照 ===
  const landingView = document.getElementById("landing-view");
  const gameView = document.getElementById("game-view");
  const startBtn = document.getElementById("start-btn");
  const retryBtn = document.getElementById("retry-btn");
  const backBtn = document.getElementById("back-btn");
  const canvas = document.getElementById("parade2-canvas");
  const ctx = canvas.getContext("2d");

  const powerDisplay = document.getElementById("power-display");
  const scoreDisplay = document.getElementById("score-display");
  const bestDisplay = document.getElementById("best-display");
  const gameoverOverlay = document.getElementById("gameover-overlay");
  const resultScoreEl = document.getElementById("result-score");
  const resultSubTextEl = document.getElementById("result-sub-text");
  const newRecordBadge = document.getElementById("new-record-badge");
  const xShareLink = document.getElementById("x-share-link");

  // === ゲーム状態 ===
  const player = {
    x: SIZE / 2,
    y: (ZONE_TOP + SIZE) / 2,
    r: PLAYER_RADIUS,
    targetX: SIZE / 2,
    targetY: (ZONE_TOP + SIZE) / 2,
    following: false,
    power: 1,
    trail: [],
  };

  let enemies = [];
  let items = [];
  let bullets = [];
  let particles = [];
  let floatingTexts = [];

  let score = 1;           // 到達した最大自機数値
  let kills = 0;           // 撃破数
  let bestScore = loadBestScore();
  let elapsed = 0;
  let fallSpeed = 105;
  let spawnTimer = 0;
  let shotTimer = 0;
  let defenseFlash = 0;    // 防衛ライン被弾時の赤フラッシュ残り時間

  let isPlaying = false;
  let isGameOver = false;
  let rafId = null;
  let lastTimestamp = 0;
  let activeTouchId = null;

  // === ユーティリティ ===
  function loadBestScore() {
    try {
      const raw = localStorage.getItem(BEST_STORAGE_KEY);
      const parsed = raw ? parseInt(raw, 10) : 1;
      return Number.isFinite(parsed) && parsed > 1 ? parsed : 1;
    } catch {
      return 1;
    }
  }

  function saveBestScore(value) {
    try {
      localStorage.setItem(BEST_STORAGE_KEY, String(value));
    } catch {
      // ストレージ制限環境では無視
    }
  }

  function clamp(val, min, max) {
    return Math.max(min, Math.min(max, val));
  }

  function randRange(min, max) {
    return min + Math.random() * (max - min);
  }

  function randInt(min, max) {
    return Math.floor(randRange(min, max + 1));
  }

  function formatNumber(n) {
    if (n >= 1000000) return (n / 1000000).toFixed(2).replace(/\.00$/, "") + "M";
    if (n >= 10000) return (n / 1000).toFixed(1).replace(/\.0$/, "") + "K";
    return String(n);
  }

  // === ポインタ入力（yokeと同じく下25%内でホバー/タッチ追従、外では固定）===
  function toCanvasPos(e) {
    const rect = canvas.getBoundingClientRect();
    return {
      x: ((e.clientX - rect.left) / rect.width) * SIZE,
      y: ((e.clientY - rect.top) / rect.height) * SIZE,
    };
  }

  function isInPlayerZone(pos) {
    return pos.x >= 0 && pos.x <= SIZE && pos.y >= ZONE_TOP && pos.y <= SIZE;
  }

  function stopFollowing() {
    player.following = false;
    player.targetX = player.x;
    player.targetY = player.y;
  }

  function handlePointerUpdate(e) {
    if (!isPlaying || isGameOver) return;

    const isMouse = e.pointerType === "mouse";
    const isActiveTouch = !isMouse && e.pointerId === activeTouchId;
    if (!isMouse && !isActiveTouch) return;

    const pos = toCanvasPos(e);
    if (isInPlayerZone(pos)) {
      player.following = true;
      player.targetX = clamp(pos.x, player.r, SIZE - player.r);
      player.targetY = clamp(pos.y, ZONE_TOP + player.r, SIZE - player.r);
    } else {
      stopFollowing();
    }
  }

  canvas.addEventListener("pointerdown", (e) => {
    if (!isPlaying || isGameOver) return;
    if (e.pointerType !== "mouse") {
      activeTouchId = e.pointerId;
      try {
        canvas.setPointerCapture(e.pointerId);
      } catch {
        // 一部環境で失敗しても続行
      }
    }
    handlePointerUpdate(e);
  });

  canvas.addEventListener("pointermove", handlePointerUpdate);

  canvas.addEventListener("pointerup", (e) => {
    if (e.pointerType !== "mouse" && e.pointerId === activeTouchId) {
      activeTouchId = null;
      stopFollowing();
    }
  });

  canvas.addEventListener("pointercancel", (e) => {
    if (e.pointerId === activeTouchId) {
      activeTouchId = null;
      stopFollowing();
    }
  });

  canvas.addEventListener("pointerleave", (e) => {
    if (e.pointerType === "mouse") {
      stopFollowing();
    }
  });

  // === エフェクト生成 ===
  function spawnParticles(x, y, color, count) {
    for (let i = 0; i < count; i++) {
      const angle = randRange(0, Math.PI * 2);
      const speed = randRange(60, 220);
      particles.push({
        x,
        y,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed,
        r: randRange(2.5, 5.5),
        life: randRange(0.22, 0.45),
        maxLife: 0.45,
        color,
      });
    }
  }

  function spawnFloatingText(x, y, text, color) {
    floatingTexts.push({
      x,
      y,
      text,
      color,
      life: 0.85,
      maxLife: 0.85,
    });
  }

  // === ウェーブ生成（アイテムと敵の配置）===
  function spawnWave(isOpening = false) {
    // 3レーン (100, 300, 500) をベースに少し揺らぎを加えて自然な行進にする
    const laneCenters = [105, 300, 495];
    const usedLanes = new Set();

    if (isOpening) {
      // 開幕はまずアイテムに触れて成長を体感できるよう +1 / +2 アイテムを出す
      spawnItemInLane(laneCenters[0], "add", 1);
      spawnItemInLane(laneCenters[2], "add", 2);
      return;
    }

    // 敵の出現（1ウェーブあたり0〜2体、序盤は最大1体）
    const enemyCount = elapsed > 18 && Math.random() < 0.3 ? 2 : (Math.random() < 0.72 ? 1 : 0);
    for (let i = 0; i < enemyCount; i++) {
      const laneIdx = pickFreeLane(usedLanes);
      if (laneIdx === -1) break;
      usedLanes.add(laneIdx);

      const basePower = Math.max(1, player.power);
      // 敵HPは現在自機パワーの 0.5倍〜2.6倍程度でスケーリング
      const minHp = Math.max(1, Math.floor(basePower * 0.5));
      const maxHp = Math.max(2, Math.floor(basePower * (elapsed > 25 ? 2.8 : 2.2)));
      const hp = randInt(minHp, maxHp);
      spawnEnemyInLane(laneCenters[laneIdx] + randRange(-22, 22), hp);
    }

    // アイテムの出現（敵がいないレーンを中心に 1〜2個）
    const itemCount = enemyCount === 0 ? randInt(1, 2) : (Math.random() < 0.75 ? 1 : 0);
    for (let i = 0; i < itemCount; i++) {
      const laneIdx = pickFreeLane(usedLanes);
      if (laneIdx === -1) break;
      usedLanes.add(laneIdx);

      const cx = laneCenters[laneIdx] + randRange(-24, 24);
      const roll = Math.random();
      const basePower = Math.max(1, player.power);

      if (roll < 0.16) {
        spawnItemInLane(cx, "mul", 2);
      } else if (roll < 0.62) {
        const val = randInt(1, Math.max(1, Math.ceil(basePower * 0.85)));
        spawnItemInLane(cx, "add", val);
      } else {
        const val = randInt(1, Math.max(1, Math.ceil(basePower * 0.7)));
        spawnItemInLane(cx, "sub", val);
      }
    }
  }

  function pickFreeLane(usedLanes) {
    const candidates = [0, 1, 2].filter((idx) => !usedLanes.has(idx));
    if (candidates.length === 0) return -1;
    return candidates[Math.floor(Math.random() * candidates.length)];
  }

  function spawnEnemyInLane(x, hp) {
    const w = 112;
    const h = 58;
    enemies.push({
      x: clamp(x, w / 2 + 10, SIZE - w / 2 - 10),
      y: -h / 2 - 8,
      w,
      h,
      hp,
      maxHp: hp,
      hitFlash: 0,
    });
  }

  function spawnItemInLane(x, op, value) {
    const r = 27;
    items.push({
      x: clamp(x, r + 12, SIZE - r - 12),
      y: -r - 10,
      r,
      op,       // "add" | "sub" | "mul"
      value,
    });
  }

  // === 自動攻撃ショット ===
  function firePlayerShot() {
    // 1発あたりのダメージは自機数値に比例（約4発で自機数値1.0倍相当のDPS）
    const damage = Math.max(1, Math.ceil(player.power / 4));
    // 自機が育つとツイン・トリプルショットに視覚的に強化（総ダメージが過剰にならないよう分割）
    if (player.power >= 50) {
      const splitDmg = Math.max(1, Math.ceil(damage / 3));
      for (const offsetX of [-12, 0, 12]) {
        bullets.push({
          x: player.x + offsetX,
          y: player.y - player.r,
          vy: -BULLET_SPEED,
          r: 4.5,
          dmg: splitDmg,
        });
      }
    } else if (player.power >= 12) {
      const splitDmg = Math.max(1, Math.ceil(damage / 2));
      for (const offsetX of [-8, 8]) {
        bullets.push({
          x: player.x + offsetX,
          y: player.y - player.r,
          vy: -BULLET_SPEED,
          r: 4.5,
          dmg: splitDmg,
        });
      }
    } else {
      bullets.push({
        x: player.x,
        y: player.y - player.r,
        vy: -BULLET_SPEED,
        r: 5,
        dmg: damage,
      });
    }
  }

  // === 当たり判定 ===
  function hitCircleRect(cx, cy, r, rect) {
    const closestX = clamp(cx, rect.x - rect.w / 2, rect.x + rect.w / 2);
    const closestY = clamp(cy, rect.y - rect.h / 2, rect.y + rect.h / 2);
    const dx = cx - closestX;
    const dy = cy - closestY;
    return dx * dx + dy * dy < r * r;
  }

  function hitCircleCircle(ax, ay, ar, bx, by, br) {
    const dx = ax - bx;
    const dy = ay - by;
    const sumR = ar + br;
    return dx * dx + dy * dy < sumR * sumR;
  }

  // === 自機数値の増減とスコア更新 ===
  function applyPlayerPowerDelta(newPower) {
    player.power = newPower;
    if (player.power > score) {
      score = player.power;
    }
    updateHud();
    if (player.power <= 0) {
      player.power = 0;
      updateHud();
      triggerGameOver();
    }
  }

  function updateHud() {
    powerDisplay.textContent = formatNumber(player.power);
    scoreDisplay.textContent = formatNumber(score);
    bestDisplay.textContent = formatNumber(Math.max(bestScore, score));
  }

  // === 更新処理 ===
  function update(dt) {
    if (!isPlaying || isGameOver) return;

    elapsed += dt;
    fallSpeed = Math.min(210, 105 + elapsed * 2.2);
    if (defenseFlash > 0) defenseFlash = Math.max(0, defenseFlash - dt);

    // 1. 自機の追従移動
    if (player.following) {
      const dx = player.targetX - player.x;
      const dy = player.targetY - player.y;
      const dist = Math.hypot(dx, dy);
      if (dist > 0.01) {
        const moveDist = Math.min(dist, PLAYER_MAX_SPEED * dt);
        player.x += (dx / dist) * moveDist;
        player.y += (dy / dist) * moveDist;
      }
    }

    player.trail.push({ x: player.x, y: player.y });
    if (player.trail.length > 7) player.trail.shift();

    // 2. 自機の自動ショット
    shotTimer -= dt;
    if (shotTimer <= 0) {
      shotTimer = SHOT_INTERVAL;
      firePlayerShot();
    }

    // 3. 弾の移動と敵へのヒット判定
    for (let i = bullets.length - 1; i >= 0; i--) {
      const b = bullets[i];
      b.y += b.vy * dt;

      if (b.y < -20) {
        bullets.splice(i, 1);
        continue;
      }

      let hit = false;
      for (let j = enemies.length - 1; j >= 0; j--) {
        const en = enemies[j];
        if (hitCircleRect(b.x, b.y, b.r, en)) {
          en.hp -= b.dmg;
          en.hitFlash = 0.08;
          hit = true;
          spawnParticles(b.x, b.y, "#fde047", 3);

          if (en.hp <= 0) {
            kills += 1;
            spawnParticles(en.x, en.y, "#f87171", 14);
            spawnFloatingText(en.x, en.y, "撃破!", "#fde047");
            enemies.splice(j, 1);
          }
          break;
        }
      }
      if (hit) bullets.splice(i, 1);
    }

    // 4. 敵の落下（防衛ライン ZONE_TOP に到達したら残りHPぶん自機が削られる）
    for (let i = enemies.length - 1; i >= 0; i--) {
      const en = enemies[i];
      en.y += fallSpeed * dt;
      if (en.hitFlash > 0) en.hitFlash = Math.max(0, en.hitFlash - dt);

      if (en.y + en.h / 2 >= ZONE_TOP) {
        const dmg = en.hp;
        enemies.splice(i, 1);
        defenseFlash = 0.28;
        spawnParticles(en.x, ZONE_TOP, "#ef4444", 16);
        spawnFloatingText(en.x, ZONE_TOP - 16, `-${formatNumber(dmg)}`, "#fca5a5");
        applyPlayerPowerDelta(player.power - dmg);
        if (isGameOver) return;
      }
    }

    // 5. アイテムの落下と自機による取得（触れなければそのまま下へ抜けて避けられる）
    for (let i = items.length - 1; i >= 0; i--) {
      const it = items[i];
      it.y += fallSpeed * dt;

      if (hitCircleCircle(player.x, player.y, player.r, it.x, it.y, it.r)) {
        let nextPower = player.power;
        let label = "";
        let color = "#34d399";

        if (it.op === "mul") {
          nextPower = player.power * it.value;
          label = `×${it.value}!`;
          color = "#facc15";
        } else if (it.op === "add") {
          nextPower = player.power + it.value;
          label = `+${formatNumber(it.value)}`;
          color = "#34d399";
        } else {
          nextPower = player.power - it.value;
          label = `-${formatNumber(it.value)}`;
          color = "#fb7185";
        }

        spawnParticles(it.x, it.y, color, 10);
        spawnFloatingText(it.x, it.y - 14, label, color);
        items.splice(i, 1);

        applyPlayerPowerDelta(nextPower);
        if (isGameOver) return;
        continue;
      }

      if (it.y - it.r > SIZE + 30) {
        items.splice(i, 1);
      }
    }

    // 6. パーティクル・ポップアップ文字の更新
    for (let i = particles.length - 1; i >= 0; i--) {
      const p = particles[i];
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.life -= dt;
      if (p.life <= 0) particles.splice(i, 1);
    }

    for (let i = floatingTexts.length - 1; i >= 0; i--) {
      const ft = floatingTexts[i];
      ft.y -= 42 * dt;
      ft.life -= dt;
      if (ft.life <= 0) floatingTexts.splice(i, 1);
    }

    // 7. 次のウェーブ生成
    spawnTimer -= dt;
    if (spawnTimer <= 0) {
      spawnTimer = Math.max(0.8, 1.35 - elapsed * 0.012);
      spawnWave(false);
    }
  }

  // === 描画処理 ===
  function draw() {
    ctx.clearRect(0, 0, SIZE, SIZE);

    // 1. 背景の薄いレーンガイド＆グリッド
    ctx.strokeStyle = "rgba(148, 163, 184, 0.08)";
    ctx.lineWidth = 1;
    for (const x of [200, 400]) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, SIZE);
      ctx.stroke();
    }
    for (let y = 75; y < SIZE; y += 75) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(SIZE, y);
      ctx.stroke();
    }

    // 2. 下25% 自機エリア & 防衛ライン
    ctx.fillStyle = defenseFlash > 0
      ? `rgba(239, 68, 68, ${defenseFlash * 0.9})`
      : (player.following ? "rgba(56, 189, 248, 0.14)" : "rgba(59, 130, 246, 0.08)");
    ctx.fillRect(0, ZONE_TOP, SIZE, SIZE - ZONE_TOP);

    ctx.strokeStyle = defenseFlash > 0 ? "#ef4444" : (player.following ? "#38bdf8" : "#64748b");
    ctx.lineWidth = 2.5;
    ctx.setLineDash([10, 6]);
    ctx.beginPath();
    ctx.moveTo(0, ZONE_TOP);
    ctx.lineTo(SIZE, ZONE_TOP);
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.fillStyle = player.following ? "rgba(125, 211, 252, 0.7)" : "rgba(148, 163, 184, 0.6)";
    ctx.font = "bold 12px sans-serif";
    ctx.textAlign = "left";
    ctx.fillText(
      player.following ? "DEFENSE LINE / 追従中" : "DEFENSE LINE / 固定中",
      12,
      ZONE_TOP + 18
    );

    // 3. 弾の描画
    ctx.fillStyle = "#fde047";
    for (const b of bullets) {
      ctx.beginPath();
      ctx.arc(b.x, b.y, b.r, 0, Math.PI * 2);
      ctx.fill();
    }

    // 4. 敵ブロックの描画
    for (const en of enemies) {
      const left = en.x - en.w / 2;
      const top = en.y - en.h / 2;
      const hpRatio = clamp(en.hp / en.maxHp, 0, 1);

      ctx.save();
      ctx.fillStyle = en.hitFlash > 0 ? "#fca5a5" : "#dc2626";
      ctx.fillRect(left, top, en.w, en.h);

      // 上部にHPバー
      ctx.fillStyle = "rgba(0, 0, 0, 0.45)";
      ctx.fillRect(left + 6, top + 6, en.w - 12, 6);
      ctx.fillStyle = "#fef08a";
      ctx.fillRect(left + 6, top + 6, (en.w - 12) * hpRatio, 6);

      ctx.strokeStyle = "rgba(255, 255, 255, 0.3)";
      ctx.lineWidth = 1.5;
      ctx.strokeRect(left, top, en.w, en.h);

      ctx.fillStyle = "#ffffff";
      ctx.font = "bold 22px sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(formatNumber(en.hp), en.x, en.y + 6);
      ctx.restore();
    }

    // 5. アイテム（演算子付き）の描画
    for (const it of items) {
      ctx.save();
      let fill = "#10b981";
      let prefix = "+";
      if (it.op === "mul") {
        fill = "#eab308";
        prefix = "×";
      } else if (it.op === "sub") {
        fill = "#be123c";
        prefix = "-";
      }

      ctx.fillStyle = fill;
      ctx.beginPath();
      ctx.arc(it.x, it.y, it.r, 0, Math.PI * 2);
      ctx.fill();

      ctx.strokeStyle = "rgba(255, 255, 255, 0.7)";
      ctx.lineWidth = 2;
      ctx.stroke();

      ctx.fillStyle = it.op === "mul" ? "#0f172a" : "#ffffff";
      ctx.font = "bold 18px sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(prefix + formatNumber(it.value), it.x, it.y + 1);
      ctx.restore();
    }

    // 6. 自機の残像と本体（数字付き）
    for (let i = 0; i < player.trail.length; i++) {
      const t = player.trail[i];
      const alpha = ((i + 1) / player.trail.length) * 0.22;
      ctx.fillStyle = player.following
        ? `rgba(56, 189, 248, ${alpha})`
        : `rgba(148, 163, 184, ${alpha})`;
      ctx.beginPath();
      ctx.arc(t.x, t.y, player.r * ((i + 1) / player.trail.length), 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.save();
    if (player.following) {
      ctx.shadowColor = "#38bdf8";
      ctx.shadowBlur = 14;
    }
    ctx.fillStyle = isGameOver ? "#f87171" : (player.following ? "#0ea5e9" : "#64748b");
    ctx.beginPath();
    ctx.arc(player.x, player.y, player.r, 0, Math.PI * 2);
    ctx.fill();

    ctx.shadowBlur = 0;
    ctx.strokeStyle = "#f8fafc";
    ctx.lineWidth = 2;
    ctx.stroke();

    // 自機の中に現在の数値を表示
    const label = formatNumber(player.power);
    ctx.fillStyle = "#ffffff";
    ctx.font = label.length >= 4 ? "bold 12px sans-serif" : "bold 15px sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(label, player.x, player.y + 1);
    ctx.restore();

    // 7. パーティクル & 浮かぶダメージ/取得テキスト
    for (const p of particles) {
      const alpha = clamp(p.life / p.maxLife, 0, 1);
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.fillStyle = p.color;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    for (const ft of floatingTexts) {
      const alpha = clamp(ft.life / ft.maxLife, 0, 1);
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.fillStyle = ft.color;
      ctx.font = "bold 18px sans-serif";
      ctx.textAlign = "center";
      ctx.fillText(ft.text, ft.x, ft.y);
      ctx.restore();
    }
  }

  // === ゲーム進行管理 ===
  function resetGameState() {
    enemies = [];
    items = [];
    bullets = [];
    particles = [];
    floatingTexts = [];

    player.x = SIZE / 2;
    player.y = (ZONE_TOP + SIZE) / 2;
    player.targetX = player.x;
    player.targetY = player.y;
    player.following = false;
    player.power = 1;
    player.trail = [];

    score = 1;
    kills = 0;
    elapsed = 0;
    fallSpeed = 105;
    spawnTimer = 1.25;
    shotTimer = 0.05;
    defenseFlash = 0;
    isGameOver = false;
    activeTouchId = null;

    updateHud();
    gameoverOverlay.classList.add("d-none");
    newRecordBadge.classList.add("d-none");
    spawnWave(true);
  }

  function triggerGameOver() {
    isGameOver = true;
    player.following = false;
    activeTouchId = null;

    const isNewRecord = score > bestScore;
    if (isNewRecord) {
      bestScore = score;
      saveBestScore(bestScore);
      newRecordBadge.classList.remove("d-none");
    }

    updateHud();
    resultScoreEl.textContent = formatNumber(score);
    resultSubTextEl.textContent = `自己ベスト: ${formatNumber(bestScore)} / 撃破数: ${kills}`;

    const shareText = `『行進2』で最大数値 ${score}（撃破数 ${kills}）を達成しました！`;
    xShareLink.href =
      "https://twitter.com/intent/tweet?url=" +
      encodeURIComponent(SHARE_URL) +
      "&hashtags=" +
      encodeURIComponent(SHARE_HASHTAG) +
      "&text=" +
      encodeURIComponent(shareText);

    gameoverOverlay.classList.remove("d-none");
  }

  function loop(now) {
    if (!isPlaying) return;
    const dt = Math.min(0.05, (now - lastTimestamp) / 1000);
    lastTimestamp = now;

    update(dt);
    draw();
    rafId = requestAnimationFrame(loop);
  }

  function startGame() {
    landingView.classList.add("d-none");
    gameView.classList.remove("d-none");
    resetGameState();
    isPlaying = true;
    lastTimestamp = performance.now();
    if (rafId !== null) cancelAnimationFrame(rafId);
    rafId = requestAnimationFrame(loop);
  }

  function backToLanding() {
    isPlaying = false;
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    gameView.classList.add("d-none");
    landingView.classList.remove("d-none");
  }

  startBtn.addEventListener("click", startGame);
  retryBtn.addEventListener("click", startGame);
  backBtn.addEventListener("click", backToLanding);
})();
