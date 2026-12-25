// Wifzy-only living interactive Canvas 2D theme worlds:
//   - forest (/green, /forest, /jungle): layered rainforest canopy, gnarled bark limbs,
//     veined tropical leaves, spring-physics hanging vines & algae/moss, god-rays, mist, fireflies
//   - ocean (/ocean, /sea, /deep, /abyss): shimmering caustics, pulsing jellyfish that jet away,
//     swaying kelp, rising bubble streams, cursor-swirled bioluminescent plankton
//   - space (/space, /cosmos, /galaxy, /stars): drifting nebulae, ringed planet/crescent moon,
//     3-depth parallax starfield, cursor constellation threads, click-to-launch shooting stars
//   - ember (/ember, /fire, /campfire, /hearth): warm hearth glow, curling smoke wisps,
//     turbulent cooling ember sparks fanned by cursor velocity, click spark bursts

const ACTIVE_WORLDS = new Set(["forest", "ocean", "space", "ember"]);

let activeWorld = null;
let activeMode = "dark";
let bgCanvas = null;
let bgCtx = null;
let fgCanvas = null;
let fgCtx = null;
let rafId = 0;
let vw = 0;
let vh = 0;
let dpr = 1;
let lastTime = 0;
let elapsed = 0;
let worldState = null;

const pointer = {
  x: -9999,
  y: -9999,
  vx: 0,
  vy: 0,
  lastX: -9999,
  lastY: -9999,
  lastT: 0,
  inside: false,
  nx: 0,
  ny: 0,
};

function prefersReducedMotion() {
  return Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)").matches);
}

function rand(min, max) {
  return min + Math.random() * (max - min);
}

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function ensureCanvases() {
  if (!bgCanvas || !bgCanvas.isConnected) {
    bgCanvas = document.createElement("canvas");
    bgCanvas.id = "wifzyWorldCanvas";
    bgCanvas.className = "wifzy-world-canvas is-bg";
    bgCanvas.setAttribute("aria-hidden", "true");
    document.body.insertBefore(bgCanvas, document.body.firstChild);
    bgCtx = bgCanvas.getContext("2d");
  }
  if (activeWorld === "forest") {
    if (!fgCanvas || !fgCanvas.isConnected) {
      fgCanvas = document.createElement("canvas");
      fgCanvas.id = "wifzyWorldFgCanvas";
      fgCanvas.className = "wifzy-world-canvas is-fg";
      fgCanvas.setAttribute("aria-hidden", "true");
      document.body.appendChild(fgCanvas);
      fgCtx = fgCanvas.getContext("2d");
    }
  } else if (fgCanvas) {
    fgCanvas.remove();
    fgCanvas = null;
    fgCtx = null;
  }
  resizeCanvases();
}

