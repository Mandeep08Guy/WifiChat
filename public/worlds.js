// Wifzy-only living interactive Canvas 2D theme worlds:
//   - forest (/green, /forest, /jungle): layered rainforest canopy, gnarled bark limbs,
//     veined tropical leaves, spring-physics hanging vines & algae/moss, god-rays, mist, fireflies
//   - ocean (/ocean, /sea, /deep, /abyss): shimmering caustics, pulsing jellyfish that jet away,
//     swaying kelp, rising bubble streams, cursor-swirled bioluminescent plankton
//   - space (/space, /cosmos, /galaxy, /stars): drifting nebulae, ringed planet/crescent moon,
//     3-depth parallax starfield, cursor constellation threads, click-to-launch shooting stars
//   - ember (/ember, /fire, /campfire, /hearth): warm hearth glow, curling smoke wisps,
//     turbulent cooling ember sparks fanned by cursor velocity, click spark bursts
//   - gold (/gold, /secret, /unlock): liquid brushed 24K bullion gold, sweeping specular
//     reflections, tumbling gold-leaf flakes, diamond glints & cursor-lit luster

const ACTIVE_WORLDS = new Set(["forest", "ocean", "space", "ember", "gold"]);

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
  hasMoved: false,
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
  const isCoarse = Boolean(window.matchMedia?.("(pointer: coarse)")?.matches);
  dpr = Math.min(window.devicePixelRatio || 1, isCoarse ? 1.5 : 2);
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

/* ==================== FOREST (REALISTIC CLOUD RAINFOREST) ==================== */
function evalCatmullRom(pts, t) {
  const n = pts.length - 1;
  if (n <= 0) return pts[0] || { x: 0, y: 0 };
  const f = clamp(t, 0, 1) * n;
  const i = Math.min(n - 1, Math.floor(f));
  const u = f - i;
  const p0 = pts[Math.max(0, i - 1)];
  const p1 = pts[i];
  const p2 = pts[Math.min(n, i + 1)];
  const p3 = pts[Math.min(n, i + 2)];
  const u2 = u * u;
  const u3 = u2 * u;
  return {
    x:
      0.5 *
      (2 * p1.x +
        (-p0.x + p2.x) * u +
        (2 * p0.x - 5 * p1.x + 4 * p2.x - p3.x) * u2 +
        (-p0.x + 3 * p1.x - 3 * p2.x + p3.x) * u3),
    y:
      0.5 *
      (2 * p1.y +
        (-p0.y + p2.y) * u +
        (2 * p0.y - 5 * p1.y + 4 * p2.y - p3.y) * u2 +
        (-p0.y + 3 * p1.y - 3 * p2.y + p3.y) * u3),
  };
}

function evalCatmullRomTangent(pts, t) {
  const eps = 0.008;
  const a = evalCatmullRom(pts, Math.max(0, t - eps));
  const b = evalCatmullRom(pts, Math.min(1, t + eps));
  return Math.atan2(b.y - a.y, b.x - a.x);
}

