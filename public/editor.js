const MARKUP_COLORS = ["#ef4444", "#f59e0b", "#10b981", "#3b82f6", "#a855f7", "#ffffff"];
const MIN_ZOOM = 1;
const MAX_ZOOM = 6;
const QUALITY_ORDER = ["original", "medium", "low"];
const QUALITY_PRESETS = {
  original: { label: "Original", maxDim: Infinity, q: 0.95 },
  medium: { label: "Medium", maxDim: 1600, q: 0.8 },
  low: { label: "Low", maxDim: 960, q: 0.56 },
};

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
    this.tool = "crop"; // "crop" | "pan" | "draw"
    this.aspect = "free"; // "free" | "1:1" | "4:3" | "16:9"
    this.crop = { x: 0, y: 0, w: 1, h: 1 }; // normalized to rotated preview canvas [0..1]
    this.strokes = []; // { mode: "draw"|"erase", color?, widthNorm, points: [{ u, v }] } in source [0..1] coords
    this.undoStack = [];
    this.activeStroke = null;
    this.eraserMode = "none"; // "none" | "part" | "line"
    this.activeLineErase = false;
    this.pendingLineUndo = null;
    this.lineEraseChanged = false;
    this.inkCanvas = null;
    this.penColor = MARKUP_COLORS[0];
    this.penWidth = 0.008;

    // Preview zoom & pan state (1..6, center normalized [0..1])
    this.zoom = MIN_ZOOM;
    this.pan = { x: 0.5, y: 0.5 };
    this.lastMediaBox = { pad: 10, w: 480, h: 320, totalW: 500, totalH: 340 };
    this.pointers = new Map();
    this.pinchState = null;
    this.panDrag = null;

    // Video trim state
    this.videoDuration = 0;
    this.trimStart = 0;
    this.trimEnd = 0;
    this.isPlaying = false;
    this.isExporting = false;
    this.quality = "original";
    this.lowPreviewImg = null;
    this.lowPreviewUrl = null;
    this.lowPreviewTimer = null;
    this.lowPreviewGen = 0;
    this.lastStageMetrics = null;
    this.cropMenuOpen = false;
    this.drawMenuOpen = false;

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
        this.eraserMode = "none";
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
      toolPanBtn,
      toolDrawBtn,
      rotateBtn,
      flipBtn,
      undoBtn,
      resetBtn,
      hdBtn,
      zoomOutBtn,
      zoomResetBtn,
      zoomInBtn,
      aspectBtns,
      brushSlider,
      eraserBtn,
      playPauseBtn,
      trimStartInput,
      trimEndInput,
    } = this.dom;

    closeBtn.addEventListener("click", () => this.cancel());
    cancelBtn.addEventListener("click", () => this.cancel());
    skipBtn.addEventListener("click", () => this.finishWithOriginal());
    applyBtn.addEventListener("click", () => this.applyAndFinish());

    toolCropBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      this.drawMenuOpen = false;
      if (this.tool === "crop" && this.mode !== "avatar") {
        this.cropMenuOpen = !this.cropMenuOpen;
      } else {
        this.tool = "crop";
        this.cropMenuOpen = false;
      }
      this.syncToolbar();
      this.drawFrame();
    });
    toolPanBtn?.addEventListener("click", () => {
      this.tool = "pan";
      this.cropMenuOpen = false;
      this.drawMenuOpen = false;
      this.syncToolbar();
      this.drawFrame();
    });
    toolDrawBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      this.cropMenuOpen = false;
      if (this.tool === "draw") {
        this.drawMenuOpen = !this.drawMenuOpen;
      } else {
        this.tool = "draw";
        this.drawMenuOpen = false;
      }
      this.syncToolbar();
      this.drawFrame();
    });

    zoomOutBtn?.addEventListener("click", () => this.setZoomCentered(this.zoom / 1.35));
    zoomInBtn?.addEventListener("click", () => this.setZoomCentered(this.zoom * 1.35));
    zoomResetBtn?.addEventListener("click", () => this.resetView());

    rotateBtn.addEventListener("click", () => {
      this.rotation = (this.rotation + 90) % 360;
      this.resetCropForAspect();
      this.resetView(false);
      this.syncToolbar();
      this.drawFrame();
    });
    flipBtn.addEventListener("click", () => {
      this.flipH = !this.flipH;
      this.syncToolbar();
      this.drawFrame();
    });
    undoBtn.addEventListener("click", () => {
      if (this.undoStack.length > 0) {
        this.strokes = this.undoStack.pop();
      } else if (this.strokes.length > 0) {
        this.strokes.pop();
      }
      this.syncToolbar();
      this.drawFrame();
    });
    resetBtn.addEventListener("click", () => {
      this.rotation = 0;
      this.flipH = false;
      this.strokes = [];
      this.undoStack = [];
      this.eraserMode = "none";
      this.aspect = this.mode === "avatar" ? "1:1" : "free";
      this.resetCropForAspect();
      this.resetView(false);
      if (this.mode === "video") {
        this.trimStart = 0;
        this.trimEnd = this.videoDuration;
        this.syncTrimInputs();
      }
      this.syncToolbar();
      this.drawFrame();
    });
    hdBtn?.addEventListener("click", () => {
      if (this.mode !== "image" || this.isExporting) return;
      const idx = QUALITY_ORDER.indexOf(this.quality);
      this.quality = QUALITY_ORDER[(idx + 1) % QUALITY_ORDER.length];
      this.syncToolbar();
      this.refreshLowPreview();
      this.dom.onQualityChange?.(this.quality);
    });

    aspectBtns.forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        if (this.mode === "avatar") return;
        this.aspect = btn.dataset.aspect;
        this.tool = "crop";
        this.cropMenuOpen = false;
        this.resetCropForAspect();
        this.syncToolbar();
        this.drawFrame();
      });
    });

    document.addEventListener("click", (e) => {
      if (!this.isOpen) return;
      let changed = false;
      if (this.cropMenuOpen && !e.target.closest?.(".editor-crop-wrap:not(.editor-markup-wrap)")) {
        this.cropMenuOpen = false;
        changed = true;
      }
      if (this.drawMenuOpen && !e.target.closest?.(".editor-markup-wrap")) {
        this.drawMenuOpen = false;
        changed = true;
      }
      if (changed) this.syncToolbar();
    });

    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && this.isOpen && (this.cropMenuOpen || this.drawMenuOpen)) {
        e.stopImmediatePropagation();
        e.stopPropagation();
        this.cropMenuOpen = false;
        this.drawMenuOpen = false;
        this.syncToolbar();
      }
    });

    brushSlider?.addEventListener("input", () => {
      this.penWidth = clamp(Number(brushSlider.value) || 0.008, 0.002, 0.045);
      this.syncBrushPreview();
    });

    eraserBtn?.addEventListener("click", (e) => {
      e.stopPropagation();
      this.tool = "draw";
      this.eraserMode =
        this.eraserMode === "none" ? "part" : this.eraserMode === "part" ? "line" : "none";
      this.syncToolbar();
      this.drawFrame();
    });

    // Video controls
    playPauseBtn.addEventListener("click", () => this.togglePlay());
    trimStartInput.addEventListener("input", () => {
      const val = Number(trimStartInput.value);
      this.trimStart = Math.min(val, Math.max(0, this.trimEnd - 0.5));
      trimStartInput.value = String(this.trimStart);
      if (this.sourceVideo) this.sourceVideo.currentTime = this.trimStart;
      this.updateTrimLabels();
      this.syncToolbar();
    });
    trimEndInput.addEventListener("input", () => {
      const val = Number(trimEndInput.value);
      this.trimEnd = Math.max(val, Math.min(this.videoDuration, this.trimStart + 0.5));
      trimEndInput.value = String(this.trimEnd);
      if (this.sourceVideo) this.sourceVideo.currentTime = this.trimEnd;
      this.updateTrimLabels();
      this.syncToolbar();
    });

    // Pointer, wheel & pinch zoom interactions on preview canvas
    canvas.addEventListener("pointerdown", (e) => this.onPointerDown(e));
    canvas.addEventListener(
      "wheel",
      (e) => {
        if (!this.isOpen || this.isExporting) return;
        e.preventDefault();
        const factor = e.deltaY < 0 ? 1.18 : 1 / 1.18;
        this.setZoomCentered(this.zoom * factor, e.clientX, e.clientY);
      },
      { passive: false }
    );
    canvas.addEventListener("dblclick", (e) => {
      if (!this.isOpen || this.isExporting || this.tool === "draw") return;
      if (this.zoom > 1.05) {
        this.resetView();
      } else {
        this.setZoomCentered(2.5, e.clientX, e.clientY);
      }
    });
    window.addEventListener("pointermove", (e) => this.onPointerMove(e));
    window.addEventListener("pointerup", (e) => this.onPointerUp(e));
    window.addEventListener("pointercancel", (e) => this.onPointerUp(e));
    window.addEventListener("resize", () => {
      if (this.isOpen) this.drawFrame();
    });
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
      canvas,
      toolCropBtn,
      toolPanBtn,
      toolDrawBtn,
      drawSubbar,
      aspectRow,
      aspectBtns,
      videoTrimBar,
      hdBtn,
      skipBtn,
      applyBtn,
      titleEl,
    } = this.dom;

    toolCropBtn.classList.toggle("active", this.tool === "crop");
    toolPanBtn?.classList.toggle("active", this.tool === "pan");
    toolDrawBtn.classList.toggle("active", this.tool === "draw");
    canvas?.classList.toggle("pan-mode", this.tool === "pan");
    canvas?.classList.toggle("erase-mode", this.tool === "draw" && this.eraserMode !== "none");
    const showDrawPopover = this.tool === "draw" && this.drawMenuOpen;
    drawSubbar.classList.toggle("hidden", !showDrawPopover);
    toolDrawBtn.setAttribute("aria-expanded", String(showDrawPopover));
    if (this.dom.markupColorDot) {
      const isErasing = this.eraserMode !== "none";
      this.dom.markupColorDot.dataset.eraser = String(isErasing);
      this.dom.markupColorDot.style.background = isErasing ? "transparent" : this.penColor;
    }
    if (this.dom.eraserBtn) {
      const mode = this.eraserMode;
      this.dom.eraserBtn.classList.toggle("active", mode !== "none");
      this.dom.eraserBtn.setAttribute("aria-pressed", String(mode !== "none"));
      const labelEl = this.dom.eraserBtn.querySelector(".editor-eraser-label");
      if (labelEl) {
        labelEl.textContent =
          mode === "part" ? "Erase part" : mode === "line" ? "Erase line" : "Eraser";
      }
      this.dom.eraserBtn.title =
        mode === "part"
          ? "Erase hovered part (tap again for Erase line)"
          : mode === "line"
          ? "Erase whole line (tap again to draw)"
          : "Toggle eraser (part / whole line)";
    }
    this.syncBrushPreview();

    this.dom.colorRow.querySelectorAll(".editor-color-dot").forEach((d) => {
      d.classList.toggle("active", this.eraserMode === "none" && d.dataset.color === this.penColor);
    });

    const showCropDropdown =
      this.mode !== "avatar" && this.tool === "crop" && this.cropMenuOpen;
    aspectRow.classList.toggle("hidden", !showCropDropdown);
    toolCropBtn.setAttribute("aria-expanded", String(showCropDropdown));
    const caretEl = toolCropBtn.querySelector(".editor-crop-caret");
    if (caretEl) caretEl.classList.toggle("hidden", this.mode === "avatar");
    aspectBtns.forEach((b) => b.classList.toggle("active", b.dataset.aspect === this.aspect));
    if (this.dom.undoBtn) {
      this.dom.undoBtn.disabled = this.undoStack.length === 0 && this.strokes.length === 0;
    }
    this.syncResetButton();
    videoTrimBar.classList.toggle("hidden", this.mode !== "video");
    if (hdBtn) {
      const showQuality = this.shouldShowLowQualityToggle();
      const preset = QUALITY_PRESETS[this.quality] || QUALITY_PRESETS.original;
      hdBtn.classList.toggle("hidden", !showQuality);
      hdBtn.classList.toggle("active", showQuality && this.quality !== "original");
      hdBtn.textContent = preset.label;
      hdBtn.setAttribute("aria-pressed", String(showQuality && this.quality !== "original"));
      hdBtn.title = "Tap to cycle quality: Original → Medium → Low";
    }
    const hasEdits = this.mode !== "avatar" && this.hasAnyEdits();
    skipBtn.classList.toggle("hidden", this.mode === "avatar" || !hasEdits);
    this.syncZoomControls();

    if (this.mode === "avatar") {
      titleEl.textContent = "Edit Cover Photo";
      applyBtn.textContent = "Save Photo";
    } else if (this.mode === "video") {
      titleEl.textContent = "Edit Video";
      applyBtn.textContent = hasEdits ? "Apply & Send" : "Send";
    } else {
      titleEl.textContent = "Edit Image";
      const preset = QUALITY_PRESETS[this.quality] || QUALITY_PRESETS.original;
      applyBtn.textContent = hasEdits
        ? "Apply & Send"
        : this.quality === "original"
        ? "Send"
        : `Send ${preset.label}`;
    }
  }

  syncBrushPreview() {
    if (this.dom.brushSlider && Number(this.dom.brushSlider.value) !== this.penWidth) {
      this.dom.brushSlider.value = String(this.penWidth);
    }
    if (this.dom.brushPreview) {
      const frac = clamp((this.penWidth - 0.002) / (0.045 - 0.002), 0, 1);
      const px = Math.round(4 + frac * 18);
      this.dom.brushPreview.style.width = `${px}px`;
      this.dom.brushPreview.style.height = `${px}px`;
      this.dom.brushPreview.style.background =
        this.eraserMode !== "none" ? "transparent" : this.penColor;
      this.dom.brushPreview.style.borderStyle = this.eraserMode !== "none" ? "dashed" : "solid";
    }
  }

  getViewportSizeNorm() {
    const z = clamp(this.zoom, MIN_ZOOM, MAX_ZOOM);
    if (!this.lastStageMetrics) {
      return { vw: 1 / z, vh: 1 / z };
    }
    const { imgW, imgH, maxW, maxH } = this.lastStageMetrics;
    const zoomedW = Math.max(1, imgW * z);
    const zoomedH = Math.max(1, imgH * z);
    const viewW = Math.min(maxW, Math.max(imgW, Math.round(zoomedW)));
    const viewH = Math.min(maxH, Math.max(imgH, Math.round(zoomedH)));
    return {
      vw: Math.min(1, viewW / zoomedW),
      vh: Math.min(1, viewH / zoomedH),
    };
  }

  getViewportRect() {
    const { vw, vh } = this.getViewportSizeNorm();
    const vx = clamp(this.pan.x - vw / 2, 0, Math.max(0, 1 - vw));
    const vy = clamp(this.pan.y - vh / 2, 0, Math.max(0, 1 - vh));
    return { vx, vy, vw, vh };
  }

  clampPan() {
    const { vw, vh } = this.getViewportSizeNorm();
    this.pan.x = clamp(this.pan.x, vw / 2, Math.max(vw / 2, 1 - vw / 2));
    this.pan.y = clamp(this.pan.y, vh / 2, Math.max(vh / 2, 1 - vh / 2));
  }

  syncZoomControls() {
    const { zoomOutBtn, zoomResetBtn, zoomInBtn } = this.dom;
    const pct = Math.round(this.zoom * 100);
    if (zoomResetBtn) {
      zoomResetBtn.textContent = `${pct}%`;
      zoomResetBtn.disabled = this.zoom <= 1.01;
    }
    if (zoomOutBtn) zoomOutBtn.disabled = this.zoom <= MIN_ZOOM + 0.01;
    if (zoomInBtn) zoomInBtn.disabled = this.zoom >= MAX_ZOOM - 0.01;
    this.syncResetButton();
  }

  syncResetButton() {
    if (!this.dom.resetBtn) return;
    const defaultAspect = this.mode === "avatar" ? "1:1" : "free";
    this.dom.resetBtn.disabled =
      !this.hasAnyEdits() &&
      this.zoom <= 1.01 &&
      !this.strokes.length &&
      this.aspect === defaultAspect;
  }

  resetView(redraw = true) {
    this.zoom = MIN_ZOOM;
    this.pan = { x: 0.5, y: 0.5 };
    this.syncZoomControls();
    if (redraw && this.isOpen) this.drawFrame();
  }

  getMediaClientFraction(clientX, clientY) {
    const rect = this.dom.canvas.getBoundingClientRect();
    const { pad, w, h, totalW, totalH } = this.lastMediaBox;
    if (rect.width <= 0 || rect.height <= 0 || w <= 0 || h <= 0) {
      return { fx: 0.5, fy: 0.5 };
    }
    const scaleX = rect.width / Math.max(1, totalW);
    const scaleY = rect.height / Math.max(1, totalH);
    const fx = clamp((clientX - rect.left - pad * scaleX) / (w * scaleX), 0, 1);
    const fy = clamp((clientY - rect.top - pad * scaleY) / (h * scaleY), 0, 1);
    return { fx, fy };
  }

  setZoomCentered(nextZoom, anchorClientX = null, anchorClientY = null) {
    const clampedZoom = clamp(nextZoom, MIN_ZOOM, MAX_ZOOM);
    if (Math.abs(clampedZoom - this.zoom) < 0.001) return;

    const oldVp = this.getViewportRect();
    let fx = 0.5;
    let fy = 0.5;
    if (anchorClientX !== null && anchorClientY !== null) {
      ({ fx, fy } = this.getMediaClientFraction(anchorClientX, anchorClientY));
    }

    const anchorImgX = oldVp.vx + fx * oldVp.vw;
    const anchorImgY = oldVp.vy + fy * oldVp.vh;

    this.zoom = clampedZoom;
    if (this.zoom <= 1.01) {
      this.zoom = MIN_ZOOM;
      this.pan = { x: 0.5, y: 0.5 };
      if (this.tool === "pan") {
        this.tool = "crop";
        this.syncToolbar();
      }
    } else {
      const { vw: nw, vh: nh } = this.getViewportSizeNorm();
      const vx = anchorImgX - fx * nw;
      const vy = anchorImgY - fy * nh;
      this.pan = { x: vx + nw / 2, y: vy + nh / 2 };
      this.clampPan();
    }
    this.syncZoomControls();
    if (this.isOpen) this.drawFrame();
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
      if (!this.rafId) {
        this.rafId = requestAnimationFrame(() => this.resizeAndDrawLoop());
      }
    } else {
      this.sourceVideo.pause();
      this.isPlaying = false;
      this.dom.playPauseBtn.textContent = "Play";
    }
  }

  async open({ file, mode = "image", quality = "original" }) {
    if (this.resolvePromise) {
      const prevResolve = this.resolvePromise;
      this.resolvePromise = null;
      prevResolve(null);
    }
    this.cleanupMedia();
    this.mode = mode;
    this.file = file;
    this.quality =
      mode === "image" && QUALITY_ORDER.includes(quality) ? quality : "original";
    this.rotation = 0;
    this.flipH = false;
    this.strokes = [];
    this.undoStack = [];
    this.activeStroke = null;
    this.eraserMode = "none";
    this.activeLineErase = false;
    this.pendingLineUndo = null;
    this.lineEraseChanged = false;
    this.aspect = mode === "avatar" ? "1:1" : "free";
    this.tool = "crop";
    this.cropMenuOpen = false;
    this.drawMenuOpen = false;
    this.isExporting = false;
    this.dom.exportStatus.classList.add("hidden");
    this.dom.applyBtn.disabled = false;
    this.dom.skipBtn.disabled = false;
    if (this.dom.hdBtn) this.dom.hdBtn.disabled = false;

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
    this.resetView(false);
    this.pointers.clear();
    this.pinchState = null;
    this.panDrag = null;
    this.isOpen = true;
    this.dom.modal.classList.remove("hidden");
    this.syncToolbar();
    if (this.mode === "image") {
      this.refreshLowPreview();
    }
    this.resizeAndDrawLoop();
    requestAnimationFrame(() => {
      if (this.isOpen && this.mode !== "video") this.drawFrame();
    });

    return new Promise((resolve) => {
      this.resolvePromise = resolve;
    });
  }

  resizeAndDrawLoop() {
    this.rafId = null;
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
    if (this.mode === "video" && this.sourceVideo && !this.sourceVideo.paused) {
      this.rafId = requestAnimationFrame(() => this.resizeAndDrawLoop());
    }
  }

  drawMediaAndStrokes(ctx, w, h, inkScale = 1, forceOriginalSource = false) {
    const media =
      this.mode === "video"
        ? this.sourceVideo
        : !forceOriginalSource && this.quality !== "original" && this.lowPreviewImg
        ? this.lowPreviewImg
        : this.sourceImg;
    if (!media) return;

    // Read source dimensions from the ACTUAL media element being drawn (preview img is smaller than sourceImg!)
    const sw =
      this.mode === "video"
        ? media.videoWidth || 1
        : media.naturalWidth || media.width || 1;
    const sh =
      this.mode === "video"
        ? media.videoHeight || 1
        : media.naturalHeight || media.height || 1;

    ctx.save();
    ctx.translate(w / 2, h / 2);
    if (this.flipH) ctx.scale(-1, 1);
    ctx.rotate((this.rotation * Math.PI) / 180);

    const drawW = this.rotation === 90 || this.rotation === 270 ? h : w;
    const drawH = this.rotation === 90 || this.rotation === 270 ? w : h;
    ctx.drawImage(media, 0, 0, sw, sh, -drawW / 2, -drawH / 2, drawW, drawH);
    ctx.restore();

    // Composite markup strokes on an offscreen layer so partial eraser never punches through the photo
    const allStrokes = this.activeStroke ? [...this.strokes, this.activeStroke] : this.strokes;
    if (!allStrokes.length) return;

    if (!this.inkCanvas) {
      this.inkCanvas = document.createElement("canvas");
    }
    const iw = Math.max(1, Math.round(w * inkScale));
    const ih = Math.max(1, Math.round(h * inkScale));
    if (this.inkCanvas.width !== iw || this.inkCanvas.height !== ih) {
      this.inkCanvas.width = iw;
      this.inkCanvas.height = ih;
    }
    const inkCtx = this.inkCanvas.getContext("2d");
    inkCtx.setTransform(inkScale, 0, 0, inkScale, 0, 0);
    inkCtx.clearRect(0, 0, w, h);

    for (const s of allStrokes) {
      if (!s.points.length) continue;
      inkCtx.save();
      const isErase = s.mode === "erase";
      inkCtx.globalCompositeOperation = isErase ? "destination-out" : "source-over";
      inkCtx.strokeStyle = isErase ? "#000000" : s.color;
      inkCtx.lineWidth = Math.max(2, s.widthNorm * Math.min(w, h));
      inkCtx.lineCap = "round";
      inkCtx.lineJoin = "round";
      inkCtx.beginPath();
      s.points.forEach((pt, idx) => {
        const { nx, ny } = this.sourceUVToDisplay(pt.u, pt.v);
        const px = nx * w;
        const py = ny * h;
        if (idx === 0) inkCtx.moveTo(px, py);
        else inkCtx.lineTo(px, py);
      });
      if (s.points.length === 1) {
        const { nx, ny } = this.sourceUVToDisplay(s.points[0].u, s.points[0].v);
        inkCtx.lineTo(nx * w + 0.01, ny * h);
      }
      inkCtx.stroke();
      inkCtx.restore();
    }

    ctx.drawImage(this.inkCanvas, 0, 0, w, h);
  }

  drawFrame() {
    const canvas = this.dom.canvas;
    const { tw, th } = this.getTransformedSize();
    const isPortraitImg = this.mode !== "avatar" && th > tw * 1.08;
    const isPortraitLayout = isPortraitImg && window.innerWidth > 740;
    this.dom.modalCard?.classList.toggle("is-portrait", isPortraitLayout);

    const pad = 10;
    const maxW = isPortraitLayout
      ? Math.max(220, Math.min(440, Math.round(window.innerWidth * 0.48) - pad * 2))
      : Math.max(
          220,
          Math.min(740, Math.round(window.innerWidth * 0.94) - (window.innerWidth > 560 ? 88 : 56))
        );
    const maxH = isPortraitLayout
      ? Math.max(280, Math.min(620, Math.round(window.innerHeight * 0.72) - pad * 2))
      : Math.max(220, Math.min(500, Math.round(window.innerHeight * 0.52) - pad * 2));
    const fitScale = Math.min(maxW / tw, maxH / th, 2);
    const imgW = Math.max(120, Math.round(tw * fitScale));
    const imgH = Math.max(120, Math.round(th * fitScale));
    this.lastStageMetrics = { imgW, imgH, maxW, maxH };
    // Expand the viewport canvas to use all allocated stage space when zoomed in so pan isn't trapped in a narrow box
    const zoomedW = imgW * this.zoom;
    const zoomedH = imgH * this.zoom;
    const mediaW = Math.min(maxW, Math.max(imgW, Math.round(zoomedW)));
    const mediaH = Math.min(maxH, Math.max(imgH, Math.round(zoomedH)));
    const totalW = mediaW + pad * 2;
    const totalH = mediaH + pad * 2;
    const baseDpr = clamp(window.devicePixelRatio || 1, 1, 3);
    const nativeScale = Math.max(tw / imgW, th / imgH, 1);
    let backingScale =
      this.mode === "video"
        ? Math.min(baseDpr, 2)
        : Math.min(3, Math.max(baseDpr, Math.min(nativeScale, this.zoom > 1.15 ? 3 : 2)));
    const maxEdge = Math.max(totalW, totalH) * backingScale;
    if (maxEdge > 2200) {
      backingScale = Math.max(1, 2200 / Math.max(totalW, totalH));
    }
    const backingW = Math.round(totalW * backingScale);
    const backingH = Math.round(totalH * backingScale);

    if (canvas.width !== backingW || canvas.height !== backingH) {
      canvas.width = backingW;
      canvas.height = backingH;
    }
    if (canvas.style.width !== `${totalW}px` || canvas.style.height !== `${totalH}px`) {
      canvas.style.width = `${totalW}px`;
      canvas.style.height = `${totalH}px`;
    }
    this.lastMediaBox = { pad, w: mediaW, h: mediaH, totalW, totalH };

    const ctx = canvas.getContext("2d");
    ctx.setTransform(backingScale, 0, 0, backingScale, 0, 0);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.clearRect(0, 0, totalW, totalH);

    const { vx, vy, vw, vh } = this.getViewportRect();
    ctx.save();
    ctx.beginPath();
    ctx.rect(pad, pad, mediaW, mediaH);
    ctx.clip();
    ctx.translate(pad - vx * zoomedW, pad - vy * zoomedH);
    ctx.scale(this.zoom, this.zoom);
    this.drawMediaAndStrokes(ctx, imgW, imgH, backingScale);
    ctx.restore();

    const hasCropRegion =
      this.mode !== "avatar" &&
      (this.crop.x > 0.002 || this.crop.y > 0.002 || this.crop.w < 0.998 || this.crop.h < 0.998);

    // Draw crop overlay & handles only while Crop tool is active; keep subtle crop tint while marking up so dimensions match
    const cx = pad + ((this.crop.x - vx) / vw) * mediaW;
    const cy = pad + ((this.crop.y - vy) / vh) * mediaH;
    const crw = (this.crop.w / vw) * mediaW;
    const crh = (this.crop.h / vh) * mediaH;

    if (this.tool !== "crop") {
      if (hasCropRegion) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(pad, pad, mediaW, mediaH);
        ctx.clip();
        ctx.fillStyle = "rgba(0, 0, 0, 0.34)";
        ctx.beginPath();
        ctx.rect(pad, pad, mediaW, mediaH);
        ctx.rect(cx + crw, cy, -crw, crh);
        ctx.fill("evenodd");
        ctx.strokeStyle = "rgba(255, 255, 255, 0.55)";
        ctx.lineWidth = 1.25;
        ctx.setLineDash([5, 4]);
        ctx.strokeRect(cx, cy, crw, crh);
        ctx.restore();
      }
      return;
    }

    ctx.save();
    ctx.beginPath();
    ctx.rect(pad, pad, mediaW, mediaH);
    ctx.clip();
    ctx.fillStyle = "rgba(0, 0, 0, 0.45)";
    ctx.beginPath();
    ctx.rect(pad, pad, mediaW, mediaH);
    if (this.mode === "avatar") {
      ctx.ellipse(cx + crw / 2, cy + crh / 2, crw / 2, crh / 2, 0, 0, Math.PI * 2, true);
    } else {
      ctx.rect(cx + crw, cy, -crw, crh);
    }
    ctx.fill("evenodd");

    // Subtle rule-of-thirds guides
    if (this.mode !== "avatar" && crw >= 48 && crh >= 48) {
      ctx.strokeStyle = "rgba(255, 255, 255, 0.25)";
      ctx.lineWidth = 1;
      for (const frac of [1 / 3, 2 / 3]) {
        const gx = cx + crw * frac;
        const gy = cy + crh * frac;
        ctx.beginPath();
        ctx.moveTo(gx, cy);
        ctx.lineTo(gx, cy + crh);
        ctx.moveTo(cx, gy);
        ctx.lineTo(cx + crw, gy);
        ctx.stroke();
      }
    }

    // Keep crop outline strictly inside the visible zoomed media frame
    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = 2;
    if (this.mode === "avatar") {
      ctx.beginPath();
      ctx.ellipse(cx + crw / 2, cy + crh / 2, crw / 2, crh / 2, 0, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.strokeRect(cx, cy, crw, crh);
    ctx.restore();

    // Clip handles cleanly to the media frame + tiny border margin so zoomed handles never overflow the stage
    ctx.save();
    ctx.beginPath();
    ctx.rect(pad - 6, pad - 6, mediaW + 12, mediaH + 12);
    ctx.clip();

    const drawHandle = (hx, hy, rw, rh) => {
      if (hx < pad - 6 || hx > pad + mediaW + 6 || hy < pad - 6 || hy > pad + mediaH + 6) return;
      ctx.fillStyle = "#10b981";
      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      if (ctx.roundRect) {
        ctx.roundRect(hx - rw / 2, hy - rh / 2, rw, rh, 3);
      } else {
        ctx.rect(hx - rw / 2, hy - rh / 2, rw, rh);
      }
      ctx.fill();
      ctx.stroke();
    };

    // 4 Corner handles
    const cs = 11;
    for (const [hx, hy] of [
      [cx, cy],
      [cx + crw, cy],
      [cx, cy + crh],
      [cx + crw, cy + crh],
    ]) {
      drawHandle(hx, hy, cs, cs);
    }

    // 4 Edge midpoint pills (skip on tiny boxes so corners don't overlap)
    if (crw >= 54) {
      drawHandle(cx + crw / 2, cy, 18, 7);
      drawHandle(cx + crw / 2, cy + crh, 18, 7);
    }
    if (crh >= 54) {
      drawHandle(cx, cy + crh / 2, 7, 18);
      drawHandle(cx + crw, cy + crh / 2, 7, 18);
    }
    ctx.restore();
  }

  getCanvasNormalizedPoint(e) {
    const { fx, fy } = this.getMediaClientFraction(e.clientX, e.clientY);
    const { vx, vy, vw, vh } = this.getViewportRect();
    return {
      nx: clamp(vx + fx * vw, 0, 1),
      ny: clamp(vy + fy * vh, 0, 1),
    };
  }

  hitTestCropHandle(nx, ny) {
    const { vw, vh } = this.getViewportRect();
    const wPx = Math.max(1, this.lastMediaBox.w || this.dom.canvas.clientWidth);
    const hPx = Math.max(1, this.lastMediaBox.h || this.dom.canvas.clientHeight);
    const tolX = (22 / wPx) * vw;
    const tolY = (22 / hPx) * vh;
    const { x, y, w, h } = this.crop;
    const nearL = Math.abs(nx - x) < tolX;
    const nearR = Math.abs(nx - (x + w)) < tolX;
    const nearT = Math.abs(ny - y) < tolY;
    const nearB = Math.abs(ny - (y + h)) < tolY;
    const inX = nx >= x - tolX && nx <= x + w + tolX;
    const inY = ny >= y - tolY && ny <= y + h + tolY;

    if (nearL && nearT) return "nw";
    if (nearR && nearT) return "ne";
    if (nearL && nearB) return "sw";
    if (nearR && nearB) return "se";
    if (nearT && inX) return "n";
    if (nearB && inX) return "s";
    if (nearL && inY) return "w";
    if (nearR && inY) return "e";
    if (nx >= x && nx <= x + w && ny >= y && ny <= y + h) return "move";
    return null;
  }

  startPinchIfTwoPointers() {
    if (this.pointers.size < 2) return;
    const pts = Array.from(this.pointers.values());
    const dx = pts[1].x - pts[0].x;
    const dy = pts[1].y - pts[0].y;
    const midX = (pts[0].x + pts[1].x) / 2;
    const midY = (pts[0].y + pts[1].y) / 2;
    const { fx, fy } = this.getMediaClientFraction(midX, midY);
    const vp = this.getViewportRect();

    this.activeStroke = null;
    this.dragMode = null;
    this.panDrag = null;
    this.pinchState = {
      dist: Math.max(12, Math.hypot(dx, dy)),
      zoom: this.zoom,
      anchorX: vp.vx + fx * vp.vw,
      anchorY: vp.vy + fy * vp.vh,
    };
  }

  onPointerDown(e) {
    if (!this.isOpen || this.isExporting) return;
    this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (this.pointers.size === 2) {
      this.startPinchIfTwoPointers();
      return;
    }

    if (this.pointers.size > 2) return;

    const { nx, ny } = this.getCanvasNormalizedPoint(e);
    const hit = this.hitTestCropHandle(nx, ny);
    const fullCrop = this.crop.w >= 0.995 && this.crop.h >= 0.995;
    const wantsPan =
      this.tool === "pan" ||
      e.button === 1 ||
      (this.tool === "crop" && this.zoom > 1.01 && (!hit || (hit === "move" && fullCrop)));

    if (wantsPan && this.zoom > 1.01) {
      this.dom.canvas.setPointerCapture?.(e.pointerId);
      this.dom.canvas.classList.add("is-panning");
      this.panDrag = {
        startX: e.clientX,
        startY: e.clientY,
        panStart: { ...this.pan },
      };
      return;
    }

    if (this.tool === "draw") {
      this.dom.canvas.setPointerCapture?.(e.pointerId);
      if (this.eraserMode === "line") {
        this.activeLineErase = true;
        this.pendingLineUndo = this.strokes.slice();
        this.lineEraseChanged = this.eraseLinesAt(nx, ny);
        if (this.lineEraseChanged) {
          this.drawFrame();
        }
        return;
      }
      this.undoStack.push(this.strokes.slice());
      const uv = this.displayToSourceUV(nx, ny);
      this.activeStroke =
        this.eraserMode === "part"
          ? { mode: "erase", widthNorm: this.penWidth, points: [uv] }
          : { mode: "draw", color: this.penColor, widthNorm: this.penWidth, points: [uv] };
      this.drawFrame();
      return;
    }

    if (this.tool === "crop" && hit) {
      this.dom.canvas.setPointerCapture?.(e.pointerId);
      this.dragMode = hit;
      this.dragStart = { nx, ny };
      this.cropStart = { ...this.crop };
    }
  }

  onPointerMove(e) {
    if (!this.isOpen || this.isExporting) return;
    if (this.pointers.has(e.pointerId)) {
      this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    }

    if (this.pointers.size >= 2 && this.pinchState) {
      const pts = Array.from(this.pointers.values());
      const dist = Math.max(12, Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y));
      const midX = (pts[0].x + pts[1].x) / 2;
      const midY = (pts[0].y + pts[1].y) / 2;
      const targetZoom = clamp(this.pinchState.zoom * (dist / this.pinchState.dist), MIN_ZOOM, MAX_ZOOM);

      const { fx, fy } = this.getMediaClientFraction(midX, midY);

      this.zoom = targetZoom;
      if (this.zoom <= 1.01) {
        this.zoom = MIN_ZOOM;
        this.pan = { x: 0.5, y: 0.5 };
      } else {
        const { vw, vh } = this.getViewportSizeNorm();
        const vx = this.pinchState.anchorX - fx * vw;
        const vy = this.pinchState.anchorY - fy * vh;
        this.pan = { x: vx + vw / 2, y: vy + vh / 2 };
        this.clampPan();
      }
      this.syncZoomControls();
      this.drawFrame();
      return;
    }

    if (this.panDrag) {
      const rect = this.dom.canvas.getBoundingClientRect();
      const { w, h, totalW, totalH } = this.lastMediaBox;
      const scaleX = totalW > 0 ? rect.width / totalW : 1;
      const scaleY = totalH > 0 ? rect.height / totalH : 1;
      const mediaClientW = Math.max(1, w * scaleX);
      const mediaClientH = Math.max(1, h * scaleY);
      const { vw, vh } = this.getViewportRect();
      const dx = ((e.clientX - this.panDrag.startX) / mediaClientW) * vw;
      const dy = ((e.clientY - this.panDrag.startY) / mediaClientH) * vh;
      this.pan = {
        x: this.panDrag.panStart.x - dx,
        y: this.panDrag.panStart.y - dy,
      };
      this.clampPan();
      this.drawFrame();
      return;
    }

    const { nx, ny } = this.getCanvasNormalizedPoint(e);

    if (this.tool === "draw" && this.activeLineErase) {
      if (this.eraseLinesAt(nx, ny)) {
        this.lineEraseChanged = true;
        this.drawFrame();
      }
      return;
    }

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
      if (this.dragMode === "n" || this.dragMode === "s") {
        const desiredW = (h * th * targetRatio) / tw;
        if (x + desiredW <= 1 && desiredW >= minSize) {
          w = desiredW;
        } else {
          w = Math.min(w, 1 - x);
          h = clamp((w * tw) / targetRatio / th, minSize, 1 - y);
          w = (h * th * targetRatio) / tw;
        }
      } else {
        const desiredH = (w * tw) / targetRatio / th;
        if (y + desiredH <= 1 && desiredH >= minSize) {
          h = desiredH;
        } else {
          h = Math.min(h, 1 - y);
          w = clamp((h * th * targetRatio) / tw, minSize, 1 - x);
          if (this.dragMode.includes("w")) {
            const right = this.cropStart.x + this.cropStart.w;
            x = clamp(right - w, 0, Math.max(0, 1 - minSize));
          }
          h = (w * tw) / targetRatio / th;
        }
      }
    }

    this.crop = { x, y, w, h };
    this.drawFrame();
  }

  onPointerUp(e) {
    if (e) {
      this.pointers.delete(e.pointerId);
    }
    if (this.pointers.size < 2) {
      this.pinchState = null;
    }
    this.dom.canvas?.classList.remove("is-panning");
    this.panDrag = null;
    const hadCropDrag = Boolean(this.dragMode);
    if (this.activeLineErase) {
      if (this.lineEraseChanged && this.pendingLineUndo) {
        this.undoStack.push(this.pendingLineUndo);
      }
      this.activeLineErase = false;
      this.pendingLineUndo = null;
      this.lineEraseChanged = false;
      this.syncToolbar();
      this.drawFrame();
    }
    if (this.activeStroke) {
      this.strokes.push(this.activeStroke);
      this.activeStroke = null;
      this.syncToolbar();
      this.drawFrame();
    }
    this.dragMode = null;
    this.dragStart = null;
    this.cropStart = null;
    if (hadCropDrag) {
      this.syncToolbar();
    }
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
      this.strokes.some((s) => s.mode !== "erase") ||
      !fullCrop ||
      trimmed
    );
  }

  distToSegment(px, py, ax, ay, bx, by) {
    const dx = bx - ax;
    const dy = by - ay;
    const lenSq = dx * dx + dy * dy;
    if (lenSq < 1e-6) return Math.hypot(px - ax, py - ay);
    const t = clamp(((px - ax) * dx + (py - ay) * dy) / lenSq, 0, 1);
    return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
  }

  eraseLinesAt(nx, ny) {
    const w = Math.max(1, this.lastMediaBox.w || 320);
    const h = Math.max(1, this.lastMediaBox.h || 240);
    const px = nx * w;
    const py = ny * h;
    const eraserRadius = Math.max(6, (this.penWidth * Math.min(w, h)) / 2);
    const beforeLen = this.strokes.length;
    this.strokes = this.strokes.filter((s) => {
      if (s.mode === "erase" || !s.points.length) return true;
      const strokeRadius = Math.max(1, (s.widthNorm * Math.min(w, h)) / 2);
      const hitDist = eraserRadius + strokeRadius;
      if (s.points.length === 1) {
        const d = this.sourceUVToDisplay(s.points[0].u, s.points[0].v);
        return Math.hypot(px - d.nx * w, py - d.ny * h) > hitDist;
      }
      for (let i = 0; i < s.points.length - 1; i += 1) {
        const p1 = this.sourceUVToDisplay(s.points[i].u, s.points[i].v);
        const p2 = this.sourceUVToDisplay(s.points[i + 1].u, s.points[i + 1].v);
        if (this.distToSegment(px, py, p1.nx * w, p1.ny * h, p2.nx * w, p2.ny * h) <= hitDist) {
          return false;
        }
      }
      return true;
    });
    return this.strokes.length !== beforeLen;
  }

  clearLowPreview() {
    this.lowPreviewGen += 1;
    if (this.lowPreviewTimer) {
      clearTimeout(this.lowPreviewTimer);
      this.lowPreviewTimer = null;
    }
    if (this.lowPreviewUrl) {
      URL.revokeObjectURL(this.lowPreviewUrl);
      this.lowPreviewUrl = null;
    }
    this.lowPreviewImg = null;
  }

  refreshLowPreview() {
    this.clearLowPreview();
    const fmt = (bytes) =>
      bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
    if (this.mode !== "image" || !this.sourceImg || !this.file) {
      if (!this.isExporting) this.dom.exportStatus?.classList.add("hidden");
      if (this.isOpen) this.drawFrame();
      return;
    }
    if (this.quality === "original") {
      if (this.dom.exportStatus && !this.isExporting) {
        this.dom.exportStatus.textContent = `Original: ${fmt(this.file.size)}`;
        this.dom.exportStatus.classList.remove("hidden");
      }
      if (this.isOpen) this.drawFrame();
      return;
    }
    const preset = QUALITY_PRESETS[this.quality] || QUALITY_PRESETS.medium;
    const activeQualityKey = this.quality;
    const gen = this.lowPreviewGen;
    const origBytes = this.file.size;
    if (this.dom.exportStatus) {
      this.dom.exportStatus.textContent = `Generating ${preset.label.toLowerCase()}-quality preview…`;
      this.dom.exportStatus.classList.remove("hidden");
    }
    this.lowPreviewTimer = setTimeout(async () => {
      this.lowPreviewTimer = null;
      if (!this.isOpen || gen !== this.lowPreviewGen || !this.sourceImg) return;
      let pendingUrl = null;
      try {
        const sw = this.sourceImg.naturalWidth || this.sourceImg.width || 1;
        const sh = this.sourceImg.naturalHeight || this.sourceImg.height || 1;
        const scale = Math.min(1, preset.maxDim / Math.max(sw, sh));
        const c = document.createElement("canvas");
        c.width = Math.max(1, Math.round(sw * scale));
        c.height = Math.max(1, Math.round(sh * scale));
        c.getContext("2d").drawImage(this.sourceImg, 0, 0, c.width, c.height);
        let blob = await new Promise((res) => c.toBlob(res, "image/webp", preset.q));
        if (!blob) blob = await new Promise((res) => c.toBlob(res, "image/jpeg", preset.q));
        if (!blob || !this.isOpen || gen !== this.lowPreviewGen) return;
        const url = URL.createObjectURL(blob);
        pendingUrl = url;
        const img = new Image();
        img.src = url;
        await new Promise((resolve, reject) => {
          img.onload = resolve;
          img.onerror = reject;
        });
        if (!this.isOpen || gen !== this.lowPreviewGen) {
          URL.revokeObjectURL(url);
          pendingUrl = null;
          return;
        }
        pendingUrl = null;
        this.lowPreviewUrl = url;
        this.lowPreviewImg = img;
        if (this.dom.exportStatus && !this.isExporting) {
          if (blob.size < origBytes) {
            this.dom.exportStatus.textContent = `${preset.label}: ${fmt(origBytes)} → ~${fmt(blob.size)}`;
          } else {
            this.dom.exportStatus.textContent = `${preset.label}: already compact (${fmt(origBytes)}) — keeps original`;
          }
          this.dom.exportStatus.classList.remove("hidden");
        }
        this.drawFrame();
      } catch {
        if (pendingUrl) {
          URL.revokeObjectURL(pendingUrl);
          pendingUrl = null;
        }
        if (this.dom.exportStatus && !this.isExporting) {
          this.dom.exportStatus.textContent = `${preset.label} quality (${preset.maxDim}px · q${Math.round(preset.q * 100)})`;
        }
      }
      if (this.quality !== activeQualityKey) this.clearLowPreview();
    }, 50);
  }

  shouldShowLowQualityToggle() {
    if (this.mode !== "image" || !this.file) return false;
    const type = String(this.file.type || "").toLowerCase();
    // Skip animated GIFs and vector SVGs where canvas re-encoding breaks or inflates the file
    if (type === "image/gif" || type === "image/svg+xml") return false;
    if (this.quality !== "original") return true;
    const { tw, th } = this.getTransformedSize();
    const cropW = Math.round(this.crop.w * tw);
    const cropH = Math.round(this.crop.h * th);
    return this.file.size > 100_000 || Math.max(cropW, cropH) > 960;
  }

  exportCroppedImageCanvas(maxDim = 1400) {
    const { tw, th } = this.getTransformedSize();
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
    const outCtx = out.getContext("2d");
    outCtx.imageSmoothingEnabled = true;
    outCtx.imageSmoothingQuality = "high";
    const scaleX = outW / sw;
    const scaleY = outH / sh;
    outCtx.save();
    outCtx.translate(-sx * scaleX, -sy * scaleY);
    this.drawMediaAndStrokes(outCtx, tw * scaleX, th * scaleY, 1, true);
    outCtx.restore();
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
    const scaleX = outW / sw;
    const scaleY = outH / sh;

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

    const mimeCandidates = [
      "video/webm;codecs=vp9",
      "video/webm;codecs=vp8",
      "video/webm",
      "video/mp4",
    ];
    const supportedMime = mimeCandidates.find((m) => MediaRecorder.isTypeSupported?.(m)) || "";
    const recorderOpts = supportedMime
      ? { mimeType: supportedMime, videoBitsPerSecond: 2_200_000 }
      : { videoBitsPerSecond: 2_200_000 };
    const recorder = new MediaRecorder(videoStream, recorderOpts);
    this.activeRecorder = recorder;
    const finalMime = recorder.mimeType || supportedMime || "video/webm";
    const ext = finalMime.includes("mp4") ? "mp4" : "webm";
    const chunks = [];
    recorder.ondataavailable = (e) => {
      if (e.data.size > 0) chunks.push(e.data);
    };

    const stopTracks = () => {
      try {
        videoStream.getTracks().forEach((t) => t.stop());
      } catch {}
    };

    const donePromise = new Promise((resolve, reject) => {
      recorder.onstop = () => {
        stopTracks();
        this.activeRecorder = null;
        if (!this.isOpen) {
          reject(new Error("Video export cancelled."));
          return;
        }
        const blob = new Blob(chunks, { type: finalMime });
        const baseName = (this.file?.name || "video").replace(/\.[^.]+$/, "");
        resolve(new File([blob], `${baseName}-edited.${ext}`, { type: finalMime }));
      };
      recorder.onerror = (e) => {
        stopTracks();
        this.activeRecorder = null;
        reject(e.error || new Error("Video export failed."));
      };
    });

    try {
      const vid = this.sourceVideo;
      if (!vid) throw new Error("Video export cancelled.");
      vid.pause();
      if (Math.abs(vid.currentTime - this.trimStart) > 0.03) {
        await new Promise((resolve) => {
          const onSeek = () => {
            vid.removeEventListener("seeked", onSeek);
            resolve();
          };
          vid.addEventListener("seeked", onSeek, { once: true });
          vid.currentTime = this.trimStart;
          setTimeout(onSeek, 600);
        });
      }
      if (!this.isOpen || !this.sourceVideo) throw new Error("Video export cancelled.");

      const durationSpan = Math.max(0.2, this.trimEnd - this.trimStart);
      recorder.start(200);
      await this.sourceVideo.play();

      await new Promise((resolve) => {
        const pump = () => {
          this.exportRafId = null;
          if (
            !this.isOpen ||
            !this.sourceVideo ||
            this.sourceVideo.ended ||
            this.sourceVideo.currentTime >= this.trimEnd
          ) {
            this.sourceVideo?.pause();
            resolve();
            return;
          }
          outCtx.clearRect(0, 0, outW, outH);
          outCtx.save();
          outCtx.translate(-sx * scaleX, -sy * scaleY);
          this.drawMediaAndStrokes(outCtx, tw * scaleX, th * scaleY, 1, true);
          outCtx.restore();

          const pct = Math.min(
            99,
            Math.round(((this.sourceVideo.currentTime - this.trimStart) / durationSpan) * 100)
          );
          if (this.dom.exportStatus) {
            this.dom.exportStatus.textContent = `Rendering video… ${pct}%`;
          }
          this.exportRafId = requestAnimationFrame(pump);
        };
        this.exportRafId = requestAnimationFrame(pump);
      });

      if (recorder.state !== "inactive") recorder.stop();
      return await donePromise;
    } catch (err) {
      if (this.exportRafId) {
        cancelAnimationFrame(this.exportRafId);
        this.exportRafId = null;
      }
      if (recorder.state !== "inactive") {
        try { recorder.stop(); } catch {}
      }
      stopTracks();
      this.activeRecorder = null;
      throw err;
    }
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

    if (!this.hasAnyEdits() && !(this.mode === "image" && this.quality !== "original")) {
      this.finishWithOriginal();
      return;
    }

    this.isExporting = true;
    this.dom.applyBtn.disabled = true;
    this.dom.skipBtn.disabled = true;
    if (this.dom.hdBtn) this.dom.hdBtn.disabled = true;
    this.dom.exportStatus.classList.remove("hidden");

    try {
      if (this.mode === "video") {
        this.dom.exportStatus.textContent = "Rendering edited video…";
        const editedFile = await this.exportEditedVideo();
        this.closeWithResult({ kind: "file", file: editedFile });
        return;
      }

      const hasEdits = this.hasAnyEdits();
      const preset = QUALITY_PRESETS[this.quality] || QUALITY_PRESETS.original;
      this.dom.exportStatus.textContent =
        this.quality === "original" ? "Applying edits…" : `Compressing (${preset.label.toLowerCase()})…`;
      const out = this.exportCroppedImageCanvas(preset.maxDim);
      let mime = "image/webp";
      let quality = preset.q;
      if (this.quality === "original") {
        if (this.file.type === "image/png") {
          mime = "image/png";
          quality = undefined;
        } else if (/^image\/jpe?g$/i.test(this.file.type)) {
          mime = "image/jpeg";
          quality = 0.95;
        }
      }
      let blob = await new Promise((res) => out.toBlob(res, mime, quality));
      if (!blob && mime === "image/webp") {
        mime = "image/jpeg";
        blob = await new Promise((res) => out.toBlob(res, mime, quality));
      }
      if (!blob) {
        throw new Error("Could not export edited image — try Send Original.");
      }
      // If user only requested compression (no edits) and output didn't shrink, send original untouched
      if (!hasEdits && this.quality !== "original" && blob.size >= this.file.size) {
        this.closeWithResult({ kind: "file", file: this.file, quality: this.quality });
        return;
      }
      const ext = mime === "image/png" ? "png" : mime === "image/jpeg" ? "jpg" : "webp";
      const baseName = (this.file.name || "image").replace(/\.[^.]+$/, "");
      const suffix = hasEdits ? "-edited" : `-${this.quality}`;
      const editedFile = new File([blob], `${baseName}${suffix}.${ext}`, { type: mime });
      this.closeWithResult({ kind: "file", file: editedFile, quality: this.quality });
    } catch (err) {
      this.isExporting = false;
      this.dom.applyBtn.disabled = false;
      this.dom.skipBtn.disabled = false;
      if (this.dom.hdBtn) this.dom.hdBtn.disabled = false;
      this.dom.exportStatus.textContent = err instanceof Error ? err.message : "Export failed.";
    }
  }

  finishWithOriginal() {
    if (this.isExporting) return;
    this.closeWithResult({ kind: "file", file: this.file, quality: "original" });
  }

  cancel() {
    this.closeWithResult(null);
  }

  closeWithResult(result) {
    const resolver = this.resolvePromise;
    this.resolvePromise = null;
    this.isOpen = false;
    this.cropMenuOpen = false;
    this.drawMenuOpen = false;
    this.dom.modalCard?.classList.remove("is-portrait");
    this.dom.modal.classList.add("hidden");
    this.cleanupMedia();
    if (resolver) resolver(result);
  }

  cleanupMedia() {
    this.clearLowPreview();
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (this.exportRafId) {
      cancelAnimationFrame(this.exportRafId);
      this.exportRafId = null;
    }
    if (this.activeRecorder && this.activeRecorder.state !== "inactive") {
      try { this.activeRecorder.stop(); } catch {}
    }
    this.activeRecorder = null;
    if (this.sourceVideo) {
      this.sourceVideo.pause();
      this.sourceVideo.removeAttribute("src");
      this.sourceVideo.load();
      this.sourceVideo = null;
    }
    this.sourceImg = null;
    this.file = null;
    this.strokes = [];
    this.undoStack = [];
    this.activeStroke = null;
    if (this.inkCanvas) {
      this.inkCanvas.width = 0;
      this.inkCanvas.height = 0;
    }
    if (this.objectUrl) {
      URL.revokeObjectURL(this.objectUrl);
      this.objectUrl = null;
    }
  }
}