function resizeCanvases() {
  vw = window.innerWidth;
  vh = window.innerHeight;
  dpr = Math.min(window.devicePixelRatio || 1, 2);
  if (bgCanvas && bgCtx) {
    bgCanvas.width = Math.max(1, Math.round(vw * dpr));
    bgCanvas.height = Math.max(1, Math.round(vh * dpr));
    bgCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  if (fgCanvas && fgCtx) {
    fgCanvas.width = Math.max(1, Math.round(vw * dpr));
    fgCanvas.height = Math.max(1, Math.round(vh * dpr));
    fgCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
}

/* ==================== FOREST (RAINFOREST) ==================== */
function makePendulumChain(anchorX, anchorY, segCount, segLen, kind) {
  const pts = [];
  for (let i = 0; i <= segCount; i += 1) {
    pts.push({
      x: anchorX + Math.sin(i * 0.45) * 2,
      y: anchorY + i * segLen,
      px: anchorX + Math.sin(i * 0.45) * 2,
      py: anchorY + i * segLen,
    });
  }
  const leaves = [];
  if (kind === "vine") {
    for (let i = 1; i < segCount; i += 1) {
      if (Math.random() < 0.85) {
        leaves.push({
          idx: i,
          side: i % 2 === 0 ? 1 : -1,
          len: rand(12, 22) * (1 - (i / segCount) * 0.35),
          wid: rand(4.5, 8.5) * (1 - (i / segCount) * 0.3),
          angle: rand(0.55, 1.05),
          shade: Math.floor(rand(0, 3)),
        });
      }
    }
  }
  return {
    ax: anchorX,
    ay: anchorY,
    segLen,
    pts,
    kind,
    leaves,
    phase: rand(0, Math.PI * 2),
    swayAmp: rand(0.5, 1.15),
    thickness: kind === "vine" ? rand(1.9, 3.0) : rand(0.9, 1.8),
    tufts:
      kind === "moss"
        ? Array.from({ length: Math.max(3, Math.floor(segCount * 0.75)) }, (_, k) => ({
            idx: clamp(Math.floor(rand(1, segCount)), 1, segCount - 1),
            side: k % 2 === 0 ? 1 : -1,
            len: rand(10, 24),
            curl: rand(4, 11),
          }))
        : [],
  };
}

function makeBranchTree(side) {
  // side: -1 left, +1 right
  const isLeft = side < 0;
  const edgeX = isLeft ? -18 : vw + 18;
  const dir = isLeft ? 1 : -1;
  const reach = clamp(vw * 0.27, 175, 360);

  const mainPts = [
    { x: edgeX, y: rand(18, 42) },
    { x: edgeX + dir * reach * 0.28, y: rand(48, 86) },
    { x: edgeX + dir * reach * 0.62, y: rand(26, 62) },
    { x: edgeX + dir * reach * 0.96, y: rand(6, 26) },
  ];

  const subBranches = [
    {
      pts: [
        { x: edgeX, y: rand(105, 138) },
        { x: edgeX + dir * reach * 0.22, y: rand(88, 114) },
        { x: edgeX + dir * reach * 0.48, y: rand(48, 72) },
      ],
      w: 11,
    },
    {
      pts: [
        { x: edgeX + dir * reach * 0.26, y: mainPts[1].y },
        { x: edgeX + dir * reach * 0.4, y: rand(104, 132) },
        { x: edgeX + dir * reach * 0.62, y: rand(122, 152) },
      ],
      w: 7,
    },
    {
      pts: [
        { x: edgeX + dir * reach * 0.56, y: mainPts[2].y + 8 },
        { x: edgeX + dir * reach * 0.72, y: rand(76, 98) },
        { x: edgeX + dir * reach * 0.88, y: rand(68, 86) },
      ],
      w: 5.5,
    },
    {
      pts: [
        { x: edgeX, y: rand(175, 225) },
        { x: edgeX + dir * rand(38, 62), y: rand(168, 198) },
        { x: edgeX + dir * rand(72, 108), y: rand(142, 174) },
      ],
      w: 6.5,
    },
  ];

  // Sample bark grain striation offsets
  const leaves = [];
  const sampleAlong = (pts, count, scaleMin, scaleMax, isMonsteraChance) => {
    for (let i = 0; i < count; i += 1) {
      const t = rand(0.05, 0.96);
      const seg = Math.min(pts.length - 2, Math.floor(t * (pts.length - 1)));
      const lt = t * (pts.length - 1) - seg;
      const a = pts[seg];
      const b = pts[seg + 1];
      const lx = a.x + (b.x - a.x) * lt + rand(-14, 14);
      const ly = a.y + (b.y - a.y) * lt + rand(-10, 14);
      leaves.push({
        x: lx,
        y: ly,
        angle: isLeft ? rand(0.4, 2.5) : rand(-2.5, -0.4),
        len: rand(scaleMin, scaleMax),
        wid: rand(scaleMin * 0.34, scaleMax * 0.44),
        shade: Math.floor(rand(0, 4)),
        monstera: Math.random() < isMonsteraChance,
        depth: Math.random() < 0.35 ? 0 : 1,
        swayPhase: rand(0, Math.PI * 2),
      });
    }
  };
  sampleAlong(mainPts, 24, 28, 56, 0.22);
  subBranches.forEach((sb) => sampleAlong(sb.pts, 10, 22, 44, 0.16));

  // Build spring-physics vines & Spanish-moss curtains anchored along branches
  const chains = [];
  const vineFrac = [0.12, 0.28, 0.44, 0.64, 0.84];
  vineFrac.forEach((f, vi) => {
    const seg = Math.min(mainPts.length - 2, Math.floor(f * (mainPts.length - 1)));
    const lt = f * (mainPts.length - 1) - seg;
    const ax = mainPts[seg].x + (mainPts[seg + 1].x - mainPts[seg].x) * lt;
    const ay = mainPts[seg].y + (mainPts[seg + 1].y - mainPts[seg].y) * lt;
    const segCount = Math.floor(rand(9, 15)) - Math.floor(vi * 0.8);
    const segLen = clamp(vh * rand(0.032, 0.044), 16, 30);
    chains.push(makePendulumChain(ax, ay, Math.max(6, segCount), segLen, "vine"));
  });

  // Lower edge hanging liana
  chains.push(
    makePendulumChain(
      edgeX + dir * rand(22, 46),
      rand(155, 195),
      11,
      clamp(vh * 0.036, 18, 28),
      "vine"
    )
  );

  // Soft dense filamentous moss / algae curtains hanging delicately between vines
  const mossCount = vw < 640 ? 9 : 14;
  for (let i = 0; i < mossCount; i += 1) {
    const f = rand(0.04, 0.94);
    const seg = Math.min(mainPts.length - 2, Math.floor(f * (mainPts.length - 1)));
    const lt = f * (mainPts.length - 1) - seg;
    const ax = mainPts[seg].x + (mainPts[seg + 1].x - mainPts[seg].x) * lt + rand(-8, 8);
    const ay = mainPts[seg].y + (mainPts[seg + 1].y - mainPts[seg].y) * lt + rand(-2, 6);
    const segCount = Math.floor(rand(7, 13));
    const segLen = clamp(vh * rand(0.022, 0.034), 12, 22);
    chains.push(makePendulumChain(ax, ay, segCount, segLen, "moss"));
  }

  return { mainPts, subBranches, leaves, chains, isLeft };
}

function initForest() {
  const fireflyCount = vw < 640 ? 22 : 38;
  const rays = Array.from({ length: 5 }, (_, i) => ({
    x: vw * (0.08 + i * 0.21) + rand(-40, 40),
    w: rand(75, 165),
    skew: rand(0.18, 0.34),
    phase: rand(0, Math.PI * 2),
    alpha: rand(0.045, 0.09),
  }));
  const mist = Array.from({ length: 7 }, (_, i) => ({
    x: (vw / 6) * i + rand(-60, 60),
    y: vh - rand(-10, 120),
    rx: rand(190, 340),
    ry: rand(65, 125),
    vx: rand(6, 16) * (i % 2 === 0 ? 1 : -1),
    phase: rand(0, Math.PI * 2),
  }));
  const motes = Array.from({ length: fireflyCount }, () => ({
    x: rand(0, vw),
    y: rand(0, vh),
    vx: rand(-10, 10),
    vy: rand(-12, 4),
    r: rand(1.4, 3.4),
    phase: rand(0, Math.PI * 2),
    speed: rand(1.2, 2.8),
  }));
  return {
    leftTree: makeBranchTree(-1),
    rightTree: makeBranchTree(1),
    rays,
    mist,
    motes,
    gust: 0,
  };
}

function drawSmoothCurve(ctx, pts) {
  if (pts.length < 2) return;
  ctx.beginPath();
  ctx.moveTo(pts[0].x, pts[0].y);
  for (let i = 1; i < pts.length - 1; i += 1) {
    const mx = (pts[i].x + pts[i + 1].x) * 0.5;
    const my = (pts[i].y + pts[i + 1].y) * 0.5;
    ctx.quadraticCurveTo(pts[i].x, pts[i].y, mx, my);
  }
  const last = pts[pts.length - 1];
  ctx.lineTo(last.x, last.y);
}

function drawRealisticLeaf(ctx, x, y, angle, len, wid, fill, veinColor, rimColor, monstera = false) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);

  ctx.beginPath();
  ctx.moveTo(0, 0);
  if (monstera && len > 26) {
    // Organic split tropical monstera-inspired silhouette
    ctx.bezierCurveTo(wid * 0.9, -len * 0.14, wid * 1.15, -len * 0.34, wid * 0.92, -len * 0.44);
    ctx.lineTo(wid * 0.32, -len * 0.46);
    ctx.lineTo(wid * 0.95, -len * 0.56);
    ctx.bezierCurveTo(wid * 1.0, -len * 0.78, wid * 0.52, -len * 0.94, 0, -len);
    ctx.bezierCurveTo(-wid * 0.52, -len * 0.94, -wid * 1.0, -len * 0.78, -wid * 0.95, -len * 0.56);
    ctx.lineTo(-wid * 0.32, -len * 0.46);
    ctx.lineTo(-wid * 0.92, -len * 0.44);
    ctx.bezierCurveTo(-wid * 1.15, -len * 0.34, -wid * 0.9, -len * 0.14, 0, 0);
  } else {
    ctx.bezierCurveTo(wid * 1.05, -len * 0.24, wid * 0.88, -len * 0.72, 0, -len);
    ctx.bezierCurveTo(-wid * 0.88, -len * 0.72, -wid * 1.05, -len * 0.24, 0, 0);
  }
  ctx.closePath();

  const grad = ctx.createLinearGradient(0, 0, wid * 0.5, -len);
  grad.addColorStop(0, fill.base);
  grad.addColorStop(0.6, fill.mid);
  grad.addColorStop(1, fill.tip);
  ctx.fillStyle = grad;
  ctx.fill();

  // Subtle sunlit/moonlit upper edge rim
  ctx.strokeStyle = rimColor;
  ctx.lineWidth = 0.7;
  ctx.stroke();

  // Delicate center midrib & lateral veins
  ctx.beginPath();
  ctx.moveTo(0, -1);
  ctx.quadraticCurveTo(wid * 0.08, -len * 0.5, 0, -len * 0.92);
  ctx.strokeStyle = veinColor;
  ctx.lineWidth = Math.max(0.55, len * 0.025);
  ctx.stroke();

  if (len > 22) {
    ctx.lineWidth = 0.45;
    for (let v = 0.24; v < 0.82; v += 0.2) {
      const vy = -len * v;
      const vwSpan = wid * (0.68 - Math.abs(v - 0.46) * 0.9);
      ctx.beginPath();
      ctx.moveTo(0, vy);
      ctx.quadraticCurveTo(vwSpan * 0.45, vy - 2, vwSpan * 0.75, vy - 5.5);
      ctx.moveTo(0, vy);
      ctx.quadraticCurveTo(-vwSpan * 0.45, vy - 2, -vwSpan * 0.75, vy - 5.5);
      ctx.stroke();
    }
  }
  ctx.restore();
}