function makePendulumChain(anchorX, anchorY, segCount, segLen, kind) {
  const pts = [];
  for (let i = 0; i <= segCount; i += 1) {
    const ox = Math.sin(i * 0.45) * 1.8;
    pts.push({
      x: anchorX + ox,
      y: anchorY + i * segLen,
      px: anchorX + ox,
      py: anchorY + i * segLen,
    });
  }
  const leaves = [];
  if (kind === "vine") {
    for (let i = 1; i < segCount; i += 1) {
      if (Math.random() < 0.86) {
        leaves.push({
          idx: i,
          side: i % 2 === 0 ? 1 : -1,
          len: rand(10, 21) * (1 - (i / segCount) * 0.34),
          wid: rand(4.0, 8.2) * (1 - (i / segCount) * 0.3),
          angle: rand(0.55, 1.08),
          shade: Math.floor(rand(0, 4)),
          shape: Math.random() < 0.25 ? "drip" : "lance",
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
    swayAmp: rand(0.45, 1.15),
    thickness: kind === "vine" ? rand(1.6, 2.7) : kind === "root" ? rand(0.8, 1.35) : rand(0.8, 1.55),
    tufts:
      kind === "moss"
        ? Array.from({ length: Math.max(3, Math.floor(segCount * 0.85)) }, (_, k) => ({
            idx: clamp(Math.floor(rand(1, segCount)), 1, segCount - 1),
            side: k % 2 === 0 ? 1 : -1,
            len: rand(9, 24),
            curl: rand(3.5, 10.5),
          }))
        : [],
  };
}

function getForestPalette(isLight) {
  if (isLight) {
    return {
      barkDark: "#2b1c11",
      bark: "#4c3623",
      barkMid: "#5d442e",
      barkHi: "#7d6044",
      barkFissure: "rgba(30, 19, 10, 0.36)",
      trunkDark: "#2f2014",
      trunkMid: "#553d29",
      trunkLit: "#7c5e42",
      trunkRim: "rgba(214, 230, 192, 0.42)",
      trunkBack: "rgba(62, 78, 56, 0.5)",
      lichen: "rgba(156, 168, 144, 0.45)",
      mossTop: "rgba(86, 118, 62, 0.84)",
      mossHi: "rgba(122, 152, 88, 0.56)",
      vine: "#3d5e38",
      liana: "#463626",
      root: "rgba(84, 62, 42, 0.58)",
      algae: "rgba(96, 126, 78, 0.56)",
      mossStrand: "rgba(112, 138, 88, 0.48)",
      skyGlow: "rgba(248, 250, 236, 0.56)",
      farTrunk: "rgba(74, 90, 68, 0.24)",
      midTrunk: "rgba(56, 72, 50, 0.34)",
      farCanopy: "rgba(74, 98, 64, 0.16)",
      midCanopy: "rgba(58, 82, 50, 0.24)",
      farFern: "rgba(56, 84, 50, 0.24)",
      floorBank: "rgba(66, 88, 58, 0.32)",
      hazeTop: "rgba(226, 236, 214, 0.3)",
      hazeBot: "rgba(222, 232, 212, 0.5)",
      ray: "246, 242, 214",
      mist: "236, 242, 228",
      vein: "rgba(218, 232, 200, 0.38)",
      rim: "rgba(40, 66, 36, 0.22)",
      firefly: "198, 178, 74",
      epiphyte: ["#42663a", "#587d4a", "#71965c"],
      understory: [
        { base: "#2d4c2a", mid: "#3f693b", tip: "#5a864f" },
        { base: "#395e32", mid: "#4e7a44", tip: "#6d9860" },
        { base: "#223920", mid: "#314e2c", tip: "#466a3d" },
      ],
      leaves: [
        { base: "#2a4727", mid: "#3d6538", tip: "#5a864f" },
        { base: "#35562e", mid: "#497340", tip: "#6b965d" },
        { base: "#446636", mid: "#5a824a", tip: "#7da568" },
        { base: "#253c22", mid: "#34522f", tip: "#4b6d42" },
      ],
    };
  }
  return {
    barkDark: "#0b0805",
    bark: "#241911",
    barkMid: "#302217",
    barkHi: "#483525",
    barkFissure: "rgba(9, 6, 3, 0.58)",
    trunkDark: "#0d0906",
    trunkMid: "#261b12",
    trunkLit: "#423021",
    trunkRim: "rgba(128, 168, 118, 0.24)",
    trunkBack: "rgba(18, 30, 21, 0.72)",
    lichen: "rgba(112, 134, 108, 0.28)",
    mossTop: "rgba(62, 98, 52, 0.8)",
    mossHi: "rgba(96, 136, 78, 0.45)",
    vine: "#2a4a2b",
    liana: "#2a1f16",
    root: "rgba(62, 45, 31, 0.62)",
    algae: "rgba(92, 124, 78, 0.54)",
    mossStrand: "rgba(76, 110, 66, 0.44)",
    skyGlow: "rgba(44, 72, 50, 0.4)",
    farTrunk: "rgba(12, 21, 15, 0.58)",
    midTrunk: "rgba(15, 27, 19, 0.74)",
    farCanopy: "rgba(14, 28, 18, 0.52)",
    midCanopy: "rgba(18, 38, 22, 0.62)",
    farFern: "rgba(19, 39, 23, 0.64)",
    floorBank: "rgba(12, 23, 15, 0.82)",
    hazeTop: "rgba(26, 44, 30, 0.26)",
    hazeBot: "rgba(32, 52, 36, 0.52)",
    ray: "194, 220, 178",
    mist: "42, 68, 46",
    vein: "rgba(166, 202, 154, 0.22)",
    rim: "rgba(122, 168, 112, 0.16)",
    firefly: "222, 232, 140",
    epiphyte: ["#1e381f", "#2d4f2c", "#426c3d"],
    understory: [
      { base: "#122414", mid: "#213f22", tip: "#396136" },
      { base: "#183119", mid: "#2a4f29", tip: "#467340" },
      { base: "#0d1b0f", mid: "#172d19", tip: "#284627" },
    ],
    leaves: [
      { base: "#102112", mid: "#1f3a20", tip: "#355a33" },
      { base: "#162d17", mid: "#284927", tip: "#426c3d" },
      { base: "#203b1f", mid: "#325a2f", tip: "#527c47" },
      { base: "#0c1a0e", mid: "#172d19", tip: "#284628" },
    ],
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

function drawRealisticLeaf(ctx, x, y, angle, len, wid, fill, veinColor, rimColor, shape = "lance") {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);

  ctx.beginPath();
  ctx.moveTo(0, 0);
  if (shape === "monstera" && len > 24) {
    ctx.bezierCurveTo(wid * 0.92, -len * 0.14, wid * 1.18, -len * 0.34, wid * 0.92, -len * 0.44);
    ctx.lineTo(wid * 0.3, -len * 0.46);
    ctx.lineTo(wid * 0.96, -len * 0.56);
    ctx.bezierCurveTo(wid * 1.02, -len * 0.78, wid * 0.54, -len * 0.94, 0, -len);
    ctx.bezierCurveTo(-wid * 0.54, -len * 0.94, -wid * 1.02, -len * 0.78, -wid * 0.96, -len * 0.56);
    ctx.lineTo(-wid * 0.3, -len * 0.46);
    ctx.lineTo(-wid * 0.92, -len * 0.44);
    ctx.bezierCurveTo(-wid * 1.18, -len * 0.34, -wid * 0.92, -len * 0.14, 0, 0);
  } else if (shape === "drip") {
    // Slightly asymmetric tropical drip-tip leaf
    ctx.bezierCurveTo(wid * 1.12, -len * 0.2, wid * 0.85, -len * 0.58, wid * 0.12, -len * 0.86);
    ctx.quadraticCurveTo(wid * 0.04, -len * 0.96, -wid * 0.06, -len * 1.06);
    ctx.quadraticCurveTo(-wid * 0.12, -len * 0.9, -wid * 0.2, -len * 0.78);
    ctx.bezierCurveTo(-wid * 0.94, -len * 0.52, -wid * 1.02, -len * 0.18, 0, 0);
  } else {
    ctx.bezierCurveTo(wid * 1.05, -len * 0.24, wid * 0.88, -len * 0.72, 0, -len);
    ctx.bezierCurveTo(-wid * 0.88, -len * 0.72, -wid * 1.05, -len * 0.24, 0, 0);
  }
  ctx.closePath();

  const grad = ctx.createLinearGradient(0, 0, wid * 0.45, -len);
  grad.addColorStop(0, fill.base);
  grad.addColorStop(0.58, fill.mid);
  grad.addColorStop(1, fill.tip);
  ctx.fillStyle = grad;
  ctx.fill();

  ctx.strokeStyle = rimColor;
  ctx.lineWidth = 0.65;
  ctx.stroke();

  // Midrib & lateral veins
  ctx.beginPath();
  ctx.moveTo(0, -1);
  ctx.quadraticCurveTo(wid * 0.07, -len * 0.5, shape === "drip" ? -wid * 0.04 : 0, -len * 0.94);
  ctx.strokeStyle = veinColor;
  ctx.lineWidth = Math.max(0.5, len * 0.024);
  ctx.stroke();

  if (len > 20) {
    ctx.lineWidth = 0.42;
    for (let v = 0.22; v < 0.82; v += 0.19) {
      const vy = -len * v;
      const vwSpan = wid * (0.68 - Math.abs(v - 0.46) * 0.9);
      ctx.beginPath();
      ctx.moveTo(0, vy);
      ctx.quadraticCurveTo(vwSpan * 0.45, vy - 2, vwSpan * 0.74, vy - 5);
      ctx.moveTo(0, vy);
      ctx.quadraticCurveTo(-vwSpan * 0.45, vy - 2, -vwSpan * 0.74, vy - 5);
      ctx.stroke();
    }
  }
  ctx.restore();
}

function drawFernFrond(ctx, x, y, angle, len, width, color, pinnaeColor) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  const arch = len * 0.14;
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.quadraticCurveTo(arch, -len * 0.52, arch * 0.25, -len);
  ctx.strokeStyle = color;
  ctx.lineWidth = Math.max(0.9, len * 0.022);
  ctx.lineCap = "round";
  ctx.stroke();

  const pairs = Math.max(6, Math.floor(len / 9));
  for (let i = 1; i <= pairs; i += 1) {
    const t = i / (pairs + 0.5);
    // Point along quadratic curve (0,0) -> (arch,-len*0.52) -> (arch*0.25,-len)
    const inv = 1 - t;
    const cx = 2 * inv * t * arch + t * t * arch * 0.25;
    const cy = 2 * inv * t * (-len * 0.52) + t * t * (-len);
    const taper = Math.sin(Math.pow(t, 0.78) * Math.PI);
    const plen = width * taper * (0.85 + 0.25 * (1 - t));
    const pw = Math.max(1.2, plen * 0.24);
    for (const side of [-1, 1]) {
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(side * (1.12 - t * 0.34));
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.quadraticCurveTo(side * pw, -plen * 0.45, 0, -plen);
      ctx.quadraticCurveTo(-side * pw * 0.8, -plen * 0.45, 0, 0);
      ctx.fillStyle = pinnaeColor;
      ctx.fill();
      ctx.restore();
    }
  }
  ctx.restore();
}

function drawEpiphyteCluster(ctx, x, y, scale, pal, angle = 0) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  const fronds = 7;
  for (let i = 0; i < fronds; i += 1) {
    const f = i / (fronds - 1) - 0.5;
    const a = f * 1.65;
    const fl = (16 + (1 - Math.abs(f) * 0.8) * 14) * scale;
    const fw = (3.4 + (1 - Math.abs(f)) * 1.8) * scale;
    ctx.save();
    ctx.rotate(a);
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.quadraticCurveTo(fw, -fl * 0.55, 0, -fl);
    ctx.quadraticCurveTo(-fw, -fl * 0.55, 0, 0);
    ctx.fillStyle = pal.epiphyte[i % pal.epiphyte.length];
    ctx.fill();
    ctx.restore();
  }
  ctx.restore();
}

function drawElephantEarLeaf(ctx, x, y, angle, len, wid, fill, veinColor, rimColor) {
  // Broad tropical Alocasia/Colocasia heart-leaf + curved stem for lush rainforest understory
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  const stemLen = len * 0.55;
  ctx.beginPath();
  ctx.moveTo(0, stemLen);
  ctx.quadraticCurveTo(wid * 0.12, stemLen * 0.45, 0, -len * 0.08);
  ctx.strokeStyle = fill.base;
  ctx.lineWidth = Math.max(2, len * 0.036);
  ctx.lineCap = "round";
  ctx.stroke();

  ctx.beginPath();
  ctx.moveTo(0, len * 0.04);
  ctx.bezierCurveTo(wid * 0.45, len * 0.22, wid * 0.96, len * 0.02, wid * 0.86, -len * 0.34);
  ctx.bezierCurveTo(wid * 0.78, -len * 0.68, wid * 0.32, -len * 0.88, 0, -len);
  ctx.bezierCurveTo(-wid * 0.32, -len * 0.88, -wid * 0.78, -len * 0.68, -wid * 0.86, -len * 0.34);
  ctx.bezierCurveTo(-wid * 0.96, len * 0.02, -wid * 0.45, len * 0.22, 0, len * 0.04);
  ctx.closePath();

  const grad = ctx.createLinearGradient(0, len * 0.12, wid * 0.35, -len);
  grad.addColorStop(0, fill.base);
  grad.addColorStop(0.55, fill.mid);
  grad.addColorStop(1, fill.tip);
  ctx.fillStyle = grad;
  ctx.fill();
  ctx.strokeStyle = rimColor;
  ctx.lineWidth = 0.8;
  ctx.stroke();

  ctx.beginPath();
  ctx.moveTo(0, len * 0.02);
  ctx.lineTo(0, -len * 0.92);
  ctx.strokeStyle = veinColor;
  ctx.lineWidth = Math.max(0.8, len * 0.022);
  ctx.stroke();
  for (let v = 0.12; v < 0.78; v += 0.16) {
    const vy = -len * v;
    const sp = wid * (0.76 - v * 0.56);
    ctx.beginPath();
    ctx.moveTo(0, vy);
    ctx.quadraticCurveTo(sp * 0.55, vy - 2, sp * 0.88, vy - 8);
    ctx.moveTo(0, vy);
    ctx.quadraticCurveTo(-sp * 0.55, vy - 2, -sp * 0.88, vy - 8);
    ctx.lineWidth = 0.55;
    ctx.stroke();
  }
  ctx.restore();
}

function drawAncientTreeTrunk(ctx, opts, pal, h) {
  // Massive shaded cylindrical trunk with flared buttress roots, bark fissures, moss & twining liana
  const { baseX, topX, baseW, topW, lightSide, seed = 0, soft = false } = opts;
  const steps = 28;
  const leftEdge = [];
  const rightEdge = [];
  const centerPts = [];
  for (let i = 0; i <= steps; i += 1) {
    const t = i / steps; // 0 = bottom, 1 = top
    const y = h + 24 - t * (h + 48);
    const sway = Math.sin(t * Math.PI * 1.15 + seed) * 14 + Math.sin(t * 5.2 + seed) * 4;
    const cx = baseX + (topX - baseX) * t + sway;
    const flare = Math.pow(Math.max(0, 1 - t * 3.1), 2.2) * baseW * 1.18;
    const w = baseW + (topW - baseW) * Math.pow(t, 0.7) + flare + Math.sin(t * 13 + seed) * 2.5;
    centerPts.push({ x: cx, y, w });
    leftEdge.push({ x: cx - w * 0.5, y });
    rightEdge.push({ x: cx + w * 0.5, y });
  }

  ctx.beginPath();
  ctx.moveTo(leftEdge[0].x, leftEdge[0].y);
  for (let i = 1; i < leftEdge.length; i += 1) ctx.lineTo(leftEdge[i].x, leftEdge[i].y);
  for (let i = rightEdge.length - 1; i >= 0; i -= 1) ctx.lineTo(rightEdge[i].x, rightEdge[i].y);
  ctx.closePath();

  if (soft) {
    ctx.fillStyle = pal.trunkBack;
    ctx.fill();
    return;
  }

  // 3D cylindrical bark shading facing the center clearing
  const midX = (baseX + topX) * 0.5;
  const grad = ctx.createLinearGradient(midX - baseW * 0.75, 0, midX + baseW * 0.75, 0);
  if (lightSide > 0) {
    grad.addColorStop(0, pal.trunkDark);
    grad.addColorStop(0.56, pal.trunkMid);
    grad.addColorStop(0.86, pal.trunkLit);
    grad.addColorStop(1, pal.mossTop);
  } else {
    grad.addColorStop(0, pal.mossTop);
    grad.addColorStop(0.14, pal.trunkLit);
    grad.addColorStop(0.44, pal.trunkMid);
    grad.addColorStop(1, pal.trunkDark);
  }
  ctx.fillStyle = grad;
  ctx.fill();

  // Subtle vertical bark fissures clipped cleanly inside the trunk silhouette
  ctx.save();
  ctx.clip();
  const fissureCount = Math.max(6, Math.floor(baseW / 6));
  for (let f = 0; f < fissureCount; f += 1) {
    const lane = (f / (fissureCount - 1) - 0.5) * 0.92;
    ctx.beginPath();
    for (let i = 0; i <= steps; i += 1) {
      const p = centerPts[i];
      const fx = p.x + lane * p.w + Math.sin(i * 0.7 + f * 2.1 + seed) * 2.2;
      if (i === 0) ctx.moveTo(fx, p.y);
      else ctx.lineTo(fx, p.y);
    }
    ctx.strokeStyle = f % 3 === 0 ? pal.barkHi : pal.barkFissure;
    ctx.globalAlpha = f % 3 === 0 ? 0.3 : 0.6;
    ctx.lineWidth = rand(1.1, 2.4);
    ctx.stroke();
  }
  ctx.globalAlpha = 1;

  // Velvet moss cushions clinging along the clearing-facing bark edge
  for (let i = 0; i < steps; i += 1) {
    if (Math.sin(i * 0.72 + seed * 1.9) < -0.15) continue;
    const p = centerPts[i];
    const mx = lightSide > 0 ? p.x + p.w * 0.4 : p.x - p.w * 0.4;
    ctx.beginPath();
    ctx.ellipse(mx, p.y, rand(4, p.w * 0.2), rand(10, 26), 0, 0, Math.PI * 2);
    ctx.fillStyle = pal.mossTop;
    ctx.globalAlpha = 0.56;
    ctx.fill();
  }
  // Pale lichen patches scattered organically on thick bark
  for (let l = 0; l < 11; l += 1) {
    const idx = Math.floor(rand(2, steps - 2));
    const p = centerPts[idx];
    ctx.beginPath();
    ctx.ellipse(p.x + rand(-p.w * 0.28, p.w * 0.28), p.y, rand(2.5, 6), rand(1.4, 3.2), rand(-0.4, 0.4), 0, Math.PI * 2);
    ctx.fillStyle = pal.lichen;
    ctx.globalAlpha = 0.65;
    ctx.fill();
  }
  ctx.restore();

  // Backlit rim stroke along the sunlit clearing side
  const litEdge = lightSide > 0 ? rightEdge : leftEdge;
  ctx.beginPath();
  ctx.moveTo(litEdge[0].x, litEdge[0].y);
  for (let i = 1; i < litEdge.length; i += 1) ctx.lineTo(litEdge[i].x, litEdge[i].y);
  ctx.strokeStyle = pal.trunkRim;
  ctx.lineWidth = 1.6;
  ctx.stroke();

  // Spiraling woody liana winding up the trunk
  ctx.beginPath();
  for (let i = 0; i <= steps; i += 1) {
    const t = i / steps;
    const p = centerPts[i];
    const lx = p.x + Math.sin(t * Math.PI * 3.1 + seed) * p.w * 0.44;
    if (i === 0) ctx.moveTo(lx, p.y);
    else ctx.lineTo(lx, p.y);
  }
  ctx.strokeStyle = pal.liana;
  ctx.lineWidth = Math.max(3.2, baseW * 0.09);
  ctx.lineCap = "round";
  ctx.stroke();
  ctx.strokeStyle = pal.mossTop;
  ctx.lineWidth = Math.max(1.2, baseW * 0.03);
  ctx.stroke();

  // Flared gripping buttress root ribs extending into the floor corner
  const rootDir = lightSide;
  const rPts = [
    { x: baseX + rootDir * baseW * 0.2, y: h * 0.78 },
    { x: baseX + rootDir * baseW * 0.85, y: h * 0.91 },
    { x: baseX + rootDir * baseW * 1.9, y: h + 18 },
  ];
  drawGnarledBarkBranch(ctx, rPts, Math.max(12, baseW * 0.28), 6, pal, seed + 3.1);
}

function drawGnarledBarkBranch(ctx, pts, baseW, tipW, palette, seed = 0) {
  const samples = 34;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  const coords = [];
  for (let s = 0; s <= samples; s += 1) {
    const t = s / samples;
    const p = evalCatmullRom(pts, t);
    const knot = 1 + Math.sin(t * 17 + seed) * 0.08 + Math.sin(t * 7.3 + seed * 2) * 0.05;
    coords.push({
      x: p.x,
      y: p.y,
      t,
      w: Math.max(1.2, (baseW + (tipW - baseW) * Math.pow(t, 0.82)) * knot),
    });
  }

  // Pass 1: dark shadowed underside
  for (let s = 0; s < samples; s += 1) {
    const a = coords[s];
    const b = coords[s + 1];
    ctx.beginPath();
    ctx.moveTo(a.x, a.y + 1.8);
    ctx.lineTo(b.x, b.y + 1.8);
    ctx.strokeStyle = palette.barkDark;
    ctx.lineWidth = a.w + 1.8;
    ctx.stroke();
  }

  // Pass 2: main cedar/mahogany woody body
  for (let s = 0; s < samples; s += 1) {
    const a = coords[s];
    const b = coords[s + 1];
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.strokeStyle = palette.bark;
    ctx.lineWidth = a.w;
    ctx.stroke();
  }

  // Pass 3: broken fibrous bark ridges & darker longitudinal fissures
  for (let s = 0; s < samples; s += 1) {
    const a = coords[s];
    const b = coords[s + 1];
    if (a.w < 3.5) continue;
    const ang = Math.atan2(b.y - a.y, b.x - a.x);
    const nx = -Math.sin(ang);
    const ny = Math.cos(ang);
    if ((s + Math.floor(seed)) % 2 === 0) {
      const off = (Math.sin(s * 2.7 + seed) * 0.24 - 0.14) * a.w;
      ctx.beginPath();
      ctx.moveTo(a.x + nx * off, a.y + ny * off);
      ctx.lineTo(b.x + nx * off * 0.9, b.y + ny * off * 0.9);
      ctx.strokeStyle = palette.barkHi;
      ctx.lineWidth = Math.max(0.8, a.w * 0.16);
      ctx.stroke();
    }
    if (a.w > 7 && Math.sin(s * 3.9 + seed) > -0.1) {
      const off = (Math.cos(s * 1.9 + seed) * 0.28 + 0.08) * a.w;
      ctx.beginPath();
      ctx.moveTo(a.x + nx * off, a.y + ny * off);
      ctx.lineTo(b.x + nx * off, b.y + ny * off);
      ctx.strokeStyle = palette.barkFissure;
      ctx.lineWidth = Math.max(0.7, a.w * 0.1);
      ctx.stroke();
    }
  }

  // Pass 4: patchy velvet moss cushions & pale lichen along the sky-facing upper bark edge
  for (let s = 0; s < samples; s += 1) {
    const a = coords[s];
    const b = coords[s + 1];
    if (a.t > 0.84) continue;
    const patch = Math.sin(s * 0.85 + seed * 1.7) + Math.sin(s * 2.3 + seed) * 0.45;
    if (patch > -0.05) {
      ctx.beginPath();
      ctx.moveTo(a.x, a.y - a.w * 0.36);
      ctx.lineTo(b.x, b.y - b.w * 0.34);
      ctx.strokeStyle = palette.mossTop;
      ctx.lineWidth = Math.max(2.0, a.w * 0.42);
      ctx.stroke();
      if (patch > 0.6) {
        ctx.beginPath();
        ctx.moveTo(a.x, a.y - a.w * 0.46);
        ctx.lineTo(b.x, b.y - b.w * 0.44);
        ctx.strokeStyle = palette.mossHi;
        ctx.lineWidth = Math.max(1.0, a.w * 0.16);
        ctx.stroke();
      }
    }
    // Subtle pale lichen flecks on thick mature bark
    if (a.w > 10 && Math.sin(s * 5.1 + seed) > 0.55) {
      ctx.beginPath();
      ctx.ellipse(a.x, a.y + Math.sin(s * 1.3) * a.w * 0.22, rand(2, 4.5), rand(1.1, 2.2), 0.2, 0, Math.PI * 2);
      ctx.fillStyle = palette.lichen;
      ctx.fill();
    }
  }
}

function buildDistantForestCanvas(pal, w, h) {
  const pad = 44;
  const cw = Math.max(1, Math.round((w + pad * 2) * dpr));
  const ch = Math.max(1, Math.round(h * dpr));
  const off = document.createElement("canvas");
  off.width = cw;
  off.height = ch;
  const c = off.getContext("2d");
  c.setTransform(dpr, 0, 0, dpr, 0, 0);

  const totalW = w + pad * 2;

  // Backlit misty forest clearing glow so distant trunks separate with genuine depth
  const sky = c.createRadialGradient(totalW * 0.5, h * 0.14, 40, totalW * 0.5, h * 0.32, Math.max(totalW * 0.58, h * 0.72));
  sky.addColorStop(0, pal.skyGlow);
  sky.addColorStop(1, "rgba(0,0,0,0)");
  c.fillStyle = sky;
  c.fillRect(0, 0, totalW, h);

  // Soft distant canopy crown silhouettes along upper sky
  const cloudCount = Math.max(14, Math.floor(totalW / 88));
  for (let i = 0; i < cloudCount; i += 1) {
    const cx = (totalW / (cloudCount - 1)) * i + rand(-36, 36);
    const cy = rand(-18, 48);
    const rx = rand(72, 155);
    const ry = rand(38, 86);
    const cg = c.createRadialGradient(cx, cy, 8, cx, cy, rx);
    cg.addColorStop(0, pal.farCanopy);
    cg.addColorStop(1, "rgba(0,0,0,0)");
    c.fillStyle = cg;
    c.beginPath();
    c.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
    c.fill();
  }

  // Far vertical giant cedar trunks spanning the full width (behind haze)
  const farCount = w < 640 ? 7 : 13;
  for (let i = 0; i < farCount; i += 1) {
    const tx = (totalW / farCount) * (i + rand(0.15, 0.85));
    const tw = rand(18, 48);
    const lean = rand(-22, 22);
    const buttress = tw * rand(1.45, 2.05);
    c.beginPath();
    c.moveTo(tx - buttress, h + 6);
    c.quadraticCurveTo(tx - tw * 0.56, h * 0.85, tx - tw * 0.5 + lean * 0.4, h * 0.52);
    c.quadraticCurveTo(tx - tw * 0.45 + lean * 0.8, h * 0.2, tx - tw * 0.36 + lean, -10);
    c.lineTo(tx + tw * 0.36 + lean, -10);
    c.quadraticCurveTo(tx + tw * 0.45 + lean * 0.8, h * 0.2, tx + tw * 0.5 + lean * 0.4, h * 0.52);
    c.quadraticCurveTo(tx + tw * 0.56, h * 0.85, tx + buttress, h + 6);
    c.closePath();
    c.fillStyle = pal.farTrunk;
    c.fill();
  }

  // Atmospheric haze veil separating far and mid-ground trunks
  const haze = c.createLinearGradient(0, 0, 0, h);
  haze.addColorStop(0, pal.hazeTop);
  haze.addColorStop(0.55, "rgba(0,0,0,0)");
  haze.addColorStop(1, pal.hazeBot);
  c.fillStyle = haze;
  c.fillRect(0, 0, totalW, h);

  // Mid-distance towering trunks framing the clearing
  const midPositions = w < 640 ? [0.09, 0.25, 0.77, 0.91] : [0.08, 0.17, 0.26, 0.74, 0.83, 0.92];
  midPositions.forEach((frac) => {
    const tx = totalW * frac + rand(-20, 20);
    const tw = rand(28, 66);
    const lean = rand(-26, 26);
    const buttress = tw * rand(1.6, 2.2);
    c.beginPath();
    c.moveTo(tx - buttress, h + 8);
    c.quadraticCurveTo(tx - tw * 0.62, h * 0.84, tx - tw * 0.48 + lean * 0.45, h * 0.48);
    c.quadraticCurveTo(tx - tw * 0.44 + lean * 0.85, h * 0.18, tx - tw * 0.34 + lean, -12);
    c.lineTo(tx + tw * 0.34 + lean, -12);
    c.quadraticCurveTo(tx + tw * 0.44 + lean * 0.85, h * 0.18, tx + tw * 0.48 + lean * 0.45, h * 0.48);
    c.quadraticCurveTo(tx + tw * 0.62, h * 0.84, tx + buttress, h + 8);
    c.closePath();
    c.fillStyle = pal.midTrunk;
    c.fill();

    // Subtle mid-distance limb sweeping upward/inward behind header
    const dir = frac < 0.5 ? 1 : -1;
    c.beginPath();
    c.moveTo(tx + lean * 0.82, h * rand(0.08, 0.2));
    c.quadraticCurveTo(
      tx + lean * 0.82 + dir * rand(70, 140),
      h * rand(0.02, 0.1),
      tx + lean * 0.82 + dir * rand(150, 260),
      h * rand(-0.02, 0.09)
    );
    c.strokeStyle = pal.midTrunk;
    c.lineWidth = rand(5, 11);
    c.lineCap = "round";
    c.stroke();
  });

  // Soft forest-floor sword ferns silhouetted across the bottom behind mist
  const floorFerns = w < 640 ? 10 : 20;
  for (let i = 0; i < floorFerns; i += 1) {
    const fx = (totalW / (floorFerns - 1)) * i + rand(-24, 24);
    const isCenter = fx > totalW * 0.28 && fx < totalW * 0.72;
    const flen = isCenter ? rand(36, 70) : rand(80, 165);
    const fang = rand(-0.55, 0.55) + (fx < totalW * 0.5 ? 0.18 : -0.18);
    drawFernFrond(c, fx, h + 10, fang, flen, flen * 0.3, pal.farFern, pal.farFern);
  }

  return { canvas: off, pad };
}

function buildWingForestCanvas(pal, w, h) {
  // Pre-baked near rainforest scenery drawn on bgCanvas (BEHIND chat messages & header!):
  // massive mossy framing trunks + buttress roots + spiraling lianas + arched overhead canopy
  // + lush giant elephant-ear, monstera & sword-fern understory filling the side wings.
  const pad = 24;
  const cw = Math.max(1, Math.round((w + pad * 2) * dpr));
  const ch = Math.max(1, Math.round(h * dpr));
  const off = document.createElement("canvas");
  off.width = cw;
  off.height = ch;
  const c = off.getContext("2d");
  c.setTransform(dpr, 0, 0, dpr, 0, 0);
  c.translate(pad, 0);

  const isNarrow = w < 640;
  const isWide = w >= 1060;
  const wingReach = isWide ? clamp((w - 960) * 0.5 + 95, 175, 420) : isNarrow ? 72 : 165;
  const trunkW = isWide ? clamp(w * 0.052, 54, 96) : isNarrow ? 26 : 44;

  // 1. Secondary softer mossy trunks deeper inside the wings on wide screens
  if (isWide) {
    drawAncientTreeTrunk(
      c,
      {
        baseX: wingReach * 0.66,
        topX: wingReach * 0.56,
        baseW: trunkW * 0.58,
        topW: trunkW * 0.36,
        lightSide: 1,
        seed: 2.3,
        soft: true,
      },
      pal,
      h
    );
    drawAncientTreeTrunk(
      c,
      {
        baseX: w - wingReach * 0.68,
        topX: w - wingReach * 0.58,
        baseW: trunkW * 0.54,
        topW: trunkW * 0.34,
        lightSide: -1,
        seed: 6.1,
        soft: true,
      },
      pal,
      h
    );
  }

  // 2. Overhead arched canopy boughs sweeping behind the header (curved naturally up, never a flat bar)
  const overheadBranches = [
    {
      pts: [
        { x: trunkW * 0.2, y: h * 0.14 },
        { x: w * 0.18, y: h * 0.055 },
        { x: w * 0.34, y: 10 },
        { x: w * 0.52, y: -12 },
      ],
      baseW: isNarrow ? 12 : 20,
      tipW: 3,
      seed: 1.8,
    },
    {
      pts: [
        { x: w - trunkW * 0.2, y: h * 0.17 },
        { x: w * 0.82, y: h * 0.068 },
        { x: w * 0.65, y: 14 },
        { x: w * 0.45, y: -14 },
      ],
      baseW: isNarrow ? 11 : 18,
      tipW: 3,
      seed: 5.4,
    },
    // Mid-wing framing branch dipping softly from left trunk (outside chat column)
    {
      pts: [
        { x: trunkW * 0.32, y: h * 0.34 },
        { x: wingReach * 0.52, y: h * 0.28 },
        { x: wingReach * 0.88, y: h * 0.21 },
      ],
      baseW: isNarrow ? 7 : 12,
      tipW: 2.2,
      seed: 3.7,
    },
    // Mid-wing framing branch dipping softly from right trunk (outside chat column)
    {
      pts: [
        { x: w - trunkW * 0.32, y: h * 0.38 },
        { x: w - wingReach * 0.52, y: h * 0.31 },
        { x: w - wingReach * 0.86, y: h * 0.24 },
      ],
      baseW: isNarrow ? 7 : 11,
      tipW: 2.2,
      seed: 8.2,
    },
  ];
  overheadBranches.forEach((br) => {
    drawGnarledBarkBranch(c, br.pts, br.baseW, br.tipW, pal, br.seed);
    const leafCount = isNarrow ? 10 : 18;
    for (let i = 0; i < leafCount; i += 1) {
      const t = rand(0.06, 0.96);
      const p = evalCatmullRom(br.pts, t);
      const tang = evalCatmullRomTangent(br.pts, t);
      const len = rand(24, 52);
      const sh = i % 3 === 0 ? "monstera" : i % 2 === 0 ? "drip" : "lance";
      drawRealisticLeaf(
        c,
        p.x + rand(-14, 14),
        p.y + rand(-10, 12),
        tang + Math.PI * 0.5 + (i % 2 === 0 ? rand(-0.9, 0.9) : Math.PI + rand(-0.9, 0.9)),
        len,
        len * rand(0.34, 0.44),
        pal.leaves[i % pal.leaves.length],
        pal.vein,
        pal.rim,
        sh
      );
    }
    if (br.baseW >= 11) {
      const ep = evalCatmullRom(br.pts, rand(0.24, 0.52));
      drawEpiphyteCluster(c, ep.x, ep.y - br.baseW * 0.25, rand(0.75, 1.15), pal, rand(-0.2, 0.2));
    }
  });

  // 3. Massive ancient primary mossy trunks gripping both left & right edges!
  drawAncientTreeTrunk(
    c,
    {
      baseX: isNarrow ? 2 : trunkW * 0.22,
      topX: isNarrow ? -4 : trunkW * 0.08,
      baseW: trunkW,
      topW: trunkW * 0.62,
      lightSide: 1,
      seed: 0.7,
    },
    pal,
    h
  );
  drawAncientTreeTrunk(
    c,
    {
      baseX: isNarrow ? w - 2 : w - trunkW * 0.2,
      topX: isNarrow ? w + 4 : w - trunkW * 0.06,
      baseW: trunkW * 0.94,
      topW: trunkW * 0.58,
      lightSide: -1,
      seed: 4.1,
    },
    pal,
    h
  );

  // 4. Mossy forest-floor banks tucking bottom-left and bottom-right understory
  for (const side of [-1, 1]) {
    const bx = side < 0 ? wingReach * 0.36 : w - wingReach * 0.36;
    const bg = c.createRadialGradient(bx, h + 18, 20, bx, h + 10, wingReach * 1.15);
    bg.addColorStop(0, pal.floorBank);
    bg.addColorStop(1, "rgba(0,0,0,0)");
    c.fillStyle = bg;
    c.beginPath();
    c.ellipse(bx, h + 10, wingReach * 1.15, h * 0.26, 0, 0, Math.PI * 2);
    c.fill();
  }

  // 5. Lush rainforest understory filling BOTH lower-left & lower-right empty wing zones!
  for (const side of [-1, 1]) {
    const isLeft = side < 0;
    const xBase = isLeft ? 0 : w;
    const dir = isLeft ? 1 : -1;

    // Tall layered sword ferns behind the elephant ears
    const fernCount = isWide ? 7 : isNarrow ? 3 : 5;
    for (let i = 0; i < fernCount; i += 1) {
      const fx = xBase + dir * (wingReach * (i / Math.max(1, fernCount - 1)) * 0.85 + rand(-10, 10));
      const fy = h + 12 - rand(0, isWide ? 36 : 16);
      const flen = isNarrow ? rand(64, 118) : rand(120, Math.min(285, h * 0.36));
      const fang = dir * rand(0.16, 0.85);
      const col = pal.understory[i % pal.understory.length];
      drawFernFrond(c, fx, fy, fang, flen, flen * 0.28, col.base, col.mid);
    }

    // Sweeping giant Alocasia / Elephant-Ear broad tropical leaves
    const earCount = isWide ? 5 : isNarrow ? 2 : 3;
    for (let i = 0; i < earCount; i += 1) {
      const lx = xBase + dir * rand(wingReach * 0.08, wingReach * 0.72);
      const ly = h - rand(h * 0.06, isWide ? h * 0.36 : h * 0.2);
      const llen = isNarrow ? rand(46, 74) : rand(84, 152);
      const fang = dir * rand(0.18, 1.05);
      drawElephantEarLeaf(
        c,
        lx,
        ly,
        fang,
        llen,
        llen * rand(0.54, 0.68),
        pal.understory[i % pal.understory.length],
        pal.vein,
        pal.rim
      );
    }

    // Iconic split monstera & drip-tip understory leaves peeking out along the trunk base & mid-height
    const leafCount = isWide ? 11 : isNarrow ? 4 : 7;
    for (let i = 0; i < leafCount; i += 1) {
      const lx = xBase + dir * rand(0, wingReach * 0.62);
      const ly = h - rand(24, h * 0.56);
      const len = isNarrow ? rand(38, 60) : rand(56, 108);
      const sh = i % 2 === 0 ? "monstera" : "drip";
      drawRealisticLeaf(
        c,
        lx,
        ly,
        dir * rand(0.35, 1.75),
        len,
        len * rand(0.36, 0.5),
        pal.understory[i % pal.understory.length],
        pal.vein,
        pal.rim,
        sh
      );
    }

    // Mid-height epiphyte fern tufts sprouting directly off the ancient mossy trunk!
    const epiCount = isNarrow ? 2 : 4;
    for (let i = 0; i < epiCount; i += 1) {
      const ey = h * rand(0.24, 0.68);
      drawEpiphyteCluster(c, xBase + dir * (trunkW * 0.36), ey, isNarrow ? 0.72 : rand(0.9, 1.4), pal, dir * rand(0.35, 0.95));
    }
  }

  return { canvas: off, pad };
}

function buildForestForegroundStructure() {
  const isNarrow = vw < 640;
  // Foreground overlay stays STRICTLY inside outer margins outside the 960px chat/header column!
  const fgWing = vw > 1060 ? clamp((vw - 960) * 0.5 - 10, 56, 290) : clamp(vw * 0.1, 24, 82);

  // Subtle corner framing leaves & side fern fronds ONLY (zero branches crossing top header!)
  const leaves = [];
  for (const side of [-1, 1]) {
    const isLeft = side < 0;
    const x0 = isLeft ? -8 : vw + 8;
    const dir = isLeft ? 1 : -1;
    const count = isNarrow ? 6 : 14;
    for (let i = 0; i < count; i += 1) {
      const inUpperCorner = i < Math.ceil(count * 0.6);
      const x = x0 + dir * rand(0, fgWing * (inUpperCorner ? 0.36 : 0.22));
      const y = inUpperCorner ? rand(-12, 72) : rand(76, vh * 0.44);
      const len = isNarrow ? rand(24, 42) : rand(34, 62);
      const rShape = Math.random();
      const shape = rShape < 0.25 ? "monstera" : rShape < 0.6 ? "drip" : "lance";
      leaves.push({
        x,
        y,
        angle: dir * rand(1.15, 2.55),
        len,
        wid: len * rand(0.34, 0.45),
        shade: Math.floor(rand(0, 4)),
        shape,
        swayPhase: rand(0, Math.PI * 2),
      });
    }
  }

  // Hanging ferns peeking softly from outer left & right margins (clear of header pills!)
  const fgFerns = [
    { x: -12, y: rand(95, 145), angle: rand(1.18, 1.52), len: isNarrow ? 50 : 94, width: 20, phase: rand(0, 6) },
    { x: -10, y: rand(225, 290), angle: rand(1.26, 1.6), len: isNarrow ? 44 : 84, width: 18, phase: rand(0, 6) },
    { x: vw + 12, y: rand(105, 155), angle: rand(-1.52, -1.18), len: isNarrow ? 50 : 92, width: 20, phase: rand(0, 6) },
    { x: vw + 10, y: rand(235, 300), angle: rand(-1.6, -1.26), len: isNarrow ? 44 : 82, width: 18, phase: rand(0, 6) },
    { x: -8, y: vh + 10, angle: rand(0.28, 0.56), len: isNarrow ? 58 : 118, width: 24, phase: rand(0, 6) },
    { x: vw + 8, y: vh + 10, angle: rand(-0.56, -0.28), len: isNarrow ? 58 : 114, width: 24, phase: rand(0, 6) },
  ];

  // Spring-physics hanging vines, aerial roots & Spanish moss strictly in left & right outer wings
  const chains = [];
  const vinePerSide = vw > 1060 ? 5 : isNarrow ? 2 : 3;
  for (const side of [-1, 1]) {
    const isLeft = side < 0;
    for (let i = 0; i < vinePerSide; i += 1) {
      const frac = vinePerSide === 1 ? 0.4 : i / (vinePerSide - 1);
      const ax = isLeft ? rand(8, fgWing * (0.28 + frac * 0.62)) : vw - rand(8, fgWing * (0.28 + frac * 0.62));
      const ay = rand(-14, -6);
      const segCount = Math.floor(rand(8, 15) - frac * 3);
      const segLen = clamp(vh * rand(0.032, 0.044), 16, 30);
      chains.push(makePendulumChain(ax, ay, Math.max(5, segCount), segLen, "vine"));
    }
    const mossPerSide = vw > 1060 ? 10 : isNarrow ? 3 : 6;
    for (let i = 0; i < mossPerSide; i += 1) {
      const ax = isLeft ? rand(4, fgWing * 0.92) : vw - rand(4, fgWing * 0.92);
      const ay = rand(-14, -5);
      const segLen = rand(11, 20);
      const segCount = Math.floor(rand(6, 13));
      const kind = Math.random() < 0.2 ? "root" : "moss";
      chains.push(makePendulumChain(ax, ay, segCount, segLen, kind));
    }
  }

  return { leaves, fgFerns, chains };
}

function initForest() {
  const isLight = activeMode === "light";
  const pal = getForestPalette(isLight);
  const structure = buildForestForegroundStructure();
  const distantLayer = buildDistantForestCanvas(pal, vw, vh);
  const wingLayer = buildWingForestCanvas(pal, vw, vh);

  const fireflyCount = vw < 640 ? 22 : 40;
  const rays = Array.from({ length: 6 }, (_, i) => ({
    x: vw * (0.08 + i * 0.165) + rand(-36, 36),
    w: rand(68, 160),
    skew: rand(0.16, 0.32),
    phase: rand(0, Math.PI * 2),
    alpha: rand(0.04, 0.088),
  }));
  const mist = Array.from({ length: 9 }, (_, i) => ({
    x: (vw / 8) * i + rand(-60, 60),
    y: vh - rand(-16, 138),
    rx: rand(200, 380),
    ry: rand(68, 136),
    vx: rand(6, 15) * (i % 2 === 0 ? 1 : -1),
    phase: rand(0, Math.PI * 2),
  }));
  const motes = Array.from({ length: fireflyCount }, () => ({
    x: rand(0, vw),
    y: rand(0, vh),
    vx: rand(-9, 9),
    vy: rand(-9, 4),
    r: rand(1.3, 3.2),
    phase: rand(0, Math.PI * 2),
    speed: rand(1.0, 2.5),
  }));
  const fallingLeaves = Array.from({ length: vw < 640 ? 3 : 6 }, () => ({
    x: rand(0, vw),
    y: rand(-40, vh),
    vy: rand(14, 26),
    swayAmp: rand(18, 38),
    swayFreq: rand(0.65, 1.35),
    phase: rand(0, Math.PI * 2),
    len: rand(10, 17),
    shade: Math.floor(rand(0, 4)),
    spin: rand(0, Math.PI * 2),
  }));

  return {
    mode: activeMode,
    structure,
    distantLayer,
    wingLayer,
    rays,
    mist,
    motes,
    fallingLeaves,
    gust: 0,
  };
}

function stepForestChains(chains, dt, gust) {
  for (let c = 0; c < chains.length; c += 1) {
    const ch = chains[c];
    const wind =
      Math.sin(elapsed * 0.85 + ch.phase) * 26 * ch.swayAmp +
      Math.sin(elapsed * 2.0 + ch.phase * 1.7) * 11 +
      gust * 185;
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
  if (s.mode !== activeMode) {
    s.mode = activeMode;
    s.distantLayer = buildDistantForestCanvas(pal, vw, vh);
    s.wingLayer = buildWingForestCanvas(pal, vw, vh);
  }
  s.gust *= Math.pow(0.24, dt);

  // ---- Background canvas: misty depth forest, sunbeams, massive wing trunks/understory, mist ----
  bgCtx.clearRect(0, 0, vw, vh);

  // 1. Pre-baked distant giant cedar trunks & backlit atmospheric glow (deepest parallax)
  bgCtx.drawImage(
    s.distantLayer.canvas,
    -s.distantLayer.pad + pointer.nx * -12,
    0,
    vw + s.distantLayer.pad * 2,
    vh
  );

  // 2. Volumetric dappled sunbeams filtering between canopy boughs
  s.rays.forEach((ray) => {
    const pulse = 0.74 + 0.26 * Math.sin(elapsed * 0.42 + ray.phase);
    const alpha = ray.alpha * pulse * (isLight ? 1.48 : 1.0);
    const topX = ray.x + Math.sin(elapsed * 0.14 + ray.phase) * 26;
    const botX = topX + vh * ray.skew;
    const g = bgCtx.createLinearGradient(topX, 0, botX, vh * 0.94);
    g.addColorStop(0, `rgba(${pal.ray}, ${alpha.toFixed(3)})`);
    g.addColorStop(0.55, `rgba(${pal.ray}, ${(alpha * 0.36).toFixed(3)})`);
    g.addColorStop(1, `rgba(${pal.ray}, 0)`);
    bgCtx.fillStyle = g;
    bgCtx.beginPath();
    bgCtx.moveTo(topX - ray.w * 0.3, -20);
    bgCtx.lineTo(topX + ray.w * 0.4, -20);
    bgCtx.lineTo(botX + ray.w * 1.15, vh + 20);
    bgCtx.lineTo(botX - ray.w * 0.35, vh + 20);
    bgCtx.closePath();
    bgCtx.fill();
  });

  // 3. Occasional lazily drifting background leaves
  s.fallingLeaves.forEach((fl) => {
    fl.y += fl.vy * dt;
    if (fl.y > vh + 24) {
      fl.y = -24;
      fl.x = rand(0, vw);
    }
    const lx = fl.x + Math.sin(elapsed * fl.swayFreq + fl.phase) * fl.swayAmp;
    const ang = Math.sin(elapsed * fl.swayFreq + fl.phase) * 0.9 + fl.spin;
    bgCtx.save();
    bgCtx.globalAlpha = isLight ? 0.56 : 0.48;
    drawRealisticLeaf(bgCtx, lx, fl.y, ang, fl.len, fl.len * 0.42, pal.leaves[fl.shade], pal.vein, pal.rim, "lance");
    bgCtx.restore();
  });

  // 4. Massive mossy wing trunks, arched overhead canopy (BEHIND header!) & lush understory
  bgCtx.drawImage(
    s.wingLayer.canvas,
    -s.wingLayer.pad + pointer.nx * -4,
    0,
    vw + s.wingLayer.pad * 2,
    vh
  );

  // 5. Soft curling rainforest mist drifting across the buttress roots & floor
  s.mist.forEach((m) => {
    m.x += m.vx * dt;
    if (m.x < -m.rx) m.x = vw + m.rx;
    if (m.x > vw + m.rx) m.x = -m.rx;
    const alpha = (isLight ? 0.24 : 0.2) * (0.8 + 0.2 * Math.sin(elapsed * 0.28 + m.phase));
    const mg = bgCtx.createRadialGradient(m.x, m.y, 12, m.x, m.y, m.rx);
    mg.addColorStop(0, `rgba(${pal.mist}, ${alpha.toFixed(3)})`);
    mg.addColorStop(1, `rgba(${pal.mist}, 0)`);
    bgCtx.fillStyle = mg;
    bgCtx.beginPath();
    bgCtx.ellipse(m.x, m.y, m.rx, m.ry, 0, 0, Math.PI * 2);
    bgCtx.fill();
  });

  // 6. Gently wandering fireflies (dark) / sunlit pollen motes (light)
  s.motes.forEach((m) => {
    m.vx += Math.sin(elapsed * 0.7 + m.phase) * 8 * dt;
    m.vy += Math.cos(elapsed * 0.55 + m.phase * 1.3) * 6 * dt;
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
    m.vx = clamp(m.vx * 0.985, -32, 32);
    m.vy = clamp(m.vy * 0.985, -32, 32);
    m.x += m.vx * dt;
    m.y += m.vy * dt;
    if (m.x < -12) m.x = vw + 12;
    if (m.x > vw + 12) m.x = -12;
    if (m.y < -12) m.y = vh + 12;
    if (m.y > vh + 12) m.y = -12;

    const glow = 0.25 + 0.75 * Math.pow(0.5 + 0.5 * Math.sin(elapsed * m.speed + m.phase), 2.2);
    const rg = bgCtx.createRadialGradient(m.x, m.y, 0.2, m.x, m.y, m.r * (isLight ? 2.8 : 4.4));
    rg.addColorStop(0, `rgba(${pal.firefly}, ${(glow * (isLight ? 0.68 : 0.9)).toFixed(3)})`);
    rg.addColorStop(0.35, `rgba(${pal.firefly}, ${(glow * 0.32).toFixed(3)})`);
    rg.addColorStop(1, `rgba(${pal.firefly}, 0)`);
    bgCtx.fillStyle = rg;
    bgCtx.beginPath();
    bgCtx.arc(m.x, m.y, m.r * (isLight ? 2.8 : 4.4), 0, Math.PI * 2);
    bgCtx.fill();
  });

  // ---- Foreground canvas: ONLY outer-wing hanging vines, moss, ferns & corner leaves (header stays clear!) ----
  if (!fgCtx) return;
  fgCtx.clearRect(0, 0, vw, vh);
  const { leaves, fgFerns, chains } = s.structure;
  stepForestChains(chains, dt, s.gust);

  // 1. Trailing Spanish moss, filamentous algae & thin aerial roots
  chains.forEach((ch) => {
    if (ch.kind === "vine") return;
    drawSmoothCurve(fgCtx, ch.pts);
    fgCtx.strokeStyle = ch.kind === "root" ? pal.root : pal.algae;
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
      fgCtx.lineWidth = 0.9;
      fgCtx.stroke();
    });
  });

  // 2. Spring-physics leafy jungle vines in outer wings
  chains.forEach((ch) => {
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
        lf.shape
      );
    });
  });

  // 3. Framing ferns (outer sides & bottom corners)
  fgFerns.forEach((f) => {
    const sway = Math.sin(elapsed * 1.05 + f.phase) * 0.055 + s.gust * 0.08;
    drawFernFrond(fgCtx, f.x, f.y, f.angle + sway, f.len, f.width, pal.vine, pal.leaves[1].mid);
  });

  // 4. Outer corner tropical, drip-tip & monstera leaves
  leaves.forEach((lf) => {
    const sway = Math.sin(elapsed * 1.12 + lf.swayPhase) * 0.065 + s.gust * 0.1;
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
      lf.shape
    );
  });
}

