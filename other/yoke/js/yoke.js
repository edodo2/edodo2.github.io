/**
 * 避け（Yoke）ゲーム本体
 *
 * 【連続描画の学習ポイント】
 * 1. requestAnimationFrame(loop) で毎フレーム「update(経過時間)」と「draw()」を回す
 * 2. 経過時間 dt (秒) を使って移動量を計算し、60Hz/120Hz端末でも同じ速度にする
 * 3. Canvas の内部座標(600x600)と CSS の表示サイズを変換してポインタを扱う
 * 4. 安全通路 (Safe Corridor) を維持しながら多様な障害物を生成し、空間切断を防ぐ
 */

(() => {
  "use strict";

  // === 定数定義 ===
  const SIZE = 600;                 // Canvas 論理解像度（正方形 600x600）
  const ZONE_TOP = SIZE * 0.75;     // 下25%の境界線 (y = 450)
  const PLAYER_RADIUS = 12;         // 自機の半径
  const PLAYER_MAX_SPEED = 2400;    // 追従の最高速度 (px/s): 通常操作は即追従しつつ壁ワープを防ぐ
  const BEST_STORAGE_KEY = "yoke_best_seconds_v1";
  const SHARE_URL = "https://edodo2.github.io/other/yoke/";
  const SHARE_HASHTAG = "避け_edodo2";

  // === DOM 参照 ===
  const landingView = document.getElementById("landing-view");
  const gameView = document.getElementById("game-view");
  const startBtn = document.getElementById("start-btn");
  const retryBtn = document.getElementById("retry-btn");
  const backBtn = document.getElementById("back-btn");
  const canvas = document.getElementById("yoke-canvas");
  const ctx = canvas.getContext("2d");

  const timeDisplay = document.getElementById("time-display");
  const bestDisplay = document.getElementById("best-display");
  const gameoverOverlay = document.getElementById("gameover-overlay");
  const resultTimeEl = document.getElementById("result-time");
  const resultBestTextEl = document.getElementById("result-best-text");
  const newRecordBadge = document.getElementById("new-record-badge");
  const xShareLink = document.getElementById("x-share-link");
  const zoneHint = document.getElementById("zone-hint");

  // === ゲーム状態 ===
  const player = {
    x: SIZE / 2,
    y: (ZONE_TOP + SIZE) / 2,
    r: PLAYER_RADIUS,
    targetX: SIZE / 2,
    targetY: (ZONE_TOP + SIZE) / 2,
    following: false,
    trail: [], // 残像描画用の過去座標リスト
  };

  let obstacles = [];
  let corridorX = SIZE / 2;     // 「確実に通れる通路」の中心 X 座標
  let distanceUntilSpawn = 0;   // 次の障害物ウェーブを出すまでの残り縦距離 (px)
  let baseSpeed = 190;          // 現在の落下速度 (px/s)
  let elapsed = 0;              // 生存時間 (秒)
  let bestScore = loadBestScore();
  let isPlaying = false;
  let isGameOver = false;
  let rafId = null;
  let lastTimestamp = 0;
  let activeTouchId = null;     // タッチ操作中の pointerId

  // === ユーティリティ ===
  function loadBestScore() {
    try {
      const raw = localStorage.getItem(BEST_STORAGE_KEY);
      const parsed = raw ? parseFloat(raw) : 0;
      return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
    } catch {
      return 0;
    }
  }

  function saveBestScore(value) {
    try {
      localStorage.setItem(BEST_STORAGE_KEY, value.toFixed(2));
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

  // === 座標変換 & ポインタ制御 ===
  // ブラウザ画面上のイベント座標を Canvas 内部座標 (0..600) に変換する
  function toCanvasPos(e) {
    const rect = canvas.getBoundingClientRect();
    return {
      x: ((e.clientX - rect.left) / rect.width) * SIZE,
      y: ((e.clientY - rect.top) / rect.height) * SIZE,
    };
  }

  // 自機の可動範囲（下25%）に座標が入っているか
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
      // エリア外に出たら即座に固定する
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

  // === 空間を切断しない障害物生成 ===
  // 各ウェーブで必ず通れる安全通路 [corridorX - gapWidth/2, corridorX + gapWidth/2] を確保する
  function spawnObstacleWave() {
    // 経過時間に応じて少しずつ通路幅を狭く・移動を難しくする（ただし自機直径24pxの3倍以上は維持）
    const gapWidth = Math.max(78, 134 - elapsed * 1.1);
    const margin = gapWidth / 2 + 24;

    // 前の通路から一気に端へ飛びすぎない範囲で次の通路中心を決める
    const maxShift = Math.min(180, 110 + elapsed * 1.6);
    corridorX = clamp(
      corridorX + randRange(-maxShift, maxShift),
      margin,
      SIZE - margin
    );

    const safeLeft = corridorX - gapWidth / 2;
    const safeRight = corridorX + gapWidth / 2;

    // 経過時間に応じてバリエーションを解禁して混ぜる
    const patterns = ["wall", "island"];
    if (elapsed >= 3) patterns.push("angled");
    if (elapsed >= 6) patterns.push("orb");
    if (elapsed >= 10) patterns.push("spinner");

    const pattern = patterns[Math.floor(Math.random() * patterns.length)];

    if (pattern === "wall") {
      // パターン1: 左右から伸びる直線バー（定番のイライラ棒ゲート）
      const h = 24;
      const y = -h / 2;
      if (safeLeft > 0) {
        obstacles.push(makeRectObstacle(safeLeft / 2, y, safeLeft, h, 0, "#ef4444"));
      }
      const rightW = SIZE - safeRight;
      if (rightW > 0) {
        obstacles.push(makeRectObstacle(safeRight + rightW / 2, y, rightW, h, 0, "#ef4444"));
      }
      return 145;
    }

    if (pattern === "angled") {
      // パターン2: 斜め壁（安全通路の境界線に被らないよう回転後の横幅を引いて配置）
      const h = 22;
      const angle = randRange(0.24, 0.42) * (Math.random() < 0.5 ? 1 : -1);
      const leftLen = Math.max(40, safeLeft + 40);
      const leftHalfX = (leftLen / 2) * Math.abs(Math.cos(angle)) + (h / 2) * Math.abs(Math.sin(angle));
      const leftHalfY = (leftLen / 2) * Math.abs(Math.sin(angle)) + (h / 2) * Math.abs(Math.cos(angle));

      const rightLen = Math.max(40, (SIZE - safeRight) + 40);
      const rightHalfX = (rightLen / 2) * Math.abs(Math.cos(-angle)) + (h / 2) * Math.abs(Math.sin(-angle));
      const rightHalfY = (rightLen / 2) * Math.abs(Math.sin(-angle)) + (h / 2) * Math.abs(Math.cos(-angle));

      const halfY = Math.max(leftHalfY, rightHalfY);
      const y = -halfY - 6;

      if (safeLeft > 24) {
        obstacles.push(makeRectObstacle(safeLeft - leftHalfX - 2, y, leftLen, h, angle, "#f97316"));
      }
      if (SIZE - safeRight > 24) {
        obstacles.push(makeRectObstacle(safeRight + rightHalfX + 2, y, rightLen, h, -angle, "#f97316"));
      }
      return halfY * 2 + 105;
    }

    if (pattern === "spinner") {
      // パターン3: 回転バー（広い方の空きスペース中央に配置し、安全通路には絶対干渉させない）
      const leftSpace = safeLeft;
      const rightSpace = SIZE - safeRight;
      const useLeft = leftSpace >= rightSpace;
      const space = useLeft ? leftSpace : rightSpace;

      if (space >= 110) {
        const barLen = Math.min(space - 28, randRange(100, 185));
        const cx = useLeft ? space / 2 : safeRight + space / 2;
        const y = -(barLen / 2) - 8;
        const rotSpeed = randRange(1.8, 3.2) * (Math.random() < 0.5 ? 1 : -1);
        obstacles.push({
          type: "rect",
          x: cx,
          y,
          w: barLen,
          h: 18,
          angle: randRange(0, Math.PI),
          rotSpeed,
          vx: 0,
          minX: cx,
          maxX: cx,
          color: "#a855f7",
        });
        return barLen + 90;
      }
      // 十分な余白がない場合は通常の壁へフォールバック
      return spawnFallbackWall(safeLeft, safeRight);
    }

    if (pattern === "orb") {
      // パターン4: 左右に揺れ動く球（安全通路の外側範囲内だけを往復するので通路を塞がない）
      const orbR = randRange(18, 26);
      const y = -orbR - 6;

      if (safeLeft > orbR * 2 + 16) {
        const minX = orbR + 6;
        const maxX = safeLeft - orbR - 4;
        obstacles.push({
          type: "circle",
          x: randRange(minX, maxX),
          y,
          r: orbR,
          vx: randRange(70, 140) * (Math.random() < 0.5 ? 1 : -1),
          minX,
          maxX,
          color: "#ec4899",
        });
      }
      if (SIZE - safeRight > orbR * 2 + 16) {
        const minX = safeRight + orbR + 4;
        const maxX = SIZE - orbR - 6;
        obstacles.push({
          type: "circle",
          x: randRange(minX, maxX),
          y,
          r: orbR,
          vx: randRange(70, 140) * (Math.random() < 0.5 ? 1 : -1),
          minX,
          maxX,
          color: "#ec4899",
        });
      }
      return 125;
    }

    // パターン5 ("island"): 通路を塞がない島ブロック（左右どちらか広い側にブロックを置く）
    const leftSpace = safeLeft;
    const rightSpace = SIZE - safeRight;
    const blockW = randRange(60, 110);
    const blockH = randRange(36, 56);
    const y = -blockH / 2;

    if (leftSpace > blockW + 20) {
      obstacles.push(makeRectObstacle(randRange(blockW / 2 + 8, safeLeft - blockW / 2 - 4), y, blockW, blockH, 0, "#eab308"));
    }
    if (rightSpace > blockW + 20) {
      obstacles.push(makeRectObstacle(randRange(safeRight + blockW / 2 + 4, SIZE - blockW / 2 - 8), y, blockW, blockH, 0, "#eab308"));
    }
    return blockH + 110;
  }

  function spawnFallbackWall(safeLeft, safeRight) {
    const h = 24;
    const y = -h / 2;
    if (safeLeft > 0) obstacles.push(makeRectObstacle(safeLeft / 2, y, safeLeft, h, 0, "#ef4444"));
    const rightW = SIZE - safeRight;
    if (rightW > 0) obstacles.push(makeRectObstacle(safeRight + rightW / 2, y, rightW, h, 0, "#ef4444"));
    return 145;
  }

  function makeRectObstacle(cx, cy, w, h, angle, color) {
    return {
      type: "rect",
      x: cx,
      y: cy,
      w,
      h,
      angle,
      rotSpeed: 0,
      vx: 0,
      minX: cx,
      maxX: cx,
      color,
    };
  }

  // === 当たり判定（円 vs 回転矩形 / 円 vs 円）===
  // 自機（円）を回転矩形のローカル座標系へ逆回転させることで、傾いた壁でも正確に判定できる
  function hitCircleOrientedRect(cx, cy, r, rect) {
    const dx = cx - rect.x;
    const dy = cy - rect.y;
    const cos = Math.cos(-rect.angle);
    const sin = Math.sin(-rect.angle);

    const localX = dx * cos - dy * sin;
    const localY = dx * sin + dy * cos;

    const halfW = rect.w / 2;
    const halfH = rect.h / 2;
    const closestX = clamp(localX, -halfW, halfW);
    const closestY = clamp(localY, -halfH, halfH);

    const distX = localX - closestX;
    const distY = localY - closestY;
    return distX * distX + distY * distY < r * r;
  }

  function hitCircleCircle(cx, cy, r, ob) {
    const dx = cx - ob.x;
    const dy = cy - ob.y;
    const sumR = r + ob.r;
    return dx * dx + dy * dy < sumR * sumR;
  }

  function checkPlayerCollision() {
    for (const ob of obstacles) {
      if (ob.type === "rect") {
        if (hitCircleOrientedRect(player.x, player.y, player.r, ob)) return true;
      } else if (ob.type === "circle") {
        if (hitCircleCircle(player.x, player.y, player.r, ob)) return true;
      }
    }
    return false;
  }

  // === 更新処理 (dt は経過秒数) ===
  function update(dt) {
    if (!isPlaying || isGameOver) return;

    elapsed += dt;
    // 時間経過で落下速度を徐々に上げる（上限あり）
    baseSpeed = Math.min(440, 190 + elapsed * 7.5);

    // 1. 自機の追従移動（サブステップでワープすり抜けを防ぐ）
    if (player.following) {
      const dx = player.targetX - player.x;
      const dy = player.targetY - player.y;
      const dist = Math.hypot(dx, dy);

      if (dist > 0.01) {
        const maxMove = PLAYER_MAX_SPEED * dt;
        const moveDist = Math.min(dist, maxMove);
        const moveX = (dx / dist) * moveDist;
        const moveY = (dy / dist) * moveDist;

        const steps = Math.max(1, Math.ceil(moveDist / (player.r * 0.4)));
        const stepX = moveX / steps;
        const stepY = moveY / steps;

        for (let i = 0; i < steps; i++) {
          player.x += stepX;
          player.y += stepY;
          if (checkPlayerCollision()) {
            triggerGameOver();
            return;
          }
        }
      }
    }

    // 残像の記録
    player.trail.push({ x: player.x, y: player.y });
    if (player.trail.length > 8) player.trail.shift();

    // 2. 障害物の移動・回転と当たり判定
    for (const ob of obstacles) {
      ob.y += baseSpeed * dt;
      if (ob.type === "rect" && ob.rotSpeed !== 0) {
        ob.angle += ob.rotSpeed * dt;
      }
      if (ob.type === "circle" && ob.vx !== 0) {
        ob.x += ob.vx * dt;
        if (ob.x <= ob.minX) {
          ob.x = ob.minX;
          ob.vx = Math.abs(ob.vx);
        } else if (ob.x >= ob.maxX) {
          ob.x = ob.maxX;
          ob.vx = -Math.abs(ob.vx);
        }
      }
    }

    // 画面下へ完全に抜けた障害物を破棄
    obstacles = obstacles.filter((ob) => {
      const margin = ob.type === "rect" ? Math.max(ob.w, ob.h) : ob.r * 2;
      return ob.y - margin < SIZE + 40;
    });

    if (checkPlayerCollision()) {
      triggerGameOver();
      return;
    }

    // 3. 縦距離に応じて次のウェーブを生成
    distanceUntilSpawn -= baseSpeed * dt;
    if (distanceUntilSpawn <= 0) {
      distanceUntilSpawn = spawnObstacleWave();
    }

    timeDisplay.textContent = elapsed.toFixed(2);
  }

  // === 描画処理 ===
  function draw() {
    ctx.clearRect(0, 0, SIZE, SIZE);

    // 1. 背景の薄いグリッド（スピード感が掴みやすくなる）
    ctx.strokeStyle = "rgba(148, 163, 184, 0.08)";
    ctx.lineWidth = 1;
    for (let g = 60; g < SIZE; g += 60) {
      ctx.beginPath();
      ctx.moveTo(g, 0);
      ctx.lineTo(g, SIZE);
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(0, g);
      ctx.lineTo(SIZE, g);
      ctx.stroke();
    }

    // 2. 下25% 自機操作エリアの背景と境界線
    ctx.fillStyle = player.following
      ? "rgba(56, 189, 248, 0.14)"
      : "rgba(59, 130, 246, 0.08)";
    ctx.fillRect(0, ZONE_TOP, SIZE, SIZE - ZONE_TOP);

    ctx.strokeStyle = player.following ? "#38bdf8" : "#64748b";
    ctx.lineWidth = 2;
    ctx.setLineDash([10, 6]);
    ctx.beginPath();
    ctx.moveTo(0, ZONE_TOP);
    ctx.lineTo(SIZE, ZONE_TOP);
    ctx.stroke();
    ctx.setLineDash([]);

    // エリアラベル
    ctx.fillStyle = player.following ? "rgba(125, 211, 252, 0.75)" : "rgba(148, 163, 184, 0.65)";
    ctx.font = "bold 13px sans-serif";
    ctx.textAlign = "left";
    ctx.fillText(
      player.following ? "MOVE ZONE : 追従中" : "MOVE ZONE : 固定中",
      12,
      ZONE_TOP + 20
    );

    // 3. 障害物の描画
    for (const ob of obstacles) {
      ctx.save();
      ctx.translate(ob.x, ob.y);
      if (ob.type === "rect") {
        ctx.rotate(ob.angle);
        ctx.fillStyle = ob.color;
        ctx.fillRect(-ob.w / 2, -ob.h / 2, ob.w, ob.h);
        ctx.strokeStyle = "rgba(255, 255, 255, 0.25)";
        ctx.lineWidth = 1.5;
        ctx.strokeRect(-ob.w / 2, -ob.h / 2, ob.w, ob.h);
      } else if (ob.type === "circle") {
        ctx.fillStyle = ob.color;
        ctx.beginPath();
        ctx.arc(0, 0, ob.r, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = "rgba(255, 255, 255, 0.3)";
        ctx.lineWidth = 2;
        ctx.stroke();
      }
      ctx.restore();
    }

    // 4. 自機の残像描画
    for (let i = 0; i < player.trail.length; i++) {
      const t = player.trail[i];
      const alpha = ((i + 1) / player.trail.length) * 0.25;
      ctx.fillStyle = player.following
        ? `rgba(56, 189, 248, ${alpha})`
        : `rgba(148, 163, 184, ${alpha})`;
      ctx.beginPath();
      ctx.arc(t.x, t.y, player.r * ((i + 1) / player.trail.length), 0, Math.PI * 2);
      ctx.fill();
    }

    // 5. 自機本体の描画
    ctx.save();
    if (player.following) {
      ctx.shadowColor = "#38bdf8";
      ctx.shadowBlur = 14;
    }
    ctx.fillStyle = isGameOver ? "#f87171" : (player.following ? "#38bdf8" : "#94a3b8");
    ctx.beginPath();
    ctx.arc(player.x, player.y, player.r, 0, Math.PI * 2);
    ctx.fill();

    // 中心のコアと外枠
    ctx.shadowBlur = 0;
    ctx.strokeStyle = "#f8fafc";
    ctx.lineWidth = 2;
    ctx.stroke();

    // 固定中を示す外側のリング
    if (!player.following && !isGameOver) {
      ctx.strokeStyle = "rgba(226, 232, 240, 0.55)";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(player.x, player.y, player.r + 6, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();
  }

  // === ゲーム進行管理 ===
  function resetGameState() {
    obstacles = [];
    corridorX = SIZE / 2;
    distanceUntilSpawn = 40;
    baseSpeed = 190;
    elapsed = 0;
    isGameOver = false;
    activeTouchId = null;

    player.x = SIZE / 2;
    player.y = (ZONE_TOP + SIZE) / 2;
    player.targetX = player.x;
    player.targetY = player.y;
    player.following = false;
    player.trail = [];

    timeDisplay.textContent = "0.00";
    bestDisplay.textContent = bestScore.toFixed(2);
    gameoverOverlay.classList.add("d-none");
    newRecordBadge.classList.add("d-none");
    zoneHint.textContent = "青いエリア内にポインタ／指を入れると自機が追従します（外では固定）";
  }

  function triggerGameOver() {
    isGameOver = true;
    player.following = false;
    activeTouchId = null;

    const finalSec = elapsed;
    const isNewRecord = finalSec > bestScore;
    if (isNewRecord) {
      bestScore = finalSec;
      saveBestScore(bestScore);
      bestDisplay.textContent = bestScore.toFixed(2);
      newRecordBadge.classList.remove("d-none");
    }

    const formatted = finalSec.toFixed(2);
    timeDisplay.textContent = formatted;
    resultTimeEl.textContent = formatted;
    resultBestTextEl.textContent = `自己ベスト: ${bestScore.toFixed(2)} 秒`;

    const shareText = `『避け』で ${formatted} 秒生き残りました！`;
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