function drawTaperedBarkBranch(ctx, pts, baseW, tipW, palette) {
  const samples = 22;
  const evalPt = (t) => {
    const n = pts.length - 1;
    const f = t * n;
    const i = Math.min(n - 1, Math.floor(f));
    const lt = f - i;
    const a = pts[i];
    const b = pts[i + 1];
    return {
      x: a.x + (b.x - a.x) * lt,
      y: a.y + (b.y - a.y) * lt,
    };
  };
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  for (let s = 0; s < samples; s += 1) {
    const t0 = s / samples;
    const t1 = (s + 1) / samples;
    const p0 = evalPt(t0);
    const p1 = evalPt(t1);
    const w = baseW + (tipW - baseW) * t0;

    // Dark bark shadow underside
    ctx.beginPath();
    ctx.moveTo(p0.x, p0.y + 1.5);
    ctx.lineTo(p1.x, p1.y + 1.5);
    ctx.strokeStyle = palette.barkDark;
    ctx.lineWidth = w + 1.4;
    ctx.stroke();

    // Main woody core
    ctx.beginPath();
    ctx.moveTo(p0.x, p0.y);
    ctx.lineTo(p1.x, p1.y);
    ctx.strokeStyle = palette.bark;
    ctx.lineWidth = w;
    ctx.stroke();

    // Subtle bark striation / ridge
    if (w > 4.5 && s % 2 === 0) {
      ctx.beginPath();
      ctx.moveTo(p0.x, p0.y - w * 0.14);
      ctx.lineTo(p1.x, p1.y - w * 0.1);
      ctx.strokeStyle = palette.barkHi;
      ctx.lineWidth = Math.max(1, w * 0.22);
      ctx.stroke();
    }

    // Soft velvety moss clinging to the upper ridge
    if (t0 < 0.78 && Math.sin(s * 1.9) > -0.25) {
      ctx.beginPath();
      ctx.moveTo(p0.x, p0.y - w * 0.38);
      ctx.lineTo(p1.x, p1.y - w * 0.34);
      ctx.strokeStyle = palette.mossTop;
      ctx.lineWidth = Math.max(1.8, w * 0.38);
      ctx.stroke();
    }
  }
}

function getForestPalette(isLight) {
  if (isLight) {
    return {
      barkDark: "#382618",
      bark: "#58402b",
      barkHi: "#7a5e44",
      mossTop: "rgba(92, 126, 68, 0.78)",
      vine: "#3f633c",
      algae: "rgba(104, 134, 86, 0.56)",
      mossStrand: "rgba(120, 146, 98, 0.48)",
      ray: "242, 240, 212",
      mist: "234, 240, 226",
      vein: "rgba(218, 232, 200, 0.36)",
      rim: "rgba(42, 68, 38, 0.22)",
      firefly: "204, 184, 78",
      leaves: [
        { base: "#2d4c2a", mid: "#3f683a", tip: "#5c8852" },
        { base: "#365930", mid: "#4b7542", tip: "#6e9960" },
        { base: "#456838", mid: "#5c844c", tip: "#80a86b" },
        { base: "#274024", mid: "#365632", tip: "#4d7044" },
      ],
    };
  }
  return {
    barkDark: "#100c08",
    bark: "#291e15",
    barkHi: "#443426",
    mossTop: "rgba(68, 102, 58, 0.72)",
    vine: "#2a4a2b",
    algae: "rgba(92, 124, 80, 0.5)",
    mossStrand: "rgba(76, 108, 66, 0.44)",
    ray: "194, 216, 178",
    mist: "34, 54, 38",
    vein: "rgba(164, 198, 152, 0.22)",
    rim: "rgba(122, 168, 114, 0.16)",
    firefly: "224, 232, 142",
    leaves: [
      { base: "#122414", mid: "#213c22", tip: "#385e36" },
      { base: "#183019", mid: "#2a4d29", tip: "#467040" },
      { base: "#223f21", mid: "#345e31", tip: "#58824c" },
      { base: "#0e1d10", mid: "#19301b", tip: "#2b4a2b" },
    ],
  };
}

function stepForestChains(chains, dt, gust) {
  for (let c = 0; c < chains.length; c += 1) {
    const ch = chains[c];
    const wind =
      Math.sin(elapsed * 0.9 + ch.phase) * 28 * ch.swayAmp +
      Math.sin(elapsed * 2.1 + ch.phase * 1.7) * 12 +
      gust * 180;
    for (let i = 1; i < ch.pts.length; i += 1) {
      const p = ch.pts[i];
      const vx = (p.x - p.px) * 0.92;
      const vy = (p.y - p.py) * 0.92;
      p.px = p.x;
      p.py = p.y;
      let ax = wind * (i / ch.pts.length);
      let ay = 540;
      if (pointer.inside) {
        const dx = p.x - pointer.x;
        const dy = p.y - pointer.y;
        const dist = Math.hypot(dx, dy);
        if (dist < 105 && dist > 0.01) {
          const push = (1 - dist / 105) * 950;
          ax += (dx / dist) * push + pointer.vx * 0.65;
          ay += (dy / dist) * push * 0.3;
        }
      }
      p.x += vx + ax * dt * dt;
      p.y += vy + ay * dt * dt;
    }
    // Distance constraints (3 passes keep chains crisp & springy)
    for (let it = 0; it < 3; it += 1) {
      ch.pts[0].x = ch.ax;
      ch.pts[0].y = ch.ay;
      for (let i = 1; i < ch.pts.length; i += 1) {
        const a = ch.pts[i - 1];
        const b = ch.pts[i];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const d = Math.hypot(dx, dy) || 0.0001;
        const diff = (d - ch.segLen) / d;
        if (i === 1) {
          b.x -= dx * diff;
          b.y -= dy * diff;
        } else {
          a.x += dx * diff * 0.28;
          a.y += dy * diff * 0.28;
          b.x -= dx * diff * 0.72;
          b.y -= dy * diff * 0.72;
        }
      }
    }
  }
}