/* ==================== OCEAN (REALISTIC KELP FOREST & REEF CANYON) ==================== */
function getOceanPalette(isLight) {
  if (isLight) {
    return {
      surfaceGlow: "rgba(244, 252, 253, 0.72)",
      surfaceRim: "rgba(182, 228, 236, 0.34)",
      farRidge: "rgba(74, 132, 144, 0.22)",
      midRidge: "rgba(48, 108, 122, 0.34)",
      hazeBot: "rgba(184, 220, 226, 0.44)",
      sandTop: "rgba(156, 184, 184, 0.56)",
      sandBot: "rgba(122, 154, 160, 0.68)",
      rockDark: "#244952",
      rockMid: "#366570",
      rockLit: "#578c96",
      rockRim: "rgba(218, 244, 248, 0.42)",
      kelpStem: "rgba(34, 92, 86, 0.72)",
      kelpBlade: "rgba(46, 118, 102, 0.56)",
      kelpEdge: "rgba(116, 178, 160, 0.34)",
      coralColors: ["#7d5d58", "#4e7c7a", "#8a7662", "#476975"],
      sponge: ["#6d8478", "#5b7d82"],
      caustic: "236, 250, 252",
      fish: "rgba(28, 76, 90, 0.34)",
      snow: "rgba(255, 255, 255, 0.5)",
      bubbleStroke: "rgba(24, 102, 120, 0.34)",
      plankton: "28, 132, 150",
      ripple: "28, 118, 136",
    };
  }
  return {
    surfaceGlow: "rgba(86, 158, 172, 0.34)",
    surfaceRim: "rgba(136, 206, 218, 0.22)",
    farRidge: "rgba(8, 24, 32, 0.62)",
    midRidge: "rgba(10, 32, 42, 0.78)",
    hazeBot: "rgba(10, 38, 48, 0.5)",
    sandTop: "rgba(14, 38, 46, 0.76)",
    sandBot: "rgba(5, 16, 22, 0.92)",
    rockDark: "#061116",
    rockMid: "#102832",
    rockLit: "#204754",
    rockRim: "rgba(116, 192, 206, 0.26)",
    kelpStem: "rgba(18, 72, 68, 0.8)",
    kelpBlade: "rgba(24, 94, 84, 0.62)",
    kelpEdge: "rgba(96, 170, 160, 0.26)",
    coralColors: ["#4f3c3a", "#265054", "#4a433d", "#243f52"],
    sponge: ["#284d49", "#24434c"],
    caustic: "120, 198, 210",
    fish: "rgba(118, 182, 196, 0.26)",
    snow: "rgba(190, 228, 236, 0.36)",
    bubbleStroke: "rgba(176, 224, 232, 0.38)",
    plankton: "126, 208, 216",
    ripple: "136, 208, 220",
  };
}

