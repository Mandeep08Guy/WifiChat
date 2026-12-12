const MARKUP_COLORS = ["#ef4444", "#f59e0b", "#10b981", "#3b82f6", "#a855f7", "#ffffff"];

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

function formatSec(sec) {
  if (!Number.isFinite(sec)) return "0:00";
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}:${String(rem).padStart(2, "0")}`;
}

export class MediaEditor {
  constructor(dom) {
    this.dom = dom;
    this.isOpen = false;
    this.mode = "image"; // "image" | "avatar" | "video"
    this.file = null;
    this.objectUrl = null;
    this.sourceImg = null;
    this.sourceVideo = null;
    this.rafId = null;
    this.resolvePromise = null;

    // Transform & edit state
    this.rotation = 0; // 0, 90, 180, 270
    this.flipH = false;
    this.tool = "crop"; // "crop" | "draw"
    this.aspect = "free"; // "free" | "1:1" | "4:3" | "16:9"
    this.crop = { x: 0, y: 0, w: 1, h: 1 }; // normalized to rotated preview canvas [0..1]
    this.strokes = []; // { color, widthNorm, points: [{ u, v }] } in source [0..1] coords
    this.activeStroke = null;
    this.penColor = MARKUP_COLORS[0];
    this.penWidth = 0.008;

    // Video trim state
    this.videoDuration = 0;
    this.trimStart = 0;
    this.trimEnd = 0;
    this.isPlaying = false;
    this.isExporting = false;

    // Crop interaction state
    this.dragMode = null; // "move" | "nw" | "ne" | "sw" | "se" | null
    this.dragStart = null;
    this.cropStart = null;

    this.renderColorPalette();
    this.bindEvents();
  }

  renderColorPalette() {
    this.dom.colorRow.innerHTML = "";
    for (const hex of MARKUP_COLORS) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "editor-color-dot";
      btn.style.background = hex;
      btn.dataset.color = hex;
      btn.title = hex;
      if (hex === this.penColor) btn.classList.add("active");
      btn.addEventListener("click", () => {
        this.penColor = hex;
        this.tool = "draw";
        this.syncToolbar();
      });
      this.dom.colorRow.appendChild(btn);
    }
  }

  bindEvents() {
    const {
      canvas,
      closeBtn,
      cancelBtn,
      skipBtn,
      applyBtn,
      toolCropBtn,
      toolDrawBtn,
      rotateBtn,
      flipBtn,
      undoBtn,
      resetBtn,
      aspectBtns,
      sizeSelect,
      playPauseBtn,
      trimStartInput,
      trimEndInput,
    } = this.dom;

    closeBtn.addEventListener("click", () => this.cancel());
    cancelBtn.addEventListener("click", () => this.cancel());
    skipBtn.addEventListener("click", () => this.finishWithOriginal());
    applyBtn.addEventListener("click", () => this.applyAndFinish());

    toolCropBtn.addEventListener("click", () => {
      this.tool = "crop";
      this.syncToolbar();
    });
    toolDrawBtn.addEventListener("click", () => {
      this.tool = "draw";
      this.syncToolbar();
    });

    rotateBtn.addEventListener("click", () => {
      this.rotation = (this.rotation + 90) % 360;
      this.resetCropForAspect();
      this.drawFrame();
    });
    flipBtn.addEventListener("click", () => {
      this.flipH = !this.flipH;
      this.drawFrame();
    });
    undoBtn.addEventListener("click", () => {
      this.strokes.pop();
      this.drawFrame();
    });
    resetBtn.addEventListener("click", () => {
      this.rotation = 0;
      this.flipH = false;
      this.strokes = [];
      this.aspect = this.mode === "avatar" ? "1:1" : "free";
      this.resetCropForAspect();
      if (this.mode === "video") {
        this.trimStart = 0;
        this.trimEnd = this.videoDuration;
        this.syncTrimInputs();
      }
      this.syncToolbar();
      this.drawFrame();
    });

    aspectBtns.forEach((btn) => {
      btn.addEventListener("click", () => {
        if (this.mode === "avatar") return;
        this.aspect = btn.dataset.aspect;
        this.tool = "crop";
        this.resetCropForAspect();
        this.syncToolbar();
        this.drawFrame();
      });
    });

    sizeSelect.addEventListener("change", () => {
      this.penWidth = Number(sizeSelect.value) || 0.008;
    });

    // Video controls
    playPauseBtn.addEventListener("click", () => this.togglePlay());
    trimStartInput.addEventListener("input", () => {
      const val = Number(trimStartInput.value);
      this.trimStart = Math.min(val, Math.max(0, this.trimEnd - 0.5));
      trimStartInput.value = String(this.trimStart);
      if (this.sourceVideo) this.sourceVideo.currentTime = this.trimStart;
      this.updateTrimLabels();
    });
    trimEndInput.addEventListener("input", () => {
      const val = Number(trimEndInput.value);
      this.trimEnd = Math.max(val, Math.min(this.videoDuration, this.trimStart + 0.5));
      trimEndInput.value = String(this.trimEnd);
      if (this.sourceVideo) this.sourceVideo.currentTime = this.trimEnd;
      this.updateTrimLabels();
    });

    // Pointer interactions on preview canvas
    canvas.addEventListener("pointerdown", (e) => this.onPointerDown(e));
    window.addEventListener("pointermove", (e) => this.onPointerMove(e));
    window.addEventListener("pointerup", () => this.onPointerUp());
  }

  getSourceDimensions() {
    if (this.mode === "video" && this.sourceVideo) {
      return {
        sw: this.sourceVideo.videoWidth || 640,
        sh: this.sourceVideo.videoHeight || 360,
      };
    }
    if (this.sourceImg) {
      return {
        sw: this.sourceImg.naturalWidth || this.sourceImg.width,
        sh: this.sourceImg.naturalHeight || this.sourceImg.height,
      };
    }
    return { sw: 640, sh: 480 };
  }

  getTransformedSize() {
    const { sw, sh } = this.getSourceDimensions();
    if (this.rotation === 90 || this.rotation === 270) {
      return { tw: sh, th: sw };
    }
    return { tw: sw, th: sh };
  }

  resetCropForAspect() {
    if (this.aspect === "free") {
      this.crop = { x: 0, y: 0, w: 1, h: 1 };
      return;
    }
    const { tw, th } = this.getTransformedSize();
    const [rw, rh] = this.aspect.split(":").map(Number);
    const targetRatio = rw / rh;
    const currentRatio = tw / th;

    if (currentRatio > targetRatio) {
      const w = (th * targetRatio) / tw;
      this.crop = { x: (1 - w) / 2, y: 0, w, h: 1 };
    } else {
      const h = tw / targetRatio / th;
      this.crop = { x: 0, y: (1 - h) / 2, w: 1, h };
    }
  }

  // Convert normalized display (nx, ny) -> normalized source (u, v)
  displayToSourceUV(nx, ny) {
    let u = nx;
    let v = ny;
    if (this.rotation === 90) {
      u = ny;
      v = 1 - nx;
    } else if (this.rotation === 180) {
      u = 1 - nx;
      v = 1 - ny;
    } else if (this.rotation === 270) {
      u = 1 - ny;
      v = nx;
    }
    if (this.flipH) {
      // Flip in transformed horizontal axis corresponds to flipping u or v depending on rotation
      if (this.rotation === 0) u = 1 - u;
      else if (this.rotation === 180) u = 1 - u;
      else if (this.rotation === 90) v = 1 - v;
      else if (this.rotation === 270) v = 1 - v;
    }
    return { u: clamp(u, 0, 1), v: clamp(v, 0, 1) };
  }

  sourceUVToDisplay(u, v) {
    let uu = u;
    let vv = v;
    if (this.flipH) {
      if (this.rotation === 0 || this.rotation === 180) uu = 1 - uu;
      else vv = 1 - vv;
    }
    if (this.rotation === 90) return { nx: 1 - vv, ny: uu };
    if (this.rotation === 180) return { nx: 1 - uu, ny: 1 - vv };
    if (this.rotation === 270) return { nx: vv, ny: 1 - uu };
    return { nx: uu, ny: vv };
  }

  syncToolbar() {
    const {
      toolCropBtn,
      toolDrawBtn,
      drawSubbar,
      aspectRow,
      aspectBtns,
      videoTrimBar,
      skipBtn,
      applyBtn,
      titleEl,
    } = this.dom;

    toolCropBtn.classList.toggle("active", this.tool === "crop");
    toolDrawBtn.classList.toggle("active", this.tool === "draw");
    drawSubbar.classList.toggle("hidden", this.tool !== "draw");

    this.dom.colorRow.querySelectorAll(".editor-color-dot").forEach((d) => {
      d.classList.toggle("active", d.dataset.color === this.penColor);
    });

    aspectRow.classList.toggle("hidden", this.mode === "avatar");
    aspectBtns.forEach((b) => b.classList.toggle("active", b.dataset.aspect === this.aspect));
    videoTrimBar.classList.toggle("hidden", this.mode !== "video");
    skipBtn.classList.toggle("hidden", this.mode === "avatar");

    if (this.mode === "avatar") {
      titleEl.textContent = "Edit Cover Photo";
      applyBtn.textContent = "Save Photo";
    } else if (this.mode === "video") {
      titleEl.textContent = "Edit Video";
      applyBtn.textContent = "Apply & Send";
    } else {
      titleEl.textContent = "Edit Image";
      applyBtn.textContent = "Apply & Send";
    }
  }

  syncTrimInputs() {
    const { trimStartInput, trimEndInput } = this.dom;
    trimStartInput.max = String(this.videoDuration);
    trimEndInput.max = String(this.videoDuration);
    trimStartInput.value = String(this.trimStart);
    trimEndInput.value = String(this.trimEnd);
    this.updateTrimLabels();
  }

  updateTrimLabels() {
    this.dom.trimLabel.textContent = `${formatSec(this.trimStart)} – ${formatSec(this.trimEnd)} / ${formatSec(
      this.videoDuration
    )}`;
  }

  togglePlay() {
    if (!this.sourceVideo) return;
    if (this.sourceVideo.paused) {
      if (
        this.sourceVideo.currentTime < this.trimStart ||
        this.sourceVideo.currentTime >= this.trimEnd
      ) {
        this.sourceVideo.currentTime = this.trimStart;
      }
      this.sourceVideo.play().catch(() => {});
      this.isPlaying = true;
      this.dom.playPauseBtn.textContent = "Pause";
    } else {
      this.sourceVideo.pause();
      this.isPlaying = false;
      this.dom.playPauseBtn.textContent = "Play";
    }
  }

  async open({ file, mode = "image" }) {
    this.cleanupMedia();
    this.mode = mode;
    this.file = file;
    this.rotation = 0;
    this.flipH = false;
    this.strokes = [];
    this.activeStroke = null;
    this.aspect = mode === "avatar" ? "1:1" : "free";
    this.tool = "crop";
    this.isExporting = false;
    this.dom.exportStatus.classList.add("hidden");
    this.dom.applyBtn.disabled = false;
    this.dom.skipBtn.disabled = false;

    this.objectUrl = URL.createObjectURL(file);

    try {
      if (mode === "video") {
        const video = document.createElement("video");
        video.src = this.objectUrl;
        video.playsInline = true;
        video.muted = false;
        video.preload = "auto";
        await new Promise((resolve, reject) => {
          video.onloadeddata = () => resolve();
          video.onerror = () => reject(new Error("Unsupported video format for browser editing."));
        });
        this.sourceVideo = video;
        this.videoDuration = Math.max(0.5, video.duration || 1);
        this.trimStart = 0;
        this.trimEnd = this.videoDuration;
        this.syncTrimInputs();
        this.dom.playPauseBtn.textContent = "Play";
        this.isPlaying = false;
      } else {
        const img = new Image();
        img.src = this.objectUrl;
        await new Promise((resolve, reject) => {
          img.onload = () => resolve();
          img.onerror = () => reject(new Error("Could not load image."));
        });
        this.sourceImg = img;
      }
    } catch (err) {
      this.cleanupMedia();
      throw err;
    }

    this.resetCropForAspect();
    this.isOpen = true;
    this.dom.modal.classList.remove("hidden");
    this.syncToolbar();
    this.resizeAndDrawLoop();

    return new Promise((resolve) => {
      this.resolvePromise = resolve;
    });
  }

  resizeAndDrawLoop() {
    if (!this.isOpen) return;
    if (this.mode === "video" && this.sourceVideo && !this.sourceVideo.paused) {
      if (this.sourceVideo.currentTime >= this.trimEnd) {
        this.sourceVideo.pause();
        this.sourceVideo.currentTime = this.trimStart;
        this.isPlaying = false;
        this.dom.playPauseBtn.textContent = "Play";
      }
    }
    this.drawFrame();
    if (this.mode === "video") {
      this.rafId = requestAnimationFrame(() => this.resizeAndDrawLoop());
    }
  }

  drawMediaAndStrokes(ctx, w, h) {
    const media = this.mode === "video" ? this.sourceVideo : this.sourceImg;
    if (!media) return;

    const { sw, sh } = this.getSourceDimensions();

    ctx.save();
    ctx.translate(w / 2, h / 2);
    if (this.flipH) ctx.scale(-1, 1);
    ctx.rotate((this.rotation * Math.PI) / 180);

    const drawW = this.rotation === 90 || this.rotation === 270 ? h : w;
    const drawH = this.rotation === 90 || this.rotation === 270 ? w : h;
    ctx.drawImage(media, 0, 0, sw, sh, -drawW / 2, -drawH / 2, drawW, drawH);
    ctx.restore();

    // Draw markup strokes using display coordinate mapping
    const allStrokes = this.activeStroke ? [...this.strokes, this.activeStroke] : this.strokes;
    for (const s of allStrokes) {
      if (!s.points.length) continue;
      ctx.save();
      ctx.strokeStyle = s.color;
      ctx.lineWidth = Math.max(2, s.widthNorm * Math.min(w, h));
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.beginPath();
      s.points.forEach((pt, idx) => {
        const { nx, ny } = this.sourceUVToDisplay(pt.u, pt.v);
        const px = nx * w;
        const py = ny * h;
        if (idx === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      ctx.stroke();
      ctx.restore();
    }
  }

  drawFrame() {
    const canvas = this.dom.canvas;
    const { tw, th } = this.getTransformedSize();
    const maxW = 560;
    const maxH = 380;
    const scale = Math.min(maxW / tw, maxH / th, 1.5);
    const cw = Math.max(120, Math.round(tw * scale));
    const ch = Math.max(120, Math.round(th * scale));

    if (canvas.width !== cw || canvas.height !== ch) {
      canvas.width = cw;
      canvas.height = ch;
    }

    const ctx = canvas.getContext("2d");
    ctx.clearRect(0, 0, cw, ch);
    this.drawMediaAndStrokes(ctx, cw, ch);

    // Draw crop overlay
    const cx = this.crop.x * cw;
    const cy = this.crop.y * ch;
    const crw = this.crop.w * cw;
    const crh = this.crop.h * ch;

    ctx.save();
    ctx.fillStyle = "rgba(0, 0, 0, 0.45)";
    ctx.beginPath();
    ctx.rect(0, 0, cw, ch);
    if (this.mode === "avatar") {
      ctx.ellipse(cx + crw / 2, cy + crh / 2, crw / 2, crh / 2, 0, 0, Math.PI * 2, true);
    } else {
      ctx.rect(cx + crw, cy, -crw, crh);
    }
    ctx.fill("evenodd");

    // Crop outline
    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = 2;
    if (this.mode === "avatar") {
      ctx.beginPath();
      ctx.ellipse(cx + crw / 2, cy + crh / 2, crw / 2, crh / 2, 0, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.strokeRect(cx, cy, crw, crh);

    if (this.tool === "crop") {
      // Corner handles
      const hs = 10;
      ctx.fillStyle = "#10b981";
      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = 1.5;
      const corners = [
        [cx, cy],
        [cx + crw, cy],
        [cx, cy + crh],
        [cx + crw, cy + crh],
      ];
      for (const [hx, hy] of corners) {
        ctx.fillRect(hx - hs / 2, hy - hs / 2, hs, hs);
        ctx.strokeRect(hx - hs / 2, hy - hs / 2, hs, hs);
      }
    }
    ctx.restore();
  }

  getCanvasNormalizedPoint(e) {
    const rect = this.dom.canvas.getBoundingClientRect();
    const nx = clamp((e.clientX - rect.left) / rect.width, 0, 1);
    const ny = clamp((e.clientY - rect.top) / rect.height, 0, 1);
    return { nx, ny };
  }

  hitTestCropHandle(nx, ny) {
    const tolX = 18 / Math.max(1, this.dom.canvas.clientWidth);
    const tolY = 18 / Math.max(1, this.dom.canvas.clientHeight);
    const { x, y, w, h } = this.crop;
    const nearL = Math.abs(nx - x) < tolX;
    const nearR = Math.abs(nx - (x + w)) < tolX;
    const nearT = Math.abs(ny - y) < tolY;
    const nearB = Math.abs(ny - (y + h)) < tolY;

    if (nearL && nearT) return "nw";
    if (nearR && nearT) return "ne";
    if (nearL && nearB) return "sw";
    if (nearR && nearB) return "se";
    if (nx >= x && nx <= x + w && ny >= y && ny <= y + h) return "move";
    return null;
  }

  onPointerDown(e) {
    if (!this.isOpen || this.isExporting) return;
    const { nx, ny } = this.getCanvasNormalizedPoint(e);

    if (this.tool === "draw") {
      this.dom.canvas.setPointerCapture?.(e.pointerId);
      const uv = this.displayToSourceUV(nx, ny);
      this.activeStroke = {
        color: this.penColor,
        widthNorm: this.penWidth,
        points: [uv],
      };
      this.drawFrame();
      return;
    }

    const hit = this.hitTestCropHandle(nx, ny);
    if (hit) {
      this.dom.canvas.setPointerCapture?.(e.pointerId);
      this.dragMode = hit;
      this.dragStart = { nx, ny };
      this.cropStart = { ...this.crop };
    }
  }

  onPointerMove(e) {
    if (!this.isOpen || this.isExporting) return;
    const { nx, ny } = this.getCanvasNormalizedPoint(e);

    if (this.tool === "draw" && this.activeStroke) {
      this.activeStroke.points.push(this.displayToSourceUV(nx, ny));
      this.drawFrame();
      return;
    }

    if (!this.dragMode || !this.dragStart || !this.cropStart) return;
    const dx = nx - this.dragStart.nx;
    const dy = ny - this.dragStart.ny;
    const minSize = 0.12;
    let { x, y, w, h } = this.cropStart;

    if (this.dragMode === "move") {
      x = clamp(x + dx, 0, 1 - w);
      y = clamp(y + dy, 0, 1 - h);
      this.crop = { x, y, w, h };
      this.drawFrame();
      return;
    }

    if (this.dragMode.includes("e")) w = clamp(w + dx, minSize, 1 - x);
    if (this.dragMode.includes("s")) h = clamp(h + dy, minSize, 1 - y);
    if (this.dragMode.includes("w")) {
      const nxX = clamp(x + dx, 0, x + w - minSize);
      w = x + w - nxX;
      x = nxX;
    }
    if (this.dragMode.includes("n")) {
      const nyY = clamp(y + dy, 0, y + h - minSize);
      h = y + h - nyY;
      y = nyY;
    }

    // Enforce aspect lock if active (or 1:1 in avatar mode)
    const lockRatio =
      this.mode === "avatar"
        ? "1:1"
        : this.aspect !== "free"
        ? this.aspect
        : null;
    if (lockRatio) {
      const [rw, rh] = lockRatio.split(":").map(Number);
      const { tw, th } = this.getTransformedSize();
      const targetRatio = rw / rh;
      const desiredH = (w * tw) / targetRatio / th;
      if (y + desiredH <= 1 && desiredH >= minSize) {
        h = desiredH;
      } else {
        h = Math.min(h, 1 - y);
        w = clamp((h * th * targetRatio) / tw, minSize, 1 - x);
        h = (w * tw) / targetRatio / th;
      }
    }

    this.crop = { x, y, w, h };
    this.drawFrame();
  }

  onPointerUp() {
    if (this.activeStroke) {
      this.strokes.push(this.activeStroke);
      this.activeStroke = null;
      this.drawFrame();
    }
    this.dragMode = null;
    this.dragStart = null;
    this.cropStart = null;
  }

  hasAnyEdits() {
    const fullCrop =
      Math.abs(this.crop.x) < 0.01 &&
      Math.abs(this.crop.y) < 0.01 &&
      Math.abs(this.crop.w - 1) < 0.01 &&
      Math.abs(this.crop.h - 1) < 0.01;
    const trimmed =
      this.mode === "video" &&
      (this.trimStart > 0.1 || this.trimEnd < this.videoDuration - 0.1);
    return (
      this.rotation !== 0 ||
      this.flipH ||
      this.strokes.length > 0 ||
      !fullCrop ||
      trimmed
    );
  }

  exportCroppedImageCanvas(maxDim = 1400) {
    const { tw, th } = this.getTransformedSize();
    const full = document.createElement("canvas");
    full.width = tw;
    full.height = th;
    this.drawMediaAndStrokes(full.getContext("2d"), tw, th);

    const sx = Math.round(this.crop.x * tw);
    const sy = Math.round(this.crop.y * th);
    const sw = Math.max(1, Math.round(this.crop.w * tw));
    const sh = Math.max(1, Math.round(this.crop.h * th));

    const scale = Math.min(1, maxDim / Math.max(sw, sh));
    const outW = this.mode === "avatar" ? 160 : Math.max(1, Math.round(sw * scale));
    const outH = this.mode === "avatar" ? 160 : Math.max(1, Math.round(sh * scale));

    const out = document.createElement("canvas");
    out.width = outW;
    out.height = outH;
    out.getContext("2d").drawImage(full, sx, sy, sw, sh, 0, 0, outW, outH);
    return out;
  }

  async exportEditedVideo() {
    if (typeof MediaRecorder === "undefined" || !HTMLCanvasElement.prototype.captureStream) {
      throw new Error("Video editing is not supported in this browser — tap Send Original.");
    }

    const { tw, th } = this.getTransformedSize();
    const sx = Math.round(this.crop.x * tw);
    const sy = Math.round(this.crop.y * th);
    const sw = Math.max(2, Math.round(this.crop.w * tw));
    const sh = Math.max(2, Math.round(this.crop.h * th));

    const scale = Math.min(1, 960 / Math.max(sw, sh));
    const outW = Math.max(2, Math.round((sw * scale) / 2) * 2);
    const outH = Math.max(2, Math.round((sh * scale) / 2) * 2);

    const stage = document.createElement("canvas");
    stage.width = tw;
    stage.height = th;
    const stageCtx = stage.getContext("2d");

    const outCanvas = document.createElement("canvas");
    outCanvas.width = outW;
    outCanvas.height = outH;
    const outCtx = outCanvas.getContext("2d");

    const videoStream = outCanvas.captureStream(30);
    // Attach audio tracks if available
    try {
      const cap =
        this.sourceVideo.captureStream?.() || this.sourceVideo.mozCaptureStream?.();
      if (cap) {
        cap.getAudioTracks().forEach((t) => videoStream.addTrack(t));
      }
    } catch {
      // Proceed video-only if audio capture is unavailable
    }

    const mime = MediaRecorder.isTypeSupported("video/webm;codecs=vp9")
      ? "video/webm;codecs=vp9"
      : "video/webm";
    const recorder = new MediaRecorder(videoStream, { mimeType: mime, videoBitsPerSecond: 2_200_000 });
    const chunks = [];
    recorder.ondataavailable = (e) => {
      if (e.data.size > 0) chunks.push(e.data);
    };

    const donePromise = new Promise((resolve, reject) => {
      recorder.onstop = () => {
        const blob = new Blob(chunks, { type: "video/webm" });
        const baseName = (this.file.name || "video").replace(/\.[^.]+$/, "");
        resolve(new File([blob], `${baseName}-edited.webm`, { type: "video/webm" }));
      };
      recorder.onerror = (e) => reject(e.error || new Error("Video export failed."));
    });

    this.sourceVideo.pause();
    this.sourceVideo.currentTime = this.trimStart;
    await new Promise((r) => {
      this.sourceVideo.onseeked = r;
    });

    const durationSpan = Math.max(0.2, this.trimEnd - this.trimStart);
    recorder.start(200);
    await this.sourceVideo.play();

    await new Promise((resolve) => {
      const pump = () => {
        if (!this.isOpen || this.sourceVideo.ended || this.sourceVideo.currentTime >= this.trimEnd) {
          this.sourceVideo.pause();
          resolve();
          return;
        }
        stageCtx.clearRect(0, 0, tw, th);
        this.drawMediaAndStrokes(stageCtx, tw, th);
        outCtx.clearRect(0, 0, outW, outH);
        outCtx.drawImage(stage, sx, sy, sw, sh, 0, 0, outW, outH);

        const pct = Math.min(
          99,
          Math.round(((this.sourceVideo.currentTime - this.trimStart) / durationSpan) * 100)
        );
        this.dom.exportStatus.textContent = `Rendering video… ${pct}%`;
        requestAnimationFrame(pump);
      };
      requestAnimationFrame(pump);
    });

    recorder.stop();
    return donePromise;
  }

  async applyAndFinish() {
    if (this.isExporting) return;

    if (this.mode === "avatar") {
      const out = this.exportCroppedImageCanvas(160);
      let dataUrl = out.toDataURL("image/webp", 0.86);
      if (!dataUrl.startsWith("data:image/webp")) {
        dataUrl = out.toDataURL("image/jpeg", 0.86);
      }
      this.closeWithResult({ kind: "avatar", dataUrl });
      return;
    }

    if (!this.hasAnyEdits()) {
      this.finishWithOriginal();
      return;
    }

    this.isExporting = true;
    this.dom.applyBtn.disabled = true;
    this.dom.skipBtn.disabled = true;
    this.dom.exportStatus.classList.remove("hidden");

    try {
      if (this.mode === "video") {
        this.dom.exportStatus.textContent = "Rendering edited video…";
        const editedFile = await this.exportEditedVideo();
        this.closeWithResult({ kind: "file", file: editedFile });
        return;
      }

      this.dom.exportStatus.textContent = "Applying edits…";
      const out = this.exportCroppedImageCanvas(1600);
      const mime = this.file.type === "image/png" ? "image/png" : "image/webp";
      const blob = await new Promise((res) => out.toBlob(res, mime, 0.9));
      const ext = mime === "image/png" ? "png" : "webp";
      const baseName = (this.file.name || "image").replace(/\.[^.]+$/, "");
      const editedFile = new File([blob], `${baseName}-edited.${ext}`, { type: mime });
      this.closeWithResult({ kind: "file", file: editedFile });
    } catch (err) {
      this.isExporting = false;
      this.dom.applyBtn.disabled = false;
      this.dom.skipBtn.disabled = false;
      this.dom.exportStatus.textContent = err instanceof Error ? err.message : "Export failed.";
    }
  }

  finishWithOriginal() {
    if (this.isExporting) return;
    this.closeWithResult({ kind: "file", file: this.file });
  }

  cancel() {
    this.closeWithResult(null);
  }

  closeWithResult(result) {
    const resolver = this.resolvePromise;
    this.resolvePromise = null;
    this.isOpen = false;
    this.dom.modal.classList.add("hidden");
    this.cleanupMedia();
    if (resolver) resolver(result);
  }

  cleanupMedia() {
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (this.sourceVideo) {
      this.sourceVideo.pause();
      this.sourceVideo.removeAttribute("src");
      this.sourceVideo.load();
      this.sourceVideo = null;
    }
    this.sourceImg = null;
    if (this.objectUrl) {
      URL.revokeObjectURL(this.objectUrl);
      this.objectUrl = null;
    }
  }
}