function drawForest(dt) {
  const isLight = activeMode === "light";
  const pal = getForestPalette(isLight);
  const s = worldState;
  s.gust *= Math.pow(0.25, dt);

  // ---- Background canvas: volumetric god-rays, bottom mist, drifting fireflies/pollen ----
  bgCtx.clearRect(0, 0, vw, vh);

  // God-rays filtering through upper canopy
  s.rays.forEach((ray) => {
    const pulse = 0.72 + 0.28 * Math.sin(elapsed * 0.45 + ray.phase);
    const alpha = ray.alpha * pulse * (isLight ? 1.55 : 1.0);
    const topX = ray.x + Math.sin(elapsed * 0.16 + ray.phase) * 28;
    const botX = topX + vh * ray.skew;
    const g = bgCtx.createLinearGradient(topX, 0, botX, vh * 0.92);
    g.addColorStop(0, `rgba(${pal.ray}, ${alpha.toFixed(3)})`);
    g.addColorStop(0.55, `rgba(${pal.ray}, ${(alpha * 0.38).toFixed(3)})`);
    g.addColorStop(1, `rgba(${pal.ray}, 0)`);
    bgCtx.fillStyle = g;
    bgCtx.beginPath();
    bgCtx.moveTo(topX - ray.w * 0.32, -20);
    bgCtx.lineTo(topX + ray.w * 0.42, -20);
    bgCtx.lineTo(botX + ray.w * 1.15, vh + 20);
    bgCtx.lineTo(botX - ray.w * 0.35, vh + 20);
    bgCtx.closePath();
    bgCtx.fill();
  });

  // Soft curling rainforest mist along bottom edge
  s.mist.forEach((m) => {
    m.x += m.vx * dt;
    if (m.x < -m.rx) m.x = vw + m.rx;
    if (m.x > vw + m.rx) m.x = -m.rx;
    const alpha = (isLight ? 0.26 : 0.22) * (0.8 + 0.2 * Math.sin(elapsed * 0.3 + m.phase));
    const mg = bgCtx.createRadialGradient(m.x, m.y, 12, m.x, m.y, m.rx);
    mg.addColorStop(0, `rgba(${pal.mist}, ${alpha.toFixed(3)})`);
    mg.addColorStop(1, `rgba(${pal.mist}, 0)`);
    bgCtx.fillStyle = mg;
    bgCtx.beginPath();
    bgCtx.ellipse(m.x, m.y, m.rx, m.ry, 0, 0, Math.PI * 2);
    bgCtx.fill();
  });

  // Drifting glowing fireflies (dark) / sunlit pollen motes (light)
  s.motes.forEach((m) => {
    m.vx += rand(-6, 6) * dt;
    m.vy += rand(-6, 6) * dt;
    if (pointer.inside) {
      const dx = m.x - pointer.x;
      const dy = m.y - pointer.y;
      const d = Math.hypot(dx, dy);
      if (d < 120 && d > 0.1) {
        const push = (1 - d / 120) * 140 * dt;
        m.vx += (dx / d) * push;
        m.vy += (dy / d) * push;
      }
    }
    m.vx = clamp(m.vx * 0.985, -36, 36);
    m.vy = clamp(m.vy * 0.985, -36, 36);
    m.x += m.vx * dt;
    m.y += m.vy * dt;
    if (m.x < -12) m.x = vw + 12;
    if (m.x > vw + 12) m.x = -12;
    if (m.y < -12) m.y = vh + 12;
    if (m.y > vh + 12) m.y = -12;

    const glow = 0.25 + 0.75 * Math.pow(0.5 + 0.5 * Math.sin(elapsed * m.speed + m.phase), 2.2);
    const rg = bgCtx.createRadialGradient(m.x, m.y, 0.2, m.x, m.y, m.r * (isLight ? 3.0 : 4.6));
    rg.addColorStop(0, `rgba(${pal.firefly}, ${(glow * (isLight ? 0.72 : 0.95)).toFixed(3)})`);
    rg.addColorStop(0.35, `rgba(${pal.firefly}, ${(glow * 0.34).toFixed(3)})`);
    rg.addColorStop(1, `rgba(${pal.firefly}, 0)`);
    bgCtx.fillStyle = rg;
    bgCtx.beginPath();
    bgCtx.arc(m.x, m.y, m.r * (isLight ? 3.0 : 4.6), 0, Math.PI * 2);
    bgCtx.fill();
  });

  // ---- Foreground canvas: gnarled bark limbs, layered foliage, spring-physics vines & moss ----
  if (!fgCtx) return;
  fgCtx.clearRect(0, 0, vw, vh);
  [s.leftTree, s.rightTree].forEach((tree) => {
    stepForestChains(tree.chains, dt, s.gust);

    // 1. Back-layer soft canopy foliage
    tree.leaves.forEach((lf) => {
      if (lf.depth !== 0) return;
      const sway = Math.sin(elapsed * 0.9 + lf.swayPhase) * 0.06;
      fgCtx.save();
      fgCtx.globalAlpha = 0.62;
      drawRealisticLeaf(
        fgCtx,
        lf.x,
        lf.y,
        lf.angle + sway,
        lf.len,
        lf.wid,
        pal.leaves[3],
        pal.vein,
        pal.rim,
        lf.monstera
      );
      fgCtx.restore();
    });

    // 2. Trailing Spanish moss & filamentous algae strands (behind woody bark)
    tree.chains.forEach((ch) => {
      if (ch.kind !== "moss") return;
      drawSmoothCurve(fgCtx, ch.pts);
      fgCtx.strokeStyle = pal.algae;
      fgCtx.lineWidth = ch.thickness;
      fgCtx.lineCap = "round";
      fgCtx.stroke();
      ch.tufts.forEach((tf) => {
        const p = ch.pts[tf.idx];
        if (!p) return;
        fgCtx.beginPath();
        fgCtx.moveTo(p.x, p.y);
        fgCtx.quadraticCurveTo(
          p.x + tf.side * tf.curl,
          p.y + tf.len * 0.5,
          p.x + tf.side * (tf.curl * 0.35),
          p.y + tf.len
        );
        fgCtx.strokeStyle = pal.mossStrand;
        fgCtx.lineWidth = 0.95;
        fgCtx.stroke();
      });
    });

    // 3. Spring-physics leafy jungle vines
    tree.chains.forEach((ch) => {
      if (ch.kind !== "vine") return;
      drawSmoothCurve(fgCtx, ch.pts);
      fgCtx.strokeStyle = pal.vine;
      fgCtx.lineWidth = ch.thickness;
      fgCtx.lineCap = "round";
      fgCtx.stroke();
      ch.leaves.forEach((lf) => {
        const p = ch.pts[lf.idx];
        const prev = ch.pts[lf.idx - 1];
        if (!p || !prev) return;
        const tangent = Math.atan2(p.y - prev.y, p.x - prev.x);
        const angle = tangent + Math.PI * 0.5 + lf.side * lf.angle;
        drawRealisticLeaf(
          fgCtx,
          p.x,
          p.y,
          angle,
          lf.len,
          lf.wid,
          pal.leaves[lf.shade],
          pal.vein,
          pal.rim,
          false
        );
      });
    });

    // 4. Gnarled woody bark limbs & secondary twigs
    tree.subBranches.forEach((sb) => drawTaperedBarkBranch(fgCtx, sb.pts, sb.w, 2.2, pal));
    drawTaperedBarkBranch(fgCtx, tree.mainPts, 20, 3.2, pal);

    // 5. Crisp foreground veined tropical & monstera leaves
    tree.leaves.forEach((lf) => {
      if (lf.depth !== 1) return;
      const sway = Math.sin(elapsed * 1.15 + lf.swayPhase) * 0.08 + s.gust * 0.12;
      drawRealisticLeaf(
        fgCtx,
        lf.x,
        lf.y,
        lf.angle + sway,
        lf.len,
        lf.wid,
        pal.leaves[lf.shade],
        pal.vein,
        pal.rim,
        lf.monstera
      );
    });
  });
}