function drawSeaFanBranch(ctx, x, y, angle, len, width, depth, color) {
  if (depth <= 0 || len < 4) return;
  const ex = x + Math.cos(angle) * len;
  const ey = y + Math.sin(angle) * len;
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.quadraticCurveTo(
    x + Math.cos(angle + 0.14) * len * 0.55,
    y + Math.sin(angle + 0.14) * len * 0.55,
    ex,
    ey
  );
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = "round";
  ctx.stroke();

  const spread = depth > 2 ? rand(0.32, 0.52) : rand(0.28, 0.48);
  drawSeaFanBranch(ctx, ex, ey, angle - spread, len * rand(0.68, 0.8), width * 0.68, depth - 1, color);
  drawSeaFanBranch(ctx, ex, ey, angle + spread, len * rand(0.68, 0.8), width * 0.68, depth - 1, color);
  if (depth >= 3 && Math.random() < 0.45) {
    drawSeaFanBranch(ctx, ex, ey, angle + rand(-0.12, 0.12), len * 0.72, width * 0.64, depth - 1, color);
  }
}

function drawReefRockMass(ctx, x0, y0, width, height, side, pal) {
  // Sculpted layered volcanic canyon boulder with sunlit top edge facing surface clearing
  const dir = side < 0 ? 1 : -1;
  ctx.beginPath();
  ctx.moveTo(x0, y0 + 24);
  ctx.lineTo(x0, y0 - height);
  ctx.bezierCurveTo(
    x0 + dir * width * 0.28,
    y0 - height * 1.08,
    x0 + dir * width * 0.46,
    y0 - height * 0.78,
    x0 + dir * width * 0.62,
    y0 - height * 0.56
  );
  ctx.bezierCurveTo(
    x0 + dir * width * 0.82,
    y0 - height * 0.48,
    x0 + dir * width * 0.94,
    y0 - height * 0.24,
    x0 + dir * width,
    y0 + 24
  );
  ctx.closePath();

  const grad = ctx.createLinearGradient(x0, y0 - height, x0 + dir * width * 0.9, y0);
  grad.addColorStop(0, pal.rockLit);
  grad.addColorStop(0.42, pal.rockMid);
  grad.addColorStop(1, pal.rockDark);
  ctx.fillStyle = grad;
  ctx.fill();

  // Subtle caustic top rim highlight
  ctx.beginPath();
  ctx.moveTo(x0, y0 - height);
  ctx.bezierCurveTo(
    x0 + dir * width * 0.28,
    y0 - height * 1.08,
    x0 + dir * width * 0.46,
    y0 - height * 0.78,
    x0 + dir * width * 0.62,
    y0 - height * 0.56
  );
  ctx.strokeStyle = pal.rockRim;
  ctx.lineWidth = 1.6;
  ctx.stroke();

  // Textured rocky strata cracks inside mass
  ctx.save();
  ctx.clip();
  for (let i = 0; i < 6; i += 1) {
    const sy = y0 - height * rand(0.18, 0.84);
    ctx.beginPath();
    ctx.moveTo(x0, sy);
    ctx.quadraticCurveTo(x0 + dir * width * 0.45, sy + rand(-14, 18), x0 + dir * width * 0.88, sy + rand(-8, 22));
    ctx.strokeStyle = pal.rockDark;
    ctx.globalAlpha = 0.34;
    ctx.lineWidth = rand(1.4, 3.2);
    ctx.stroke();
  }
  ctx.restore();
}

function drawCoralTubes(ctx, x, y, count, scale, color, rim) {
  for (let i = 0; i < count; i += 1) {
    const off = (i - (count - 1) * 0.5) * 9 * scale;
    const h = rand(22, 48) * scale;
    const w = rand(5.5, 9) * scale;
    const lean = (i - (count - 1) * 0.5) * 0.14 + rand(-0.08, 0.08);
    ctx.save();
    ctx.translate(x + off, y);
    ctx.rotate(lean);
    ctx.beginPath();
    ctx.moveTo(-w * 0.5, 4);
    ctx.lineTo(-w * 0.62, -h);
    ctx.quadraticCurveTo(0, -h - 4, w * 0.62, -h);
    ctx.lineTo(w * 0.5, 4);
    ctx.closePath();
    ctx.fillStyle = color;
    ctx.fill();
    ctx.beginPath();
    ctx.ellipse(0, -h, w * 0.56, w * 0.28, 0, 0, Math.PI * 2);
    ctx.fillStyle = rim;
    ctx.fill();
    ctx.restore();
  }
}

function buildOceanDistantCanvas(pal, w, h) {
  const pad = 40;
  const cw = Math.max(1, Math.round((w + pad * 2) * dpr));
  const ch = Math.max(1, Math.round(h * dpr));
  const off = document.createElement("canvas");
  off.width = cw;
  off.height = ch;
  const c = off.getContext("2d");
  c.setTransform(dpr, 0, 0, dpr, 0, 0);
  const totalW = w + pad * 2;

  // Overhead Snell's-window sunlit / moonlit ocean surface glow
  const sky = c.createRadialGradient(totalW * 0.5, -h * 0.04, 30, totalW * 0.5, h * 0.12, Math.max(totalW * 0.6, h * 0.72));
  sky.addColorStop(0, pal.surfaceGlow);
  sky.addColorStop(0.55, pal.surfaceRim);
  sky.addColorStop(1, "rgba(0,0,0,0)");
  c.fillStyle = sky;
  c.fillRect(0, 0, totalW, h);

  // Far submerged reef ridge silhouette
  c.beginPath();
  c.moveTo(0, h + 10);
  c.lineTo(0, h * 0.72);
  for (let x = 0; x <= totalW + 80; x += 90) {
    const f = x / totalW;
    const valley = Math.sin(f * Math.PI) * h * 0.14; // dips lower in center for canyon feel
    c.lineTo(x, h * 0.64 + valley + Math.sin(f * 13 + 0.5) * 18);
  }
  c.lineTo(totalW, h + 10);
  c.closePath();
  c.fillStyle = pal.farRidge;
  c.fill();

  // Underwater haze band separating canyon depths
  const haze = c.createLinearGradient(0, h * 0.42, 0, h);
  haze.addColorStop(0, "rgba(0,0,0,0)");
  haze.addColorStop(1, pal.hazeBot);
  c.fillStyle = haze;
  c.fillRect(0, h * 0.4, totalW, h * 0.6);

  // Mid-distance jagged reef canyon shoulders rising toward left/right wings
  c.beginPath();
  c.moveTo(0, h + 10);
  c.lineTo(0, h * 0.56);
  for (let x = 0; x <= totalW + 60; x += 65) {
    const f = x / totalW;
    const dip = Math.sin(f * Math.PI) * h * 0.25;
    c.lineTo(x, h * 0.6 + dip + Math.cos(f * 19 + 1.4) * 16);
  }
  c.lineTo(totalW, h + 10);
  c.closePath();
  c.fillStyle = pal.midRidge;
  c.fill();

  // Soft undulating sandy seabed
  const sg = c.createLinearGradient(0, h * 0.88, 0, h);
  sg.addColorStop(0, pal.sandTop);
  sg.addColorStop(1, pal.sandBot);
  c.beginPath();
  c.moveTo(0, h + 10);
  c.quadraticCurveTo(totalW * 0.28, h * 0.9, totalW * 0.52, h * 0.95);
  c.quadraticCurveTo(totalW * 0.78, h * 0.99, totalW, h * 0.9);
  c.lineTo(totalW, h + 10);
  c.closePath();
  c.fillStyle = sg;
  c.fill();

  return { canvas: off, pad };
}

function buildOceanWingCanvas(pal, w, h) {
  const pad = 24;
  const cw = Math.max(1, Math.round((w + pad * 2) * dpr));
  const ch = Math.max(1, Math.round(h * dpr));
  const off = document.createElement("canvas");
  off.width = cw;
  off.height = ch;
  const c = off.getContext("2d");
  c.setTransform(dpr, 0, 0, dpr, 0, 0);
  c.translate(pad, 0);

  const isNarrow = w < 640;
  const isWide = w >= 1060;
  const wingW = isWide ? clamp((w - 960) * 0.5 + 80, 175, 420) : isNarrow ? 76 : 165;

  for (const side of [-1, 1]) {
    const isLeft = side < 0;
    const x0 = isLeft ? -16 : w + 16;
    const dir = isLeft ? 1 : -1;

    // Back taller volcanic rock shelf climbing halfway up side wings
    drawReefRockMass(
      c,
      x0,
      h,
      wingW * 0.88,
      isNarrow ? h * 0.24 : h * rand(0.36, 0.46),
      side,
      pal
    );

    // Gorgonian branching sea fans rooted onto the rock shelves
    const fanCount = isWide ? 4 : isNarrow ? 1 : 2;
    for (let i = 0; i < fanCount; i += 1) {
      const fx = x0 + dir * rand(wingW * 0.14, wingW * 0.62);
      const fy = h - rand(h * 0.12, isWide ? h * 0.3 : h * 0.18);
      drawSeaFanBranch(
        c,
        fx,
        fy,
        -Math.PI * 0.5 + dir * rand(0.08, 0.38),
        isNarrow ? 20 : rand(26, 44),
        isNarrow ? 2.4 : rand(2.8, 4.2),
        isWide ? 4 : 3,
        pal.coralColors[i % pal.coralColors.length]
      );
    }

    // Foreground lower boulder step grounding the bottom corner
    drawReefRockMass(
      c,
      x0,
      h + 8,
      wingW * 1.06,
      isNarrow ? h * 0.14 : h * rand(0.2, 0.26),
      side,
      pal
    );

    // Clustered tube sponges & soft reef outcrops
    const tubeClusters = isWide ? 3 : 1;
    for (let i = 0; i < tubeClusters; i += 1) {
      const tx = x0 + dir * rand(wingW * 0.18, wingW * 0.78);
      const ty = h - rand(12, isWide ? h * 0.14 : 32);
      drawCoralTubes(
        c,
        tx,
        ty,
        isNarrow ? 3 : Math.floor(rand(3, 6)),
        isNarrow ? 0.65 : rand(0.85, 1.25),
        pal.sponge[i % pal.sponge.length],
        pal.rockRim
      );
    }
  }

  return { canvas: off, pad };
}

function initOcean() {
  const isLight = activeMode === "light";
  const pal = getOceanPalette(isLight);
  const distantLayer = buildOceanDistantCanvas(pal, vw, vh);
  const wingLayer = buildOceanWingCanvas(pal, vw, vh);
  const isNarrow = vw < 640;
  const isWide = vw >= 1060;
  const wingW = isWide ? clamp((vw - 960) * 0.5 + 80, 175, 420) : isNarrow ? 76 : 165;

  // Giant swaying Pacific kelp stalks rising richly up BOTH side wings (outside chat!)
  const kelp = [];
  for (const side of [-1, 1]) {
    const isLeft = side < 0;
    const count = isWide ? 6 : isNarrow ? 2 : 4;
    for (let i = 0; i < count; i += 1) {
      const frac = i / Math.max(1, count - 1);
      const x = isLeft ? rand(10, wingW * (0.3 + frac * 0.58)) : vw - rand(10, wingW * (0.3 + frac * 0.58));
      const kh = rand(vh * 0.34, vh * (isWide ? 0.88 : 0.62));
      const segs = Math.max(5, Math.floor(kh / 56));
      kelp.push({
        x,
        h: kh,
        segs,
        phase: rand(0, Math.PI * 2),
        swayOffset: 0,
        blades: Array.from({ length: segs }, (_, b) => ({
          side: (b + i) % 2 === 0 ? 1 : -1,
          len: rand(22, 42) * (1 - (b / segs) * 0.35),
          wid: rand(6, 11),
        })),
      });
    }
  }

  // Translucent pulsing jellyfish gracefully drifting through the canyon
  const jellyCount = isNarrow ? 3 : 5;
  const jellies = Array.from({ length: jellyCount }, (_, i) => ({
    x: i % 2 === 0 ? rand(vw * 0.06, Math.max(vw * 0.28, wingW * 0.9)) : rand(Math.min(vw * 0.72, vw - wingW * 0.9), vw * 0.94),
    y: rand(vh * 0.14, vh * 0.78),
    vx: rand(-10, 10),
    vy: rand(-14, -6),
    r: rand(20, 38),
    phase: rand(0, Math.PI * 2),
    hue: rand(186, 206),
    tentacles: Math.floor(rand(5, 8)),
  }));

  // Distant silhouetted fish schools
  const schools = Array.from({ length: isNarrow ? 1 : 2 }, (_, si) => {
    const dir = si % 2 === 0 ? 1 : -1;
    const baseY = vh * (si === 0 ? 0.34 : 0.58);
    const count = isNarrow ? 7 : 12;
    return {
      dir,
      x: dir > 0 ? rand(0, vw * 0.5) : rand(vw * 0.5, vw),
      y: baseY,
      speed: rand(24, 38),
      phase: rand(0, Math.PI * 2),
      fish: Array.from({ length: count }, () => ({
        ox: rand(-58, 58),
        oy: rand(-22, 22),
        size: rand(5.5, 10.5),
        phase: rand(0, Math.PI * 2),
      })),
    };
  });

  // Bubble vents anchored to the left & right reef rocks + ambient rising bubbles
  const ventXs = [wingW * 0.28, wingW * 0.62, vw - wingW * 0.3, vw - wingW * 0.64];
  const bubbles = Array.from({ length: isNarrow ? 22 : 46 }, (_, i) => {
    const isVent = i < 20;
    return {
      x: isVent ? ventXs[i % ventXs.length] + rand(-12, 12) : rand(0, vw),
      y: rand(0, vh),
      r: isVent ? rand(1.6, 4.4) : rand(1.8, 5.2),
      vy: rand(20, 52),
      phase: rand(0, Math.PI * 2),
      ventX: isVent ? ventXs[i % ventXs.length] : null,
    };
  });

  // Marine snow (tiny backlit sinking organic particles for real underwater depth)
  const snow = Array.from({ length: isNarrow ? 28 : 56 }, () => ({
    x: rand(0, vw),
    y: rand(0, vh),
    r: rand(0.7, 1.8),
    vy: rand(4, 13),
    phase: rand(0, Math.PI * 2),
  }));

  const caustics = Array.from({ length: 7 }, (_, i) => ({
    x: (vw / 6) * i + rand(-30, 30),
    w: rand(68, 155),
    phase: rand(0, Math.PI * 2),
  }));

  return {
    mode: activeMode,
    distantLayer,
    wingLayer,
    kelp,
    jellies,
    schools,
    bubbles,
    snow,
    caustics,
    plankton: [],
    ripples: [],
  };
}