/* ==================== OCEAN (BIOLUMINESCENT REEF) ==================== */
function initOcean() {
  const jellyCount = vw < 640 ? 3 : 5;
  const jellies = Array.from({ length: jellyCount }, () => ({
    x: rand(vw * 0.08, vw * 0.92),
    y: rand(vh * 0.18, vh * 0.82),
    vx: rand(-14, 14),
    vy: rand(-18, -8),
    r: rand(18, 34),
    phase: rand(0, Math.PI * 2),
    hue: rand(176, 208),
    tentacles: Math.floor(rand(5, 8)),
  }));
  const kelp = [];
  const kelpCols = [0.02, 0.055, 0.09, 0.91, 0.945, 0.98];
  kelpCols.forEach((fc) => {
    kelp.push({
      x: vw * fc,
      h: rand(vh * 0.18, vh * 0.36),
      w: rand(11, 20),
      phase: rand(0, Math.PI * 2),
      swayOffset: 0,
    });
  });
  const bubbles = Array.from({ length: vw < 640 ? 18 : 34 }, () => ({
    x: rand(0, vw),
    y: rand(0, vh),
    r: rand(2, 6),
    vy: rand(18, 46),
    phase: rand(0, Math.PI * 2),
  }));
  const caustics = Array.from({ length: 6 }, (_, i) => ({
    x: (vw / 5) * i + rand(-30, 30),
    w: rand(60, 140),
    phase: rand(0, Math.PI * 2),
  }));
  return { jellies, kelp, bubbles, caustics, plankton: [], ripples: [] };
}

function drawOcean(dt) {
  const isLight = activeMode === "light";
  const s = worldState;
  bgCtx.clearRect(0, 0, vw, vh);

  // Shimmering underwater caustic light shafts
  s.caustics.forEach((c) => {
    const wave = Math.sin(elapsed * 0.65 + c.phase) * 38;
    const alpha = (isLight ? 0.14 : 0.065) * (0.65 + 0.35 * Math.sin(elapsed * 1.1 + c.phase));
    const x = c.x + wave;
    const g = bgCtx.createLinearGradient(x, 0, x + 70, vh * 0.85);
    g.addColorStop(0, `rgba(${isLight ? "236,248,250" : "118,194,206"}, ${alpha.toFixed(3)})`);
    g.addColorStop(1, "rgba(118,194,206,0)");
    bgCtx.fillStyle = g;
    bgCtx.beginPath();
    bgCtx.moveTo(x - c.w * 0.3, -10);
    bgCtx.lineTo(x + c.w * 0.4, -10);
    bgCtx.lineTo(x + c.w * 1.25, vh);
    bgCtx.lineTo(x - c.w * 0.25, vh);
    bgCtx.closePath();
    bgCtx.fill();
  });

  // Swirling kelp / seagrass framing bottom corners
  s.kelp.forEach((k) => {
    const targetPush =
      pointer.inside && pointer.y > vh - k.h - 60 && Math.abs(pointer.x - k.x) < 120
        ? Math.sign(k.x - pointer.x || 1) * (1 - Math.abs(pointer.x - k.x) / 120) * 55
        : 0;
    k.swayOffset += (targetPush - k.swayOffset) * Math.min(1, dt * 4);
    const tipX = k.x + Math.sin(elapsed * 1.1 + k.phase) * 28 + k.swayOffset;
    const midX = k.x + Math.sin(elapsed * 0.9 + k.phase - 0.8) * 14 + k.swayOffset * 0.5;
    bgCtx.beginPath();
    bgCtx.moveTo(k.x - k.w * 0.4, vh + 8);
    bgCtx.quadraticCurveTo(midX - k.w * 0.5, vh - k.h * 0.5, tipX, vh - k.h);
    bgCtx.quadraticCurveTo(midX + k.w * 0.5, vh - k.h * 0.5, k.x + k.w * 0.4, vh + 8);
    bgCtx.closePath();
    bgCtx.fillStyle = isLight ? "rgba(32, 106, 104, 0.22)" : "rgba(18, 72, 76, 0.34)";
    bgCtx.fill();
  });

  // Translucent pulsing jellyfish that gently jet away from cursor
  s.jellies.forEach((j) => {
    const pulse = Math.sin(elapsed * 2.1 + j.phase);
    const thrust = Math.max(0, pulse) * 16;
    if (pointer.inside) {
      const dx = j.x - pointer.x;
      const dy = j.y - pointer.y;
      const dist = Math.hypot(dx, dy);
      if (dist < 140 && dist > 0.1) {
        const push = (1 - dist / 140) * 240 * dt;
        j.vx += (dx / dist) * push;
        j.vy += (dy / dist) * push;
      }
    }
    j.vy += (-thrust - 6) * dt * 0.45;
    j.vx += Math.sin(elapsed * 0.6 + j.phase) * 9 * dt;
    j.vx *= 0.97;
    j.vy = clamp(j.vy * 0.98, -75, 45);
    j.x += j.vx * dt;
    j.y += j.vy * dt;
    if (j.y < -j.r * 3) {
      j.y = vh + j.r * 2;
      j.x = rand(vw * 0.08, vw * 0.92);
    }
    if (j.x < -j.r * 2) j.x = vw + j.r * 2;
    if (j.x > vw + j.r * 2) j.x = -j.r * 2;

    const stretchX = 1 - pulse * 0.1;
    const stretchY = 1 + pulse * 0.12;
    bgCtx.save();
    bgCtx.translate(j.x, j.y);
    bgCtx.rotate(clamp(j.vx * 0.008, -0.35, 0.35));

    // Flowing tentacles
    for (let t = 0; t < j.tentacles; t += 1) {
      const tx = ((t / (j.tentacles - 1)) - 0.5) * j.r * 1.3;
      const tLen = j.r * (1.95 + Math.sin(t * 2.1 + j.phase) * 0.12) + (t % 2) * j.r * 0.55;
      bgCtx.beginPath();
      bgCtx.moveTo(tx, j.r * 0.15);
      const w1 = Math.sin(elapsed * 2.8 + j.phase + t) * 10;
      const w2 = Math.sin(elapsed * 2.8 + j.phase + t + 1.5) * 14;
      bgCtx.bezierCurveTo(tx + w1, tLen * 0.35, tx - w2, tLen * 0.68, tx + w1 * 0.6, tLen);
      bgCtx.strokeStyle = isLight
        ? `hsla(${j.hue}, 44%, 38%, 0.24)`
        : `hsla(${j.hue}, 48%, 74%, 0.28)`;
      bgCtx.lineWidth = t % 2 === 0 ? 1.35 : 0.85;
      bgCtx.stroke();
    }

    // Translucent pearlescent bell
    bgCtx.scale(stretchX, stretchY);
    const bellGrad = bgCtx.createRadialGradient(0, -j.r * 0.25, j.r * 0.1, 0, 0, j.r);
    if (isLight) {
      bellGrad.addColorStop(0, "rgba(248,252,253,0.62)");
      bellGrad.addColorStop(0.6, `hsla(${j.hue}, 42%, 58%, 0.26)`);
      bellGrad.addColorStop(1, `hsla(${j.hue}, 44%, 40%, 0.1)`);
    } else {
      bellGrad.addColorStop(0, `hsla(${j.hue}, 44%, 88%, 0.52)`);
      bellGrad.addColorStop(0.6, `hsla(${j.hue}, 48%, 62%, 0.22)`);
      bellGrad.addColorStop(1, `hsla(${j.hue + 14}, 42%, 50%, 0.06)`);
    }
    bgCtx.beginPath();
    bgCtx.arc(0, 0, j.r, Math.PI, 0, false);
    bgCtx.bezierCurveTo(j.r, j.r * 0.38, -j.r, j.r * 0.38, -j.r, 0);
    bgCtx.closePath();
    bgCtx.fillStyle = bellGrad;
    bgCtx.fill();
    bgCtx.strokeStyle = isLight
      ? `hsla(${j.hue}, 44%, 36%, 0.28)`
      : `hsla(${j.hue}, 48%, 80%, 0.36)`;
    bgCtx.lineWidth = 1.05;
    bgCtx.stroke();
    bgCtx.restore();
  });

  // Rising micro-bubbles
  s.bubbles.forEach((b) => {
    b.y -= b.vy * dt;
    b.x += Math.sin(elapsed * 1.4 + b.phase) * 12 * dt;
    if (b.y < -12) {
      b.y = vh + 12;
      b.x = rand(0, vw);
    }
    bgCtx.beginPath();
    bgCtx.arc(b.x, b.y, b.r, 0, Math.PI * 2);
    bgCtx.strokeStyle = isLight ? "rgba(28, 108, 124, 0.34)" : "rgba(176, 224, 232, 0.38)";
    bgCtx.lineWidth = 0.95;
    bgCtx.stroke();
    bgCtx.beginPath();
    bgCtx.arc(b.x - b.r * 0.3, b.y - b.r * 0.3, Math.max(0.7, b.r * 0.26), 0, Math.PI * 2);
    bgCtx.fillStyle = "rgba(255,255,255,0.65)";
    bgCtx.fill();
  });

  // Bioluminescent plankton trail sparked by cursor movement
  if (pointer.inside && Math.hypot(pointer.vx, pointer.vy) > 45 && s.plankton.length < 90) {
    for (let i = 0; i < 2; i += 1) {
      s.plankton.push({
        x: pointer.x + rand(-18, 18),
        y: pointer.y + rand(-18, 18),
        vx: pointer.vx * 0.08 + rand(-22, 22),
        vy: pointer.vy * 0.08 + rand(-24, 14),
        r: rand(1.4, 3.2),
        life: 1,
        decay: rand(0.7, 1.3),
      });
    }
  }
  for (let i = s.plankton.length - 1; i >= 0; i -= 1) {
    const p = s.plankton[i];
    p.x += p.vx * dt;
    p.y += p.vy * dt;
    p.vx *= 0.96;
    p.vy *= 0.96;
    p.life -= p.decay * dt;
    if (p.life <= 0) {
      s.plankton.splice(i, 1);
      continue;
    }
    const g = bgCtx.createRadialGradient(p.x, p.y, 0.2, p.x, p.y, p.r * 3.6);
    g.addColorStop(0, `rgba(${isLight ? "34,132,148" : "126,208,216"}, ${(p.life * 0.68).toFixed(3)})`);
    g.addColorStop(1, "rgba(126,208,216,0)");
    bgCtx.fillStyle = g;
    bgCtx.beginPath();
    bgCtx.arc(p.x, p.y, p.r * 3.6, 0, Math.PI * 2);
    bgCtx.fill();
  }

  // Click sonar ripple rings
  for (let i = s.ripples.length - 1; i >= 0; i -= 1) {
    const rp = s.ripples[i];
    rp.r += 165 * dt;
    rp.life -= 0.72 * dt;
    if (rp.life <= 0) {
      s.ripples.splice(i, 1);
      continue;
    }
    bgCtx.beginPath();
    bgCtx.arc(rp.x, rp.y, rp.r, 0, Math.PI * 2);
    bgCtx.strokeStyle = `rgba(${isLight ? "28,118,136" : "136,208,220"}, ${(rp.life * 0.36).toFixed(3)})`;
    bgCtx.lineWidth = 1.4;
    bgCtx.stroke();
  }
}