function drawOcean(dt) {
  const isLight = activeMode === "light";
  const pal = getOceanPalette(isLight);
  const s = worldState;
  if (s.mode !== activeMode) {
    s.mode = activeMode;
    s.distantLayer = buildOceanDistantCanvas(pal, vw, vh);
    s.wingLayer = buildOceanWingCanvas(pal, vw, vh);
  }
  bgCtx.clearRect(0, 0, vw, vh);

  // 1. Pre-baked deep reef canyon, Snell's window glow & sandy seabed (parallax)
  bgCtx.drawImage(
    s.distantLayer.canvas,
    -s.distantLayer.pad + pointer.nx * -10,
    0,
    vw + s.distantLayer.pad * 2,
    vh
  );

  // 2. Gentle undulating water-surface caustic ribbons along top edge
  bgCtx.save();
  bgCtx.beginPath();
  for (let x = 0; x <= vw; x += 24) {
    const wy = 16 + Math.sin(x * 0.015 + elapsed * 1.15) * 6 + Math.cos(x * 0.032 - elapsed * 0.7) * 3;
    if (x === 0) bgCtx.moveTo(x, wy);
    else bgCtx.lineTo(x, wy);
  }
  bgCtx.lineTo(vw, -8);
  bgCtx.lineTo(0, -8);
  bgCtx.closePath();
  bgCtx.fillStyle = pal.surfaceRim;
  bgCtx.fill();
  bgCtx.restore();

  // 3. Volumetric caustic light shafts slicing diagonally down
  s.caustics.forEach((c) => {
    const wave = Math.sin(elapsed * 0.62 + c.phase) * 36;
    const alpha = (isLight ? 0.14 : 0.068) * (0.65 + 0.35 * Math.sin(elapsed * 1.1 + c.phase));
    const x = c.x + wave;
    const g = bgCtx.createLinearGradient(x, 0, x + 80, vh * 0.9);
    g.addColorStop(0, `rgba(${pal.caustic}, ${alpha.toFixed(3)})`);
    g.addColorStop(0.55, `rgba(${pal.caustic}, ${(alpha * 0.36).toFixed(3)})`);
    g.addColorStop(1, `rgba(${pal.caustic}, 0)`);
    bgCtx.fillStyle = g;
    bgCtx.beginPath();
    bgCtx.moveTo(x - c.w * 0.3, -10);
    bgCtx.lineTo(x + c.w * 0.4, -10);
    bgCtx.lineTo(x + c.w * 1.28, vh);
    bgCtx.lineTo(x - c.w * 0.25, vh);
    bgCtx.closePath();
    bgCtx.fill();
  });

  // 4. Distant silhouetted fish schools drifting through the canyon
  s.schools.forEach((sc) => {
    sc.x += sc.dir * sc.speed * dt;
    if (sc.dir > 0 && sc.x > vw + 120) sc.x = -120;
    if (sc.dir < 0 && sc.x < -120) sc.x = vw + 120;
    const sy = sc.y + Math.sin(elapsed * 0.45 + sc.phase) * 18;
    sc.fish.forEach((f) => {
      const fx = sc.x + f.ox + Math.sin(elapsed * 1.4 + f.phase) * 5;
      const fy = sy + f.oy + Math.cos(elapsed * 1.8 + f.phase) * 3;
      const tailWag = Math.sin(elapsed * 8.5 + f.phase) * f.size * 0.26;
      bgCtx.save();
      bgCtx.translate(fx, fy);
      bgCtx.scale(sc.dir, 1);
      bgCtx.beginPath();
      bgCtx.moveTo(f.size, 0);
      bgCtx.quadraticCurveTo(0, -f.size * 0.44, -f.size * 0.9, 0);
      bgCtx.lineTo(-f.size * 1.45, -f.size * 0.38 + tailWag);
      bgCtx.lineTo(-f.size * 1.25, tailWag * 0.3);
      bgCtx.lineTo(-f.size * 1.45, f.size * 0.38 + tailWag);
      bgCtx.lineTo(-f.size * 0.9, 0);
      bgCtx.quadraticCurveTo(0, f.size * 0.44, f.size, 0);
      bgCtx.closePath();
      bgCtx.fillStyle = pal.fish;
      bgCtx.fill();
      bgCtx.restore();
    });
  });

  // 5. Giant swaying Pacific kelp stalks with rippling blades & air bladders framing side wings
  s.kelp.forEach((k) => {
    const targetPush =
      pointer.inside && pointer.y > vh - k.h - 60 && Math.abs(pointer.x - k.x) < 130
        ? Math.sign(k.x - pointer.x || 1) * (1 - Math.abs(pointer.x - k.x) / 130) * 62
        : 0;
    k.swayOffset += (targetPush - k.swayOffset) * Math.min(1, dt * 3.8);
    const pts = [];
    for (let i = 0; i <= k.segs; i += 1) {
      const t = i / k.segs;
      const sway = Math.sin(elapsed * 1.05 + k.phase - t * 2.4) * (24 * t) + k.swayOffset * t * t;
      pts.push({ x: k.x + sway, y: vh + 10 - t * k.h });
    }
    drawSmoothCurve(bgCtx, pts);
    bgCtx.strokeStyle = pal.kelpStem;
    bgCtx.lineWidth = 2.6;
    bgCtx.lineCap = "round";
    bgCtx.stroke();

    k.blades.forEach((bl, bi) => {
      const p = pts[bi + 1];
      if (!p) return;
      const swayAng = Math.sin(elapsed * 1.6 + k.phase + bi * 0.6) * 0.24;
      // Tiny gas bladder bulb anchoring blade
      bgCtx.beginPath();
      bgCtx.arc(p.x + bl.side * 2.5, p.y, 2.2, 0, Math.PI * 2);
      bgCtx.fillStyle = pal.kelpStem;
      bgCtx.fill();

      bgCtx.save();
      bgCtx.translate(p.x + bl.side * 3.5, p.y);
      bgCtx.rotate(bl.side * (1.1 + swayAng));
      bgCtx.beginPath();
      bgCtx.moveTo(0, 0);
      bgCtx.bezierCurveTo(bl.wid, -bl.len * 0.28, bl.wid * 0.72, -bl.len * 0.74, 0, -bl.len);
      bgCtx.bezierCurveTo(-bl.wid * 0.72, -bl.len * 0.74, -bl.wid, -bl.len * 0.28, 0, 0);
      bgCtx.closePath();
      bgCtx.fillStyle = pal.kelpBlade;
      bgCtx.fill();
      bgCtx.strokeStyle = pal.kelpEdge;
      bgCtx.lineWidth = 0.7;
      bgCtx.stroke();
      bgCtx.restore();
    });
  });

  // 6. Pre-baked volcanic reef canyon boulders, branching sea fans & tube sponges
  bgCtx.drawImage(
    s.wingLayer.canvas,
    -s.wingLayer.pad + pointer.nx * -3.5,
    0,
    vw + s.wingLayer.pad * 2,
    vh
  );

  // 7. Marine snow lazily drifting downward through shafts
  bgCtx.fillStyle = pal.snow;
  s.snow.forEach((sn) => {
    sn.y += sn.vy * dt;
    sn.x += Math.sin(elapsed * 0.55 + sn.phase) * 7 * dt;
    if (sn.y > vh + 6) {
      sn.y = -6;
      sn.x = rand(0, vw);
    }
    bgCtx.beginPath();
    bgCtx.arc(sn.x, sn.y, sn.r, 0, Math.PI * 2);
    bgCtx.fill();
  });

  // 8. Translucent pearlescent jellyfish with lacy oral arms + trailing tentacles
  s.jellies.forEach((j) => {
    const pulse = Math.sin(elapsed * 2.0 + j.phase);
    const thrust = Math.max(0, pulse) * 15;
    if (pointer.inside) {
      const dx = j.x - pointer.x;
      const dy = j.y - pointer.y;
      const dist = Math.hypot(dx, dy);
      if (dist < 145 && dist > 0.1) {
        const push = (1 - dist / 145) * 240 * dt;
        j.vx += (dx / dist) * push;
        j.vy += (dy / dist) * push;
      }
    }
    j.vy += (-thrust - 5) * dt * 0.44;
    j.vx += Math.sin(elapsed * 0.55 + j.phase) * 8 * dt;
    j.vx *= 0.97;
    j.vy = clamp(j.vy * 0.98, -72, 42);
    j.x += j.vx * dt;
    j.y += j.vy * dt;
    if (j.y < -j.r * 3.2) {
      j.y = vh + j.r * 2.2;
      j.x = rand(vw * 0.06, vw * 0.94);
    }
    if (j.x < -j.r * 2) j.x = vw + j.r * 2;
    if (j.x > vw + j.r * 2) j.x = -j.r * 2;

    const stretchX = 1 - pulse * 0.1;
    const stretchY = 1 + pulse * 0.12;
    bgCtx.save();
    bgCtx.translate(j.x, j.y);
    bgCtx.rotate(clamp(j.vx * 0.008, -0.32, 0.32));

    // Delicate trailing tentacles
    for (let t = 0; t < j.tentacles; t += 1) {
      const tx = (t / (j.tentacles - 1) - 0.5) * j.r * 1.28;
      const tLen = j.r * (2.0 + Math.sin(t * 2.1 + j.phase) * 0.12) + (t % 2) * j.r * 0.6;
      bgCtx.beginPath();
      bgCtx.moveTo(tx, j.r * 0.14);
      const w1 = Math.sin(elapsed * 2.6 + j.phase + t) * 10;
      const w2 = Math.sin(elapsed * 2.6 + j.phase + t + 1.5) * 14;
      bgCtx.bezierCurveTo(tx + w1, tLen * 0.35, tx - w2, tLen * 0.68, tx + w1 * 0.55, tLen);
      bgCtx.strokeStyle = isLight ? `hsla(${j.hue}, 44%, 38%, 0.24)` : `hsla(${j.hue}, 48%, 74%, 0.28)`;
      bgCtx.lineWidth = t % 2 === 0 ? 1.3 : 0.8;
      bgCtx.stroke();
    }

    // Translucent bell dome + subtle inner organ ring
    bgCtx.scale(stretchX, stretchY);
    const bellGrad = bgCtx.createRadialGradient(0, -j.r * 0.28, j.r * 0.08, 0, 0, j.r);
    if (isLight) {
      bellGrad.addColorStop(0, "rgba(250,253,254,0.68)");
      bellGrad.addColorStop(0.58, `hsla(${j.hue}, 42%, 58%, 0.26)`);
      bellGrad.addColorStop(1, `hsla(${j.hue}, 44%, 40%, 0.1)`);
    } else {
      bellGrad.addColorStop(0, `hsla(${j.hue}, 44%, 90%, 0.54)`);
      bellGrad.addColorStop(0.58, `hsla(${j.hue}, 48%, 62%, 0.22)`);
      bellGrad.addColorStop(1, `hsla(${j.hue + 14}, 42%, 50%, 0.06)`);
    }
    bgCtx.beginPath();
    bgCtx.arc(0, 0, j.r, Math.PI, 0, false);
    bgCtx.bezierCurveTo(j.r, j.r * 0.38, -j.r, j.r * 0.38, -j.r, 0);
    bgCtx.closePath();
    bgCtx.fillStyle = bellGrad;
    bgCtx.fill();
    bgCtx.strokeStyle = isLight ? `hsla(${j.hue}, 44%, 36%, 0.28)` : `hsla(${j.hue}, 48%, 82%, 0.38)`;
    bgCtx.lineWidth = 1.05;
    bgCtx.stroke();

    // Subtle clover inner dome highlight
    bgCtx.beginPath();
    bgCtx.ellipse(0, -j.r * 0.28, j.r * 0.4, j.r * 0.18, 0, 0, Math.PI * 2);
    bgCtx.strokeStyle = isLight ? "rgba(255,255,255,0.5)" : `hsla(${j.hue}, 54%, 88%, 0.32)`;
    bgCtx.lineWidth = 1.1;
    bgCtx.stroke();
    bgCtx.restore();
  });

  // 9. Rising micro-bubbles (reef vents + ambient)
  s.bubbles.forEach((b) => {
    b.y -= b.vy * dt;
    b.x += Math.sin(elapsed * 1.45 + b.phase) * 11 * dt;
    if (b.y < -12) {
      b.y = b.ventX != null ? vh - rand(10, 48) : vh + 12;
      b.x = b.ventX != null ? b.ventX + rand(-12, 12) : rand(0, vw);
    }
    bgCtx.beginPath();
    bgCtx.arc(b.x, b.y, b.r, 0, Math.PI * 2);
    bgCtx.strokeStyle = pal.bubbleStroke;
    bgCtx.lineWidth = 0.95;
    bgCtx.stroke();
    bgCtx.beginPath();
    bgCtx.arc(b.x - b.r * 0.3, b.y - b.r * 0.3, Math.max(0.6, b.r * 0.26), 0, Math.PI * 2);
    bgCtx.fillStyle = "rgba(255,255,255,0.62)";
    bgCtx.fill();
  });

  // 10. Bioluminescent plankton trail sparked by cursor movement
  const maxPlankton = vw < 640 ? 48 : 95;
  if (pointer.inside && Math.hypot(pointer.vx, pointer.vy) > 45 && s.plankton.length < maxPlankton) {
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
    g.addColorStop(0, `rgba(${pal.plankton}, ${(p.life * 0.68).toFixed(3)})`);
    g.addColorStop(1, `rgba(${pal.plankton}, 0)`);
    bgCtx.fillStyle = g;
    bgCtx.beginPath();
    bgCtx.arc(p.x, p.y, p.r * 3.6, 0, Math.PI * 2);
    bgCtx.fill();
  }

  // 11. Click sonar ripple rings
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
    bgCtx.strokeStyle = `rgba(${pal.ripple}, ${(rp.life * 0.36).toFixed(3)})`;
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
  if (worldState.meteors.length >= 10) worldState.meteors.shift();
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

/* ==================== EMBER (REALISTIC TWILIGHT HEARTH & BASALT CAMPFIRE) ==================== */
function getEmberPalette(isLight) {
  if (isLight) {
    return {
      horizonGlow: "rgba(232, 162, 102, 0.34)",
      farRidge: "rgba(148, 96, 64, 0.24)",
      midRidge: "rgba(116, 68, 42, 0.34)",
      pine: "rgba(74, 44, 28, 0.32)",
      rockDark: "#5e3d2b",
      rockMid: "#7d543c",
      rockLit: "#b5764a",
      rockRim: "rgba(242, 174, 108, 0.56)",
      logDark: "#382115",
      logMid: "#573623",
      logLit: "#9e5528",
      crack: "rgba(232, 128, 44, 0.62)",
      smoke: "rgba(170, 134, 110, 0.08)",
      hearthA: "216, 114, 46",
      hearthB: "226, 166, 108",
      ash: "rgba(120, 88, 68, 0.42)",
      hot: "236, 168, 72",
      mid: "216, 112, 42",
      cool: "158, 52, 24",
    };
  }
  return {
    horizonGlow: "rgba(146, 56, 22, 0.26)",
    farRidge: "rgba(24, 13, 10, 0.72)",
    midRidge: "rgba(18, 10, 7, 0.86)",
    pine: "rgba(16, 9, 7, 0.9)",
    rockDark: "#0b0705",
    rockMid: "#1d130f",
    rockLit: "#4d2716",
    rockRim: "rgba(232, 128, 52, 0.54)",
    logDark: "#0a0604",
    logMid: "#21140e",
    logLit: "#6e3216",
    crack: "rgba(244, 126, 38, 0.76)",
    smoke: "rgba(56, 38, 30, 0.17)",
    hearthA: "224, 98, 32",
    hearthB: "154, 48, 18",
    ash: "rgba(196, 168, 148, 0.34)",
    hot: "252, 220, 156",
    mid: "228, 124, 46",
    cool: "168, 52, 24",
  };
}

function drawFeatheryPine(ctx, x, baseY, h, w, color) {
  ctx.save();
  ctx.translate(x, baseY);
  // Slender tapered trunk
  ctx.beginPath();
  ctx.moveTo(-w * 0.06, 8);
  ctx.lineTo(0, -h);
  ctx.lineTo(w * 0.06, 8);
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.fill();

  // Layered asymmetric conifer boughs (not flat triangles!)
  const tiers = Math.max(6, Math.floor(h / 18));
  for (let i = 0; i < tiers; i += 1) {
    const t = i / tiers;
    const ty = -h * (0.14 + t * 0.84);
    const span = w * (0.58 - t * 0.44) * rand(0.84, 1.14);
    const droop = rand(6, 16) * (1 - t * 0.5);
    for (const side of [-1, 1]) {
      ctx.beginPath();
      ctx.moveTo(0, ty - 6);
      ctx.quadraticCurveTo(side * span * 0.55, ty + droop * 0.25, side * span, ty + droop);
      ctx.quadraticCurveTo(side * span * 0.45, ty + droop * 0.9, 0, ty + 6);
      ctx.closePath();
      ctx.fill();
    }
  }
  ctx.restore();
}

function drawBasaltBoulder(ctx, x0, y0, width, height, side, pal) {
  // Angular volcanic basalt hearthstone with glowing orange firelight rim on center-facing edge!
  const dir = side < 0 ? 1 : -1;
  ctx.beginPath();
  ctx.moveTo(x0, y0 + 20);
  ctx.lineTo(x0, y0 - height);
  ctx.lineTo(x0 + dir * width * 0.34, y0 - height * 0.94);
  ctx.lineTo(x0 + dir * width * 0.58, y0 - height * 0.68);
  ctx.lineTo(x0 + dir * width * 0.82, y0 - height * 0.48);
  ctx.lineTo(x0 + dir * width * 0.96, y0 - height * 0.16);
  ctx.lineTo(x0 + dir * width, y0 + 20);
  ctx.closePath();

  const grad = ctx.createLinearGradient(x0, y0 - height * 0.4, x0 + dir * width, y0);
  grad.addColorStop(0, pal.rockDark);
  grad.addColorStop(0.68, pal.rockMid);
  grad.addColorStop(1, pal.rockLit);
  ctx.fillStyle = grad;
  ctx.fill();

  // Warm rim highlight bouncing off the inner rock face from the hearth center
  ctx.beginPath();
  ctx.moveTo(x0 + dir * width * 0.34, y0 - height * 0.94);
  ctx.lineTo(x0 + dir * width * 0.58, y0 - height * 0.68);
  ctx.lineTo(x0 + dir * width * 0.82, y0 - height * 0.48);
  ctx.lineTo(x0 + dir * width * 0.96, y0 - height * 0.16);
  ctx.strokeStyle = pal.rockRim;
  ctx.lineWidth = 2.0;
  ctx.stroke();

  // Subtle fractured stone facets inside boulder
  ctx.save();
  ctx.clip();
  for (let i = 0; i < 4; i += 1) {
    const sy = y0 - height * rand(0.18, 0.78);
    ctx.beginPath();
    ctx.moveTo(x0 + dir * width * rand(0.05, 0.25), sy);
    ctx.lineTo(x0 + dir * width * rand(0.45, 0.72), sy + rand(-18, 18));
    ctx.lineTo(x0 + dir * width * rand(0.8, 0.98), sy + rand(-6, 26));
    ctx.strokeStyle = i === 0 ? pal.rockRim : pal.rockDark;
    ctx.globalAlpha = i === 0 ? 0.26 : 0.42;
    ctx.lineWidth = 1.5;
    ctx.stroke();
  }
  ctx.restore();
}

function drawCharredLog(ctx, x1, y1, x2, y2, thickness, pal) {
  const ang = Math.atan2(y2 - y1, x2 - x1);
  const len = Math.hypot(x2 - x1, y2 - y1);
  ctx.save();
  ctx.translate(x1, y1);
  ctx.rotate(ang);

  const grad = ctx.createLinearGradient(0, -thickness * 0.5, 0, thickness * 0.5);
  grad.addColorStop(0, pal.logLit);
  grad.addColorStop(0.28, pal.logMid);
  grad.addColorStop(1, pal.logDark);
  ctx.beginPath();
  ctx.roundRect(0, -thickness * 0.5, len, thickness, thickness * 0.36);
  ctx.fillStyle = grad;
  ctx.fill();

  // Cracked alligator-charcoal bark fissures glowing softly along the lit top edge
  for (let cx = 14; cx < len - 14; cx += rand(16, 28)) {
    ctx.beginPath();
    ctx.moveTo(cx, -thickness * 0.42);
    ctx.lineTo(cx + rand(-4, 5), -thickness * 0.05);
    ctx.lineTo(cx + rand(-3, 6), thickness * 0.28);
    ctx.strokeStyle = Math.random() < 0.52 ? pal.crack : pal.logDark;
    ctx.lineWidth = Math.random() < 0.52 ? 1.4 : 1.8;
    ctx.stroke();
  }
  ctx.restore();
}

function buildEmberDistantCanvas(pal, w, h) {
  const pad = 40;
  const cw = Math.max(1, Math.round((w + pad * 2) * dpr));
  const ch = Math.max(1, Math.round(h * dpr));
  const off = document.createElement("canvas");
  off.width = cw;
  off.height = ch;
  const c = off.getContext("2d");
  c.setTransform(dpr, 0, 0, dpr, 0, 0);
  const totalW = w + pad * 2;

  // Warm glowing twilight horizon haze radiating behind mountain silhouettes
  const hGlow = c.createRadialGradient(totalW * 0.5, h * 0.94, 40, totalW * 0.5, h * 0.85, Math.max(totalW * 0.56, h * 0.65));
  hGlow.addColorStop(0, pal.horizonGlow);
  hGlow.addColorStop(1, "rgba(0,0,0,0)");
  c.fillStyle = hGlow;
  c.fillRect(0, 0, totalW, h);

  // Far twilight ridge silhouette
  c.beginPath();
  c.moveTo(0, h + 10);
  c.lineTo(0, h * 0.68);
  for (let x = 0; x <= totalW + 80; x += 80) {
    const f = x / totalW;
    const dip = Math.sin(f * Math.PI) * h * 0.14;
    c.lineTo(x, h * 0.64 + dip + Math.sin(f * 15) * 20);
  }
  c.lineTo(totalW, h + 10);
  c.closePath();
  c.fillStyle = pal.farRidge;
  c.fill();

  // Mid-ground mountain shoulder silhouette
  c.beginPath();
  c.moveTo(0, h + 10);
  c.lineTo(0, h * 0.72);
  for (let x = 0; x <= totalW + 60; x += 64) {
    const f = x / totalW;
    const dip = Math.sin(f * Math.PI) * h * 0.18;
    c.lineTo(x, h * 0.7 + dip + Math.cos(f * 21 + 1.1) * 14);
  }
  c.lineTo(totalW, h + 10);
  c.closePath();
  c.fillStyle = pal.midRidge;
  c.fill();

  // Distant feathery conifer/pine silhouettes framing left & right horizons
  const isNarrow = w < 640;
  const pineFracs = isNarrow ? [0.05, 0.14, 0.86, 0.95] : [0.03, 0.085, 0.14, 0.21, 0.79, 0.86, 0.915, 0.97];
  pineFracs.forEach((pf) => {
    const px = totalW * pf + rand(-14, 14);
    const ph = isNarrow ? rand(95, 165) : rand(140, Math.min(310, h * 0.36));
    drawFeatheryPine(c, px, h * 0.92, ph, ph * rand(0.32, 0.42), pal.pine);
  });

  return { canvas: off, pad };
}

function buildEmberWingCanvas(pal, w, h) {
  const pad = 24;
  const cw = Math.max(1, Math.round((w + pad * 2) * dpr));
  const ch = Math.max(1, Math.round(h * dpr));
  const off = document.createElement("canvas");
  off.width = cw;
  off.height = ch;
  const c = off.getContext("2d");
  c.setTransform(dpr, 0, 0, dpr, 0, 0);
  c.translate(pad, 0);

  const isNarrow = w < 640;
  const isWide = w >= 1060;
  const wingW = isWide ? clamp((w - 960) * 0.5 + 85, 180, 420) : isNarrow ? 76 : 165;

  for (const side of [-1, 1]) {
    const isLeft = side < 0;
    const x0 = isLeft ? -16 : w + 16;
    const dir = isLeft ? 1 : -1;

    // Back taller basalt hearth rock wall
    drawBasaltBoulder(c, x0, h, wingW * 0.8, isNarrow ? h * 0.24 : h * rand(0.34, 0.44), side, pal);

    // Subtle twisted dry pine branch silhouetted in upper corner wing (behind header!)
    const bPts = [
      { x: x0, y: rand(56, 98) },
      { x: x0 + dir * wingW * 0.42, y: rand(42, 74) },
      { x: x0 + dir * wingW * 0.88, y: rand(12, 42) },
    ];
    c.beginPath();
    c.moveTo(bPts[0].x, bPts[0].y);
    c.quadraticCurveTo(bPts[1].x, bPts[1].y, bPts[2].x, bPts[2].y);
    c.strokeStyle = pal.rockDark;
    c.lineWidth = isNarrow ? 4 : 7;
    c.lineCap = "round";
    c.stroke();

    // Foreground angular hearthstone boulder gripping bottom corner
    drawBasaltBoulder(c, x0, h + 10, wingW * 1.02, isNarrow ? h * 0.14 : h * rand(0.19, 0.25), side, pal);

    // Charred cracked driftwood logs stacked at base of hearth corners
    const logLen = isNarrow ? 84 : clamp(wingW * 0.88, 120, 220);
    drawCharredLog(
      c,
      x0 - dir * 8,
      h - (isNarrow ? 18 : 28),
      x0 + dir * logLen,
      h - (isNarrow ? 34 : 58),
      isNarrow ? 18 : 28,
      pal
    );
    drawCharredLog(
      c,
      x0 + dir * 10,
      h + 2,
      x0 + dir * (logLen * 0.78),
      h - (isNarrow ? 14 : 24),
      isNarrow ? 16 : 24,
      pal
    );
  }

  return { canvas: off, pad };
}

function makeEmberSpark(x, y, burst = false) {
  return {
    x: x ?? rand(0, vw),
    y: y ?? vh + rand(4, 24),
    vx: burst ? rand(-160, 160) : rand(-18, 18),
    vy: burst ? rand(-290, -110) : rand(-108, -42),
    r: burst ? rand(1.4, 3.0) : rand(1.1, 3.0),
    life: 1,
    decay: burst ? rand(0.55, 1.0) : rand(0.14, 0.34),
    phase: rand(0, Math.PI * 2),
  };
}

function initEmber() {
  const isLight = activeMode === "light";
  const pal = getEmberPalette(isLight);
  const distantLayer = buildEmberDistantCanvas(pal, vw, vh);
  const wingLayer = buildEmberWingCanvas(pal, vw, vh);
  const isNarrow = vw < 640;
  const isWide = vw >= 1060;
  const wingW = isWide ? clamp((vw - 960) * 0.5 + 85, 180, 420) : isNarrow ? 76 : 165;

  const count = isNarrow ? 46 : 84;
  const sparks = Array.from({ length: count }, () => {
    const sp = makeEmberSpark();
    sp.y = rand(0, vh);
    sp.life = rand(0.2, 1);
    return sp;
  });

  // Glowing breathing coals nestled along both bottom logs & floor
  const coals = [];
  for (let i = 0; i < (isNarrow ? 10 : 20); i += 1) {
    const isLeft = i % 2 === 0;
    const x = isLeft ? rand(8, wingW * 0.96) : vw - rand(8, wingW * 0.96);
    coals.push({
      x,
      y: vh - rand(6, isNarrow ? 46 : 74),
      r: rand(2.2, 5.2),
      phase: rand(0, Math.PI * 2),
      speed: rand(1.6, 3.8),
    });
  }

  // Drifting warm charcoal ash flakes
  const ashes = Array.from({ length: isNarrow ? 14 : 26 }, () => ({
    x: rand(0, vw),
    y: rand(0, vh),
    vy: rand(-28, -10),
    w: rand(2.2, 4.8),
    h: rand(1.0, 2.2),
    phase: rand(0, Math.PI * 2),
    spin: rand(0, Math.PI * 2),
  }));

  // Soft curling smoke plumes rising up both side wings
  const wisps = Array.from({ length: 8 }, (_, i) => ({
    x: vw * (i % 2 === 0 ? rand(0.03, 0.24) : rand(0.76, 0.97)),
    y: rand(vh * 0.22, vh),
    r: rand(95, 195),
    vy: rand(14, 28),
    phase: rand(0, Math.PI * 2),
  }));

  return { mode: activeMode, distantLayer, wingLayer, sparks, coals, ashes, wisps };
}

function drawEmber(dt) {
  const isLight = activeMode === "light";
  const pal = getEmberPalette(isLight);
  const s = worldState;
  if (s.mode !== activeMode) {
    s.mode = activeMode;
    s.distantLayer = buildEmberDistantCanvas(pal, vw, vh);
    s.wingLayer = buildEmberWingCanvas(pal, vw, vh);
  }
  bgCtx.clearRect(0, 0, vw, vh);

  // 1. Pre-baked twilight ridges, pine horizon & warm glow (parallax)
  bgCtx.drawImage(
    s.distantLayer.canvas,
    -s.distantLayer.pad + pointer.nx * -8,
    0,
    vw + s.distantLayer.pad * 2,
    vh
  );

  // 2. Soft flickering radiant hearth glow along bottom edge
  const flicker = 0.84 + 0.16 * Math.sin(elapsed * 4.3) * Math.sin(elapsed * 1.9 + 1.1);
  const hg = bgCtx.createLinearGradient(0, vh, 0, vh * 0.36);
  hg.addColorStop(0, `rgba(${pal.hearthA}, ${((isLight ? 0.18 : 0.26) * flicker).toFixed(3)})`);
  hg.addColorStop(0.42, `rgba(${pal.hearthB}, ${((isLight ? 0.08 : 0.12) * flicker).toFixed(3)})`);
  hg.addColorStop(1, `rgba(${pal.hearthB}, 0)`);
  bgCtx.fillStyle = hg;
  bgCtx.fillRect(0, vh * 0.36, vw, vh * 0.64);

  // 3. Soft curling smoke plumes rising up both side wings
  s.wisps.forEach((w) => {
    w.y -= w.vy * dt;
    w.x += Math.sin(elapsed * 0.42 + w.phase) * 14 * dt;
    if (w.y < -w.r) {
      w.y = vh + w.r * 0.7;
      w.x = vw * (Math.random() < 0.5 ? rand(0.02, 0.26) : rand(0.74, 0.98));
    }
    const wg = bgCtx.createRadialGradient(w.x, w.y, 10, w.x, w.y, w.r);
    wg.addColorStop(0, pal.smoke);
    wg.addColorStop(1, "rgba(0,0,0,0)");
    bgCtx.fillStyle = wg;
    bgCtx.beginPath();
    bgCtx.arc(w.x, w.y, w.r, 0, Math.PI * 2);
    bgCtx.fill();
  });

  // 4. Pre-baked basalt hearthstone boulders & charred cracked logs framing BOTH wings
  bgCtx.drawImage(
    s.wingLayer.canvas,
    -s.wingLayer.pad + pointer.nx * -3.5,
    0,
    vw + s.wingLayer.pad * 2,
    vh
  );

  // 5. Breathing glowing coals tucked into both corner logs
  s.coals.forEach((co) => {
    const breath = 0.38 + 0.62 * Math.pow(0.5 + 0.5 * Math.sin(elapsed * co.speed + co.phase), 1.6);
    const cg = bgCtx.createRadialGradient(co.x, co.y, 0.5, co.x, co.y, co.r * 3.8);
    cg.addColorStop(0, `rgba(${pal.hot}, ${(breath * 0.85).toFixed(3)})`);
    cg.addColorStop(0.45, `rgba(${pal.mid}, ${(breath * 0.45).toFixed(3)})`);
    cg.addColorStop(1, `rgba(${pal.cool}, 0)`);
    bgCtx.fillStyle = cg;
    bgCtx.beginPath();
    bgCtx.arc(co.x, co.y, co.r * 3.8, 0, Math.PI * 2);
    bgCtx.fill();
  });

  // 6. Floating tiny tumbling charcoal ash flakes
  bgCtx.fillStyle = pal.ash;
  s.ashes.forEach((a) => {
    a.y += a.vy * dt;
    a.x += Math.sin(elapsed * 0.9 + a.phase) * 18 * dt;
    if (a.y < -12) {
      a.y = vh + 12;
      a.x = rand(0, vw);
    }
    bgCtx.save();
    bgCtx.translate(a.x, a.y);
    bgCtx.rotate(a.spin + elapsed * 0.7);
    bgCtx.beginPath();
    bgCtx.ellipse(0, 0, a.w, a.h, 0, 0, Math.PI * 2);
    bgCtx.fill();
    bgCtx.restore();
  });

  // 7. Fan extra sparks gently when sweeping the cursor briskly
  const maxEmberSparks = vw < 640 ? 80 : 140;
  if (pointer.inside && Math.hypot(pointer.vx, pointer.vy) > 85 && s.sparks.length < maxEmberSparks) {
    s.sparks.push(makeEmberSpark(pointer.x + rand(-14, 14), pointer.y + rand(-10, 10), true));
  }

  // 8. Rising velocity-streaked glowing ember sparks cooling from pale gold -> amber -> dying crimson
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
    sp.vx *= Math.pow(0.985, dt * 60);
    sp.life -= sp.decay * dt;
    if (sp.life <= 0 || sp.y < -20) {
      if (s.sparks.length <= (vw < 640 ? 48 : 86)) {
        s.sparks[i] = makeEmberSpark();
      } else {
        s.sparks.splice(i, 1);
      }
      continue;
    }
    const heat = sp.life;
    const color = heat > 0.72 ? pal.hot : heat > 0.4 ? pal.mid : pal.cool;

    // Subtle motion-streak tail behind briskly moving embers
    const tailX = sp.x - sp.vx * 0.045;
    const tailY = sp.y - sp.vy * 0.045;
    if (Math.hypot(tailX - sp.x, tailY - sp.y) > 2.2) {
      bgCtx.beginPath();
      bgCtx.moveTo(sp.x, sp.y);
      bgCtx.lineTo(tailX, tailY);
      bgCtx.strokeStyle = `rgba(${color}, ${(heat * 0.48).toFixed(3)})`;
      bgCtx.lineWidth = Math.max(0.8, sp.r * 0.65);
      bgCtx.lineCap = "round";
      bgCtx.stroke();
    }

    const g = bgCtx.createRadialGradient(sp.x, sp.y, 0.2, sp.x, sp.y, sp.r * 3.5);
    g.addColorStop(0, `rgba(${color}, ${(heat * 0.9).toFixed(3)})`);
    g.addColorStop(0.36, `rgba(${color}, ${(heat * 0.38).toFixed(3)})`);
    g.addColorStop(1, `rgba(${color}, 0)`);
    bgCtx.fillStyle = g;
    bgCtx.beginPath();
    bgCtx.arc(sp.x, sp.y, sp.r * 3.5, 0, Math.PI * 2);
    bgCtx.fill();
  }
}

/* ==================== GOLD (LIQUID 24K BRUSHED BULLION) ==================== */
function getGoldPalette(isLight) {
  if (isLight) {
    return {
      stops: [
        [0, "#f2c33a"],
        [0.24, "#ffe684"],
        [0.48, "#cc8e0c"],
        [0.72, "#ffea96"],
        [1, "#e2a920"],
      ],
      grainHi: "rgba(255, 252, 214, 0.18)",
      grainLo: "rgba(136, 86, 4, 0.09)",
      wingPlate: "rgba(182, 122, 6, 0.14)",
      wingEdge: "rgba(255, 250, 206, 0.62)",
      wingShade: "rgba(142, 90, 4, 0.22)",
      band: "255, 252, 224",
      bandAlpha: 0.42,
      spot: "255, 252, 216",
      spotAlpha: 0.36,
      flakeLit: "#fff4b0",
      flakeMid: "#e3a616",
      flakeDark: "#9c6804",
      glint: "255, 253, 226",
    };
  }
  return {
    stops: [
      [0, "#3b2a06"],
      [0.22, "#63460b"],
      [0.48, "#291d04"],
      [0.74, "#573d09"],
      [1, "#241803"],
    ],
    grainHi: "rgba(255, 228, 126, 0.055)",
    grainLo: "rgba(0, 0, 0, 0.14)",
    wingPlate: "rgba(242, 188, 42, 0.08)",
    wingEdge: "rgba(255, 228, 120, 0.32)",
    wingShade: "rgba(12, 8, 0, 0.42)",
    band: "255, 228, 122",
    bandAlpha: 0.2,
    spot: "255, 232, 138",
    spotAlpha: 0.24,
    flakeLit: "#fff3b8",
    flakeMid: "#f0b41c",
    flakeDark: "#9e6b06",
    glint: "255, 246, 188",
  };
}

function buildGoldGrainCanvas(pal) {
  const off = document.createElement("canvas");
  off.width = 256;
  off.height = 256;
  const c = off.getContext("2d");

  // Diagonal 24K smooth mirror-gold bullion gradient base (scaled cleanly on draw)
  const base = c.createLinearGradient(0, 0, 256, 256);
  pal.stops.forEach(([pos, col]) => base.addColorStop(pos, col));
  c.fillStyle = base;
  c.fillRect(0, 0, 256, 256);

  return off;
}

function makeGoldSpark(x, y, burst = false) {
  return {
    x: x ?? rand(0, vw),
    y: y ?? rand(0, vh),
    vx: burst ? rand(-120, 120) : rand(-14, 14),
    vy: burst ? rand(-150, 40) : rand(-12, 12),
    r: burst ? rand(3.5, 7.5) : rand(2.5, 6.5),
    life: 1,
    decay: burst ? rand(0.75, 1.3) : rand(0.32, 0.72),
    phase: rand(0, Math.PI * 2),
  };
}

function initGold() {
  const pal = getGoldPalette(activeMode === "light");
  const baseLayer = buildGoldGrainCanvas(pal);
  const isNarrow = vw < 640;

  const flakes = Array.from({ length: isNarrow ? 26 : 48 }, () => ({
    x: rand(0, vw),
    y: rand(0, vh),
    vy: rand(12, 28),
    vx: rand(-8, 12),
    size: rand(2.2, 5.4),
    phase: rand(0, Math.PI * 2),
    spinSpeed: rand(1.8, 3.8),
  }));

  const glints = Array.from({ length: isNarrow ? 12 : 24 }, () => ({
    x: rand(vw * 0.03, vw * 0.97),
    y: rand(vh * 0.04, vh * 0.96),
    r: rand(3.5, 8.5),
    phase: rand(0, Math.PI * 2),
    speed: rand(1.2, 2.8),
  }));

  return { mode: activeMode, baseLayer, flakes, glints, sparks: [] };
}