/* ==================== SPACE (INTERACTIVE NEBULA & CONSTELLATIONS) ==================== */
function initSpace() {
  const starCount = vw < 640 ? 85 : 135;
  const stars = Array.from({ length: starCount }, () => {
    const depth = rand(0.2, 1);
    return {
      bx: rand(0, vw),
      by: rand(0, vh),
      depth,
      r: 0.7 + depth * 1.9,
      phase: rand(0, Math.PI * 2),
      twinkle: rand(1.1, 3.2),
      hue: Math.random() < 0.22 ? 215 : Math.random() < 0.5 ? 205 : Math.random() < 0.85 ? 44 : 32,
    };
  });
  const nebulae = [
    { x: vw * 0.22, y: vh * 0.26, rx: vw * 0.36, ry: vh * 0.32, c: "92, 108, 158", phase: 0 },
    { x: vw * 0.82, y: vh * 0.72, rx: vw * 0.38, ry: vh * 0.34, c: "78, 118, 152", phase: 2.1 },
    { x: vw * 0.62, y: vh * 0.18, rx: vw * 0.28, ry: vh * 0.25, c: "138, 110, 136", phase: 4.2 },
  ];
  return { stars, nebulae, meteors: [], nextMeteor: rand(2.4, 5.2) };
}

function spawnMeteor(x, y) {
  if (!worldState || activeWorld !== "space") return;
  const ang = rand(0.32, 0.78);
  const spd = rand(560, 860);
  worldState.meteors.push({
    x,
    y,
    vx: Math.cos(ang) * spd,
    vy: Math.sin(ang) * spd,
    life: 1,
    len: rand(75, 130),
  });
}

function drawSpace(dt) {
  const isLight = activeMode === "light";
  const s = worldState;
  bgCtx.clearRect(0, 0, vw, vh);

  // Undulating cosmic nebula clouds
  s.nebulae.forEach((n) => {
    const cx = n.x + Math.sin(elapsed * 0.18 + n.phase) * 32;
    const cy = n.y + Math.cos(elapsed * 0.15 + n.phase) * 24;
    const g = bgCtx.createRadialGradient(cx, cy, 10, cx, cy, n.rx);
    const alpha = isLight ? 0.12 : 0.095;
    g.addColorStop(0, `rgba(${n.c}, ${alpha})`);
    g.addColorStop(0.55, `rgba(${n.c}, ${(alpha * 0.38).toFixed(3)})`);
    g.addColorStop(1, `rgba(${n.c}, 0)`);
    bgCtx.fillStyle = g;
    bgCtx.beginPath();
    bgCtx.ellipse(cx, cy, n.rx, n.ry, 0, 0, Math.PI * 2);
    bgCtx.fill();
  });

  // Soft distant ringed planet tucked gracefully in upper-right corner
  const px = vw - clamp(vw * 0.1, 72, 130);
  const py = clamp(vh * 0.18, 95, 155);
  const pr = clamp(vw * 0.032, 24, 42);
  bgCtx.save();
  bgCtx.translate(px + pointer.nx * -8, py + pointer.ny * -6);
  const pg = bgCtx.createRadialGradient(-pr * 0.35, -pr * 0.35, pr * 0.15, 0, 0, pr);
  if (isLight) {
    pg.addColorStop(0, "#f5f6fa");
    pg.addColorStop(0.65, "#aeb7cf");
    pg.addColorStop(1, "#626e91");
  } else {
    pg.addColorStop(0, "#dce1ed");
    pg.addColorStop(0.55, "#7480a1");
    pg.addColorStop(1, "#1e2336");
  }
  bgCtx.beginPath();
  bgCtx.arc(0, 0, pr, 0, Math.PI * 2);
  bgCtx.fillStyle = pg;
  bgCtx.globalAlpha = isLight ? 0.42 : 0.48;
  bgCtx.fill();
  bgCtx.rotate(-0.34);
  bgCtx.beginPath();
  bgCtx.ellipse(0, 0, pr * 1.9, pr * 0.42, 0, 0, Math.PI * 2);
  bgCtx.strokeStyle = isLight ? "rgba(74, 86, 128, 0.3)" : "rgba(196, 206, 232, 0.38)";
  bgCtx.lineWidth = 2.0;
  bgCtx.stroke();
  bgCtx.restore();

  // Compute parallax-shifted stars
  const rendered = s.stars.map((st) => ({
    x: (st.bx + pointer.nx * -28 * st.depth + vw) % vw,
    y: (st.by + pointer.ny * -18 * st.depth + vh) % vh,
    r: st.r,
    alpha: 0.32 + 0.68 * Math.pow(0.5 + 0.5 * Math.sin(elapsed * st.twinkle + st.phase), 1.8),
    hue: st.hue,
  }));

  // Interactive constellation filament lines connecting stars near cursor
  if (pointer.inside) {
    const near = [];
    for (let i = 0; i < rendered.length; i += 1) {
      const st = rendered[i];
      const d = Math.hypot(st.x - pointer.x, st.y - pointer.y);
      if (d < 165) near.push({ st, d });
    }
    near.sort((a, b) => a.d - b.d);
    const maxLinks = Math.min(12, near.length);
    for (let i = 0; i < maxLinks; i += 1) {
      const a = near[i];
      const alpha = (1 - a.d / 165) * (isLight ? 0.36 : 0.44);
      bgCtx.beginPath();
      bgCtx.moveTo(pointer.x, pointer.y);
      bgCtx.lineTo(a.st.x, a.st.y);
      bgCtx.strokeStyle = isLight
        ? `rgba(68, 82, 134, ${alpha.toFixed(3)})`
        : `rgba(176, 190, 228, ${alpha.toFixed(3)})`;
      bgCtx.lineWidth = 0.9;
      bgCtx.stroke();
      for (let j = i + 1; j < maxLinks; j += 1) {
        const b = near[j];
        const dd = Math.hypot(a.st.x - b.st.x, a.st.y - b.st.y);
        if (dd < 110) {
          bgCtx.beginPath();
          bgCtx.moveTo(a.st.x, a.st.y);
          bgCtx.lineTo(b.st.x, b.st.y);
          bgCtx.strokeStyle = isLight
            ? `rgba(74, 96, 148, ${((1 - dd / 110) * 0.24).toFixed(3)})`
            : `rgba(148, 174, 212, ${((1 - dd / 110) * 0.28).toFixed(3)})`;
          bgCtx.lineWidth = 0.75;
          bgCtx.stroke();
        }
      }
    }
  }

  // Draw twinkling stars
  rendered.forEach((st) => {
    bgCtx.beginPath();
    bgCtx.arc(st.x, st.y, st.r, 0, Math.PI * 2);
    bgCtx.fillStyle = isLight
      ? `hsla(${st.hue}, 38%, 40%, ${(st.alpha * 0.56).toFixed(3)})`
      : `hsla(${st.hue}, 34%, 92%, ${st.alpha.toFixed(3)})`;
    bgCtx.fill();
  });

  // Periodic & click-triggered shooting stars
  s.nextMeteor -= dt;
  if (s.nextMeteor <= 0) {
    s.nextMeteor = rand(3.2, 6.8);
    spawnMeteor(rand(0, vw * 0.65), rand(0, vh * 0.32));
  }
  for (let i = s.meteors.length - 1; i >= 0; i -= 1) {
    const m = s.meteors[i];
    m.x += m.vx * dt;
    m.y += m.vy * dt;
    m.life -= 0.92 * dt;
    if (m.life <= 0) {
      s.meteors.splice(i, 1);
      continue;
    }
    const mag = Math.hypot(m.vx, m.vy) || 1;
    const tx = m.x - (m.vx / mag) * m.len;
    const ty = m.y - (m.vy / mag) * m.len;
    const mg = bgCtx.createLinearGradient(m.x, m.y, tx, ty);
    mg.addColorStop(0, `rgba(${isLight ? "62,74,124" : "248,246,240"}, ${m.life.toFixed(3)})`);
    mg.addColorStop(0.3, `rgba(${isLight ? "96,112,162" : "196,210,238"}, ${(m.life * 0.52).toFixed(3)})`);
    mg.addColorStop(1, "rgba(196,210,238,0)");
    bgCtx.beginPath();
    bgCtx.moveTo(m.x, m.y);
    bgCtx.lineTo(tx, ty);
    bgCtx.strokeStyle = mg;
    bgCtx.lineWidth = 1.9;
    bgCtx.lineCap = "round";
    bgCtx.stroke();
  }
}

/* ==================== EMBER (TWILIGHT HEARTH & SPARKS) ==================== */
function makeEmberSpark(x, y, burst = false) {
  return {
    x: x ?? rand(0, vw),
    y: y ?? vh + rand(4, 32),
    vx: burst ? rand(-160, 160) : rand(-18, 18),
    vy: burst ? rand(-290, -110) : rand(-95, -36),
    r: burst ? rand(1.4, 3.2) : rand(1.2, 3.4),
    life: 1,
    decay: burst ? rand(0.55, 1.0) : rand(0.14, 0.34),
    phase: rand(0, Math.PI * 2),
  };
}

function initEmber() {
  const count = vw < 640 ? 42 : 74;
  const sparks = Array.from({ length: count }, () => {
    const sp = makeEmberSpark();
    sp.y = rand(0, vh);
    sp.life = rand(0.2, 1);
    return sp;
  });
  const wisps = Array.from({ length: 6 }, (_, i) => ({
    x: vw * (i % 2 === 0 ? rand(0.02, 0.25) : rand(0.75, 0.98)),
    y: rand(vh * 0.3, vh),
    r: rand(90, 180),
    vy: rand(12, 26),
    phase: rand(0, Math.PI * 2),
  }));
  return { sparks, wisps };
}