function drawFourPointStar(ctx, x, y, r, color) {
  ctx.beginPath();
  ctx.moveTo(x, y - r);
  ctx.quadraticCurveTo(x + r * 0.14, y - r * 0.14, x + r, y);
  ctx.quadraticCurveTo(x + r * 0.14, y + r * 0.14, x, y + r);
  ctx.quadraticCurveTo(x - r * 0.14, y + r * 0.14, x - r, y);
  ctx.quadraticCurveTo(x - r * 0.14, y - r * 0.14, x, y - r);
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.fill();
}

function drawGold(dt) {
  const isLight = activeMode === "light";
  const pal = getGoldPalette(isLight);
  const s = worldState;
  if (s.mode !== activeMode) {
    s.mode = activeMode;
    if (s.baseLayer) s.baseLayer.width = s.baseLayer.height = 0;
    s.baseLayer = buildGoldGrainCanvas(pal);
  }

  bgCtx.clearRect(0, 0, vw, vh);
  bgCtx.drawImage(s.baseLayer, 0, 0, vw, vh);

  // 1. Broad slow-sweeping mirror-gold specular reflection bands (react subtly to cursor tilt!)
  for (let b = 0; b < 2; b += 1) {
    const cycle = ((elapsed * (b === 0 ? 0.075 : 0.045) + b * 0.48 + pointer.nx * 0.08) % 1.6) - 0.3;
    const cx = vw * cycle;
    const bw = clamp(vw * (b === 0 ? 0.24 : 0.16), 160, 420);
    bgCtx.save();
    bgCtx.translate(cx, vh * 0.5);
    bgCtx.rotate(0.42);
    const rg = bgCtx.createLinearGradient(-bw, 0, bw, 0);
    rg.addColorStop(0, `rgba(${pal.band}, 0)`);
    rg.addColorStop(0.45, `rgba(${pal.band}, ${(pal.bandAlpha * (b === 0 ? 1 : 0.65)).toFixed(3)})`);
    rg.addColorStop(0.55, `rgba(${pal.band}, ${(pal.bandAlpha * (b === 0 ? 0.85 : 0.5)).toFixed(3)})`);
    rg.addColorStop(1, `rgba(${pal.band}, 0)`);
    bgCtx.fillStyle = rg;
    bgCtx.fillRect(-bw, -vh * 1.1, bw * 2, vh * 2.2);
    bgCtx.restore();
  }

  // 2. Warm studio spotlight tracking softly with cursor movement (holds last spot on tab leave)
  const sx = pointer.hasMoved ? pointer.x : vw * (0.5 + Math.sin(elapsed * 0.22) * 0.18);
  const sy = pointer.hasMoved ? pointer.y : vh * (0.35 + Math.cos(elapsed * 0.18) * 0.12);
  const sr = Math.max(vw, vh) * 0.42;
  const sg = bgCtx.createRadialGradient(sx, sy, 12, sx, sy, sr);
  sg.addColorStop(0, `rgba(${pal.spot}, ${pal.spotAlpha.toFixed(3)})`);
  sg.addColorStop(0.48, `rgba(${pal.spot}, ${(pal.spotAlpha * 0.28).toFixed(3)})`);
  sg.addColorStop(1, `rgba(${pal.spot}, 0)`);
  bgCtx.fillStyle = sg;
  bgCtx.fillRect(0, 0, vw, vh);

  // 3. Tumbling 24K gold-leaf platelets catching light as they spin
  s.flakes.forEach((f) => {
    f.y += f.vy * dt;
    f.x += (f.vx + Math.sin(elapsed * 0.9 + f.phase) * 10) * dt;
    if (f.y > vh + 14) {
      f.y = -14;
      f.x = rand(0, vw);
    }
    if (f.x < -14) f.x = vw + 14;
    if (f.x > vw + 14) f.x = -14;
    const tilt = Math.cos(elapsed * f.spinSpeed + f.phase);
    const shine = Math.abs(tilt);
    bgCtx.save();
    bgCtx.translate(f.x, f.y);
    bgCtx.rotate(elapsed * 0.7 + f.phase);
    bgCtx.beginPath();
    bgCtx.ellipse(0, 0, f.size, Math.max(0.8, f.size * 0.56 * shine), 0, 0, Math.PI * 2);
    bgCtx.fillStyle = shine > 0.72 ? pal.flakeLit : shine > 0.36 ? pal.flakeMid : pal.flakeDark;
    bgCtx.globalAlpha = isLight ? 0.68 : 0.74;
    bgCtx.fill();
    bgCtx.restore();
  });

  // 4. Crisp 4-point diamond specular glints across the vault
  s.glints.forEach((g) => {
    const p = Math.pow(Math.max(0, Math.sin(elapsed * g.speed + g.phase)), 5.0);
    if (p < 0.04) return;
    const rr = g.r * (0.65 + p * 0.7);
    const halo = bgCtx.createRadialGradient(g.x, g.y, 0.2, g.x, g.y, rr * 2.2);
    halo.addColorStop(0, `rgba(${pal.glint}, ${(p * 0.7).toFixed(3)})`);
    halo.addColorStop(1, `rgba(${pal.glint}, 0)`);
    bgCtx.fillStyle = halo;
    bgCtx.beginPath();
    bgCtx.arc(g.x, g.y, rr * 2.2, 0, Math.PI * 2);
    bgCtx.fill();
    drawFourPointStar(bgCtx, g.x, g.y, rr, `rgba(${pal.glint}, ${(p * 0.95).toFixed(3)})`);
  });

  // 5. Shimmering gold dust woken by brisk cursor sweeps
  const maxGoldSparks = vw < 640 ? 40 : 70;
  if (pointer.inside && Math.hypot(pointer.vx, pointer.vy) > 65 && s.sparks.length < maxGoldSparks) {
    s.sparks.push(makeGoldSpark(pointer.x + rand(-14, 14), pointer.y + rand(-14, 14), false));
  }
  for (let i = s.sparks.length - 1; i >= 0; i -= 1) {
    const sp = s.sparks[i];
    sp.x += sp.vx * dt;
    sp.y += sp.vy * dt;
    const damp = Math.pow(0.95, dt * 60);
    sp.vx *= damp;
    sp.vy *= damp;
    sp.life -= sp.decay * dt;
    if (sp.life <= 0) {
      s.sparks.splice(i, 1);
      continue;
    }
    const sz = sp.r * sp.life;
    drawFourPointStar(bgCtx, sp.x, sp.y, sz, `rgba(${pal.glint}, ${(sp.life * 0.9).toFixed(3)})`);
  }
}

/* ==================== ENGINE LIFECYCLE ==================== */
function buildWorldState(world) {
  if (world === "forest") return initForest();
  if (world === "ocean") return initOcean();
  if (world === "space") return initSpace();
  if (world === "ember") return initEmber();
  if (world === "gold") return initGold();
  return null;
}

function renderFrame(dt) {
  if (!activeWorld || !bgCtx || !worldState) return;
  if (activeWorld === "forest") drawForest(dt);
  else if (activeWorld === "ocean") drawOcean(dt);
  else if (activeWorld === "space") drawSpace(dt);
  else if (activeWorld === "ember") drawEmber(dt);
  else if (activeWorld === "gold") drawGold(dt);
}

function loop(now) {
  if (!activeWorld || document.hidden || prefersReducedMotion()) {
    rafId = 0;
    return;
  }
  const dt = Math.min(0.04, Math.max(0.004, (now - lastTime) / 1000));
  lastTime = now;
  elapsed += dt;
  const pDamp = Math.pow(0.88, dt * 60);
  pointer.vx *= pDamp;
  pointer.vy *= pDamp;
  renderFrame(dt);
  rafId = requestAnimationFrame(loop);
}

function zeroCanvasLayer(layer) {
  if (!layer) return;
  const c = layer.canvas || layer;
  if (c && typeof c.width === "number") {
    c.width = 0;
    c.height = 0;
  }
}

function releaseWorldState(s) {
  if (!s) return;
  zeroCanvasLayer(s.baseLayer);
  zeroCanvasLayer(s.wingLayer);
  zeroCanvasLayer(s.canopyLayer);
  zeroCanvasLayer(s.fgLayer);
}

let worldResizeTimer = 0;
let worldListenersBound = false;
let lastWorldVw = 0;

function handleWorldResize() {
  if (!activeWorld) return;
  const prevW = lastWorldVw || vw;
  resizeCanvases();
  const isCoarse = Boolean(window.matchMedia?.("(pointer: coarse)")?.matches);
  const widthChanged = Math.abs(vw - prevW) > 24;
  lastWorldVw = vw;
  if (!isCoarse || widthChanged || !worldState) {
    clearTimeout(worldResizeTimer);
    worldResizeTimer = setTimeout(() => {
      if (!activeWorld) return;
      releaseWorldState(worldState);
      worldState = buildWorldState(activeWorld);
      if (prefersReducedMotion()) renderFrame(0.016);
    }, 120);
  } else if (prefersReducedMotion()) {
    renderFrame(0.016);
  }
}

function handleWorldVisibilityChange() {
  if (!activeWorld) return;
  if (document.hidden) {
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
  } else if (!prefersReducedMotion() && !rafId) {
    lastTime = performance.now();
    rafId = requestAnimationFrame(loop);
  }
}

function handleReducedMotionChange() {
  if (!activeWorld) return;
  if (prefersReducedMotion()) {
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
    renderFrame(0.016);
  } else if (!document.hidden && !rafId) {
    lastTime = performance.now();
    rafId = requestAnimationFrame(loop);
  }
}

let lastTouchMoveAt = 0;
function updateWorldPointer(x, y) {
  const now = performance.now();
  if (pointer.inside && pointer.lastT) {
    const dt = Math.max(4, now - pointer.lastT) / 1000;
    pointer.vx = clamp((x - pointer.lastX) / dt, -1400, 1400);
    pointer.vy = clamp((y - pointer.lastY) / dt, -1400, 1400);
  }
  pointer.x = x;
  pointer.y = y;
  pointer.lastX = x;
  pointer.lastY = y;
  pointer.lastT = now;
  pointer.inside = true;
  pointer.hasMoved = true;
  pointer.nx = vw > 0 ? (x / vw - 0.5) * 2 : 0;
  pointer.ny = vh > 0 ? (y / vh - 0.5) * 2 : 0;
}

function handleWorldPointerMove(e) {
  if (e.pointerType === "touch" && performance.now() - lastTouchMoveAt < 80) return;
  updateWorldPointer(e.clientX, e.clientY);
}

function handleWorldPointerLeave() {
  pointer.inside = false;
  pointer.vx = 0;
  pointer.vy = 0;
}

function handleWorldTouchStart(e) {
  const t = e.touches?.[0];
  if (!t) return;
  pointer.vx = 0;
  pointer.vy = 0;
  pointer.inside = false;
  updateWorldPointer(t.clientX, t.clientY);
}

function handleWorldTouchMove(e) {
  const t = e.touches?.[0];
  if (!t) return;
  lastTouchMoveAt = performance.now();
  updateWorldPointer(t.clientX, t.clientY);
}

function handleWorldTouchEnd(e) {
  if (e.touches && e.touches.length > 0) return;
  pointer.inside = false;
  pointer.vx = 0;
  pointer.vy = 0;
}

function handleWorldTouchCancel() {
  pointer.inside = false;
  pointer.vx = 0;
  pointer.vy = 0;
}

function handleWorldPointerDown(e) {
  if (!activeWorld || !worldState) return;
  if (
    e.target.closest?.(
      "button, a, input, textarea, select, .msg-bubble, .msg-file-card, .msg-image-card, .modal-card, .theme-drawer, .popover-panel, .popover-backdrop, .mention-popover, .msg-action-menu, .attach-menu"
    )
  ) {
    return;
  }
  if (activeWorld === "forest") {
    worldState.gust = (Math.random() < 0.5 ? 1 : -1) * 1.15;
  } else if (activeWorld === "ocean") {
    if (worldState.ripples.length >= 12) worldState.ripples.shift();
    worldState.ripples.push({ x: e.clientX, y: e.clientY, r: 8, life: 1 });
  } else if (activeWorld === "space") {
    spawnMeteor(e.clientX, e.clientY);
  } else if (activeWorld === "ember") {
    const maxSparks = vw < 640 ? 85 : 150;
    for (let i = 0; i < 12; i += 1) {
      if (worldState.sparks.length < maxSparks) {
        worldState.sparks.push(makeEmberSpark(e.clientX + rand(-8, 8), e.clientY + rand(-6, 6), true));
      }
    }
  } else if (activeWorld === "gold") {
    const maxSparks = vw < 640 ? 50 : 90;
    for (let i = 0; i < 14; i += 1) {
      if (worldState.sparks.length < maxSparks) {
        worldState.sparks.push(makeGoldSpark(e.clientX + rand(-10, 10), e.clientY + rand(-10, 10), true));
      }
    }
  }
}

const reducedMotionMq = window.matchMedia?.("(prefers-reduced-motion: reduce)") || null;

function setWorldListeners(active) {
  if (active && !worldListenersBound) {
    worldListenersBound = true;
    window.addEventListener("resize", handleWorldResize);
    document.addEventListener("visibilitychange", handleWorldVisibilityChange);
    reducedMotionMq?.addEventListener?.("change", handleReducedMotionChange);
    document.addEventListener("pointermove", handleWorldPointerMove, { passive: true });
    document.addEventListener("pointerleave", handleWorldPointerLeave);
    document.addEventListener("touchstart", handleWorldTouchStart, { passive: true });
    document.addEventListener("touchmove", handleWorldTouchMove, { passive: true });
    document.addEventListener("touchend", handleWorldTouchEnd, { passive: true });
    document.addEventListener("touchcancel", handleWorldTouchCancel, { passive: true });
    document.addEventListener("pointerdown", handleWorldPointerDown, { passive: true });
  } else if (!active && worldListenersBound) {
    worldListenersBound = false;
    window.removeEventListener("resize", handleWorldResize);
    document.removeEventListener("visibilitychange", handleWorldVisibilityChange);
    reducedMotionMq?.removeEventListener?.("change", handleReducedMotionChange);
    document.removeEventListener("pointermove", handleWorldPointerMove);
    document.removeEventListener("pointerleave", handleWorldPointerLeave);
    document.removeEventListener("touchstart", handleWorldTouchStart);
    document.removeEventListener("touchmove", handleWorldTouchMove);
    document.removeEventListener("touchend", handleWorldTouchEnd);
    document.removeEventListener("touchcancel", handleWorldTouchCancel);
    document.removeEventListener("pointerdown", handleWorldPointerDown);
  }
}

function teardown() {
  clearTimeout(worldResizeTimer);
  worldResizeTimer = 0;
  setWorldListeners(false);
  if (rafId) {
    cancelAnimationFrame(rafId);
    rafId = 0;
  }
  releaseWorldState(worldState);
  if (bgCanvas) {
    bgCanvas.width = 0;
    bgCanvas.height = 0;
    bgCanvas.remove();
    bgCanvas = null;
    bgCtx = null;
  }
  if (fgCanvas) {
    fgCanvas.width = 0;
    fgCanvas.height = 0;
    fgCanvas.remove();
    fgCanvas = null;
    fgCtx = null;
  }
  activeWorld = null;
  worldState = null;
  lastWorldVw = 0;
  pointer.x = -9999;
  pointer.y = -9999;
  pointer.vx = 0;
  pointer.vy = 0;
  pointer.lastT = 0;
  pointer.inside = false;
  pointer.hasMoved = false;
  pointer.nx = 0;
  pointer.ny = 0;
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
  lastWorldVw = vw;
  setWorldListeners(true);
  if (changed || !worldState) {
    releaseWorldState(worldState);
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
  if (!document.hidden && !rafId) {
    lastTime = performance.now();
    rafId = requestAnimationFrame(loop);
  }
}