function drawEmber(dt) {
  const isLight = activeMode === "light";
  const s = worldState;
  bgCtx.clearRect(0, 0, vw, vh);

  // Soft warm flickering hearth glow along bottom edge
  const flicker = 0.85 + 0.15 * Math.sin(elapsed * 4.2) * Math.sin(elapsed * 1.9 + 1.1);
  const hg = bgCtx.createLinearGradient(0, vh, 0, vh * 0.42);
  if (isLight) {
    hg.addColorStop(0, `rgba(216, 114, 46, ${(0.18 * flicker).toFixed(3)})`);
    hg.addColorStop(0.45, `rgba(226, 166, 108, ${(0.08 * flicker).toFixed(3)})`);
    hg.addColorStop(1, "rgba(226, 166, 108, 0)");
  } else {
    hg.addColorStop(0, `rgba(218, 98, 34, ${(0.21 * flicker).toFixed(3)})`);
    hg.addColorStop(0.4, `rgba(154, 48, 18, ${(0.11 * flicker).toFixed(3)})`);
    hg.addColorStop(1, "rgba(128, 34, 14, 0)");
  }
  bgCtx.fillStyle = hg;
  bgCtx.fillRect(0, vh * 0.4, vw, vh * 0.6);

  // Soft curling warm smoke wisps
  s.wisps.forEach((w) => {
    w.y -= w.vy * dt;
    w.x += Math.sin(elapsed * 0.45 + w.phase) * 14 * dt;
    if (w.y < -w.r) {
      w.y = vh + w.r * 0.7;
      w.x = vw * (Math.random() < 0.5 ? rand(0.02, 0.28) : rand(0.72, 0.98));
    }
    const wg = bgCtx.createRadialGradient(w.x, w.y, 10, w.x, w.y, w.r);
    wg.addColorStop(0, isLight ? "rgba(168, 134, 112, 0.07)" : "rgba(48, 34, 28, 0.16)");
    wg.addColorStop(1, "rgba(48, 34, 28, 0)");
    bgCtx.fillStyle = wg;
    bgCtx.beginPath();
    bgCtx.arc(w.x, w.y, w.r, 0, Math.PI * 2);
    bgCtx.fill();
  });

  // Fan extra sparks gently when sweeping the cursor briskly
  if (pointer.inside && Math.hypot(pointer.vx, pointer.vy) > 90 && s.sparks.length < 130) {
    s.sparks.push(makeEmberSpark(pointer.x + rand(-14, 14), pointer.y + rand(-10, 10), true));
  }

  // Rising glowing ember sparks cooling from white-gold -> amber -> deep crimson
  for (let i = s.sparks.length - 1; i >= 0; i -= 1) {
    const sp = s.sparks[i];
    sp.vx += Math.sin(elapsed * 2.2 + sp.phase) * 32 * dt;
    if (pointer.inside) {
      const dx = sp.x - pointer.x;
      const dy = sp.y - pointer.y;
      const dist = Math.hypot(dx, dy);
      if (dist < 135 && dist > 0.1) {
        const fan = (1 - dist / 135) * 1.4;
        sp.vx += pointer.vx * dt * fan * 0.45 + (dx / dist) * 120 * dt * fan;
        sp.vy += pointer.vy * dt * fan * 0.35 - 40 * dt * fan;
      }
    }
    sp.x += sp.vx * dt;
    sp.y += sp.vy * dt;
    sp.vx *= 0.985;
    sp.life -= sp.decay * dt;
    if (sp.life <= 0 || sp.y < -20) {
      if (s.sparks.length <= (vw < 640 ? 44 : 76)) {
        s.sparks[i] = makeEmberSpark();
      } else {
        s.sparks.splice(i, 1);
      }
      continue;
    }
    const heat = sp.life;
    const color =
      heat > 0.72
        ? isLight
          ? `236, 168, 72`
          : `250, 218, 152`
        : heat > 0.4
          ? `224, 122, 46`
          : `168, 52, 24`;
    const g = bgCtx.createRadialGradient(sp.x, sp.y, 0.2, sp.x, sp.y, sp.r * 3.6);
    g.addColorStop(0, `rgba(${color}, ${(heat * 0.88).toFixed(3)})`);
    g.addColorStop(0.35, `rgba(${color}, ${(heat * 0.38).toFixed(3)})`);
    g.addColorStop(1, `rgba(${color}, 0)`);
    bgCtx.fillStyle = g;
    bgCtx.beginPath();
    bgCtx.arc(sp.x, sp.y, sp.r * 3.6, 0, Math.PI * 2);
    bgCtx.fill();
  }
}

/* ==================== ENGINE LIFECYCLE ==================== */
function buildWorldState(world) {
  if (world === "forest") return initForest();
  if (world === "ocean") return initOcean();
  if (world === "space") return initSpace();
  if (world === "ember") return initEmber();
  return null;
}

function renderFrame(dt) {
  if (!activeWorld || !bgCtx || !worldState) return;
  if (activeWorld === "forest") drawForest(dt);
  else if (activeWorld === "ocean") drawOcean(dt);
  else if (activeWorld === "space") drawSpace(dt);
  else if (activeWorld === "ember") drawEmber(dt);
}

function loop(now) {
  if (!activeWorld) {
    rafId = 0;
    return;
  }
  const dt = Math.min(0.04, Math.max(0.004, (now - lastTime) / 1000));
  lastTime = now;
  elapsed += dt;
  pointer.vx *= 0.88;
  pointer.vy *= 0.88;
  renderFrame(dt);
  rafId = requestAnimationFrame(loop);
}

function teardown() {
  if (rafId) {
    cancelAnimationFrame(rafId);
    rafId = 0;
  }
  if (bgCanvas) {
    bgCanvas.remove();
    bgCanvas = null;
    bgCtx = null;
  }
  if (fgCanvas) {
    fgCanvas.remove();
    fgCanvas = null;
    fgCtx = null;
  }
  activeWorld = null;
  worldState = null;
}

export function syncWifzyWorld({ isWifzy, theme, mode }) {
  activeMode = mode === "light" ? "light" : "dark";
  if (!isWifzy || !ACTIVE_WORLDS.has(theme)) {
    teardown();
    return;
  }
  const changed = activeWorld !== theme;
  activeWorld = theme;
  ensureCanvases();
  if (changed || !worldState) {
    worldState = buildWorldState(theme);
    elapsed = 0;
  }
  if (prefersReducedMotion()) {
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
    renderFrame(0.016);
    return;
  }
  if (!rafId) {
    lastTime = performance.now();
    rafId = requestAnimationFrame(loop);
  }
}

window.addEventListener("resize", () => {
  if (!activeWorld) return;
  resizeCanvases();
  worldState = buildWorldState(activeWorld);
  if (prefersReducedMotion()) renderFrame(0.016);
});

document.addEventListener(
  "pointermove",
  (e) => {
    const now = performance.now();
    if (pointer.inside && pointer.lastT) {
      const dt = Math.max(4, now - pointer.lastT) / 1000;
      pointer.vx = clamp((e.clientX - pointer.lastX) / dt, -1400, 1400);
      pointer.vy = clamp((e.clientY - pointer.lastY) / dt, -1400, 1400);
    }
    pointer.x = e.clientX;
    pointer.y = e.clientY;
    pointer.lastX = e.clientX;
    pointer.lastY = e.clientY;
    pointer.lastT = now;
    pointer.inside = true;
    pointer.nx = vw > 0 ? (e.clientX / vw - 0.5) * 2 : 0;
    pointer.ny = vh > 0 ? (e.clientY / vh - 0.5) * 2 : 0;
  },
  { passive: true }
);

document.addEventListener("pointerleave", () => {
  pointer.inside = false;
  pointer.nx = 0;
  pointer.ny = 0;
});

document.addEventListener(
  "pointerdown",
  (e) => {
    if (!activeWorld || !worldState) return;
    if (e.target.closest?.("button, a, input, textarea, select, .msg-bubble, .msg-file-card, .msg-image-card, .modal-card, .theme-popover")) {
      return;
    }
    if (activeWorld === "forest") {
      worldState.gust = (Math.random() < 0.5 ? 1 : -1) * 1.15;
    } else if (activeWorld === "ocean") {
      worldState.ripples.push({ x: e.clientX, y: e.clientY, r: 8, life: 1 });
    } else if (activeWorld === "space") {
      spawnMeteor(e.clientX, e.clientY);
    } else if (activeWorld === "ember") {
      for (let i = 0; i < 12; i += 1) {
        if (worldState.sparks.length < 150) {
          worldState.sparks.push(makeEmberSpark(e.clientX + rand(-8, 8), e.clientY + rand(-6, 6), true));
        }
      }
    }
  },
  { passive: true }
);
