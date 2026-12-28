import { VERTEX_SHADER, FRAGMENT_SHADER } from "./shaders.js";

const canvas = document.getElementById("gl-canvas");
const cursorRing = document.getElementById("cursor-ring");
const fpsReadout = document.getElementById("fps-readout");
const engineStats = document.getElementById("engine-stats");
const bootOverlay = document.getElementById("boot-overlay");
const bootMsg = document.getElementById("boot-msg");
const studioPanel = document.getElementById("studio-panel");

const btnRecord = document.getElementById("btn-record");
const recLabel = document.getElementById("rec-label");
const mp4Modal = document.getElementById("mp4-modal");
const mp4Video = document.getElementById("mp4-video");
const mp4Meta = document.getElementById("mp4-meta");

const PARAMS_LEN = 32;
const REC_META_LEN = 16;
const REC_MAX_FRAMES = 1800;
const REC_BUFFER_BYTES = 64 * 1024 * 1024;

// Cached typed-array views avoid per-frame GC churn; refreshed automatically on memory.grow
let cachedBuf = null;
let cachedParamsView = null;
let cachedRgbaView = null;
let cachedMetaView = null;
let cachedRecFrameView = null;

const state = {
  wasm: null,
  gridW: 320,
  gridH: 192,
  statePtr: 0,
  stateLen: 0,
  paramsPtr: 0,
  rgbaPtr: 0,
  metaPtr: 0,
  paused: false,
  paletteId: 0,
  toolMode: 1,
  brushRadius: 0.085,
  gloss: 1.0,
  relief: 1.15,
  mica: 1.0,
  pointerX: 0.5,
  pointerY: 0.35,
  prevX: 0.5,
  prevY: 0.35,
  pointerInside: false,
  pointerDown: false,
  activeMode: 1,
  lastAngle: 0,
  simTime: 0,
  lastFrameMs: performance.now(),
  fpsSmooth: 60,
  stepMsSmooth: 0,
  wasmBytes: 0,
  recording: false,
  recW: 640,
  recH: 368,
  recFps: 60,
  recQp: 20,
  recFrames: 0,
  recStartMs: 0,
  recLastCaptureMs: 0,
  recBufPtr: 0,
  recMetaPtr: 0,
  recSizesPtr: 0,
  recOffsetsPtr: 0,
  recSyncPtr: 0,
  recFramePtr: 0,
  recFrameBytes: 0,
  recBlobUrl: null,
  recBlob: null,
};

function invalidateViews() {
  cachedBuf = null;
  cachedParamsView = null;
  cachedRgbaView = null;
  cachedMetaView = null;
  cachedRecFrameView = null;
}

function ensureViews() {
  const buf = state.wasm.memory.buffer;
  if (buf !== cachedBuf) {
    cachedBuf = buf;
    cachedParamsView = state.paramsPtr ? new Float32Array(buf, state.paramsPtr, PARAMS_LEN) : null;
    cachedRgbaView = state.rgbaPtr ? new Uint8Array(buf, state.rgbaPtr, state.gridW * state.gridH * 4) : null;
    cachedMetaView = state.metaPtr ? new Uint8Array(buf, state.metaPtr, state.gridW * state.gridH * 4) : null;
    cachedRecFrameView = state.recFramePtr ? new Uint8Array(buf, state.recFramePtr, state.recFrameBytes) : null;
  }
}

const captureCanvas = document.createElement("canvas");
const captureCtx = captureCanvas.getContext("2d", { willReadFrequently: true });

const gl = canvas.getContext("webgl2", {
  antialias: false,
  alpha: false,
  depth: false,
  stencil: false,
  preserveDrawingBuffer: true,
  powerPreference: "high-performance",
});

if (!gl) {
  bootMsg.textContent = "WebGL2 is required to render the acrylic waterfall.";
  throw new Error("WebGL2 unavailable");
}

function compileShader(type, src) {
  const sh = gl.createShader(type);
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    const info = gl.getShaderInfoLog(sh);
    gl.deleteShader(sh);
    throw new Error(`Shader compile error: ${info}`);
  }
  return sh;
}

const program = gl.createProgram();
gl.attachShader(program, compileShader(gl.VERTEX_SHADER, VERTEX_SHADER));
gl.attachShader(program, compileShader(gl.FRAGMENT_SHADER, FRAGMENT_SHADER));
gl.linkProgram(program);
if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
  throw new Error(`Program link error: ${gl.getProgramInfoLog(program)}`);
}
gl.useProgram(program);

const vao = gl.createVertexArray();
gl.bindVertexArray(vao);

const uniforms = {
  colorTex: gl.getUniformLocation(program, "uColorTex"),
  metaTex: gl.getUniformLocation(program, "uMetaTex"),
  gridSize: gl.getUniformLocation(program, "uGridSize"),
  resolution: gl.getUniformLocation(program, "uResolution"),
  cursor: gl.getUniformLocation(program, "uCursor"),
  time: gl.getUniformLocation(program, "uTime"),
  gloss: gl.getUniformLocation(program, "uGloss"),
  relief: gl.getUniformLocation(program, "uRelief"),
  mica: gl.getUniformLocation(program, "uMica"),
};

gl.uniform1i(uniforms.colorTex, 0);
gl.uniform1i(uniforms.metaTex, 1);

function createDataTexture(unit, w, h) {
  const tex = gl.createTexture();
  gl.activeTexture(gl.TEXTURE0 + unit);
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
  return tex;
}

let colorTex = null;
let metaTex = null;

function resizeCanvas() {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = Math.max(1, Math.floor(window.innerWidth * dpr));
  const h = Math.max(1, Math.floor(window.innerHeight * dpr));
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
    gl.viewport(0, 0, w, h);
    gl.uniform2f(uniforms.resolution, w, h);
  }
}

window.addEventListener("resize", resizeCanvas);
resizeCanvas();

function freeSimBuffers() {
  const e = state.wasm;
  if (!e) return;
  if (state.statePtr) { e.blood_free(state.statePtr, state.stateLen * 4); state.statePtr = 0; }
  if (state.paramsPtr) { e.blood_free(state.paramsPtr, PARAMS_LEN * 4); state.paramsPtr = 0; }
  if (state.rgbaPtr) { e.blood_free(state.rgbaPtr, state.gridW * state.gridH * 4); state.rgbaPtr = 0; }
  if (state.metaPtr) { e.blood_free(state.metaPtr, state.gridW * state.gridH * 4); state.metaPtr = 0; }
  invalidateViews();
}

function freeRecBuffers() {
  const e = state.wasm;
  if (!e) return;
  if (state.recBufPtr) { e.blood_free(state.recBufPtr, REC_BUFFER_BYTES); state.recBufPtr = 0; }
  if (state.recMetaPtr) { e.blood_free(state.recMetaPtr, REC_META_LEN * 4); state.recMetaPtr = 0; }
  if (state.recSizesPtr) { e.blood_free(state.recSizesPtr, REC_MAX_FRAMES * 4); state.recSizesPtr = 0; }
  if (state.recOffsetsPtr) { e.blood_free(state.recOffsetsPtr, REC_MAX_FRAMES * 4); state.recOffsetsPtr = 0; }
  if (state.recSyncPtr) { e.blood_free(state.recSyncPtr, REC_MAX_FRAMES * 4); state.recSyncPtr = 0; }
  if (state.recFramePtr) { e.blood_free(state.recFramePtr, state.recFrameBytes); state.recFramePtr = 0; state.recFrameBytes = 0; }
  invalidateViews();
}

function allocateGrid(w, h) {
  freeSimBuffers();
  const e = state.wasm;
  state.gridW = w;
  state.gridH = h;
  const n = w * h;
  const nf = e.paint_state_floats(w, h);
  state.stateLen = nf;

  state.statePtr = e.blood_alloc(nf * 4, 16) >>> 0;
  state.paramsPtr = e.blood_alloc(PARAMS_LEN * 4, 16) >>> 0;
  state.rgbaPtr = e.blood_alloc(n * 4, 16) >>> 0;
  state.metaPtr = e.blood_alloc(n * 4, 16) >>> 0;

  if (!state.statePtr || !state.paramsPtr || !state.rgbaPtr || !state.metaPtr) {
    throw new Error("blood_alloc returned null while initializing simulation grid.");
  }

  new Uint8Array(e.memory.buffer, state.statePtr, nf * 4).fill(0);
  new Uint8Array(e.memory.buffer, state.paramsPtr, PARAMS_LEN * 4).fill(0);
  invalidateViews();

  if (colorTex) gl.deleteTexture(colorTex);
  if (metaTex) gl.deleteTexture(metaTex);
  colorTex = createDataTexture(0, w, h);
  metaTex = createDataTexture(1, w, h);
  gl.uniform2f(uniforms.gridSize, w, h);

  syncParamsFromUI();
  e.paint_init(w, h, state.statePtr, state.stateLen, state.paramsPtr, PARAMS_LEN, state.paletteId);
  e.paint_render(
    w, h,
    state.statePtr, state.stateLen,
    state.paramsPtr, PARAMS_LEN,
    state.rgbaPtr, n * 4,
    state.metaPtr, n * 4
  );
  updateStats();
}

function syncParamsFromUI() {
  if (!state.wasm || !state.paramsPtr) return;
  ensureViews();
  const p = cachedParamsView;
  p[1] = parseFloat(document.getElementById("s-flow").value);
  p[2] = parseFloat(document.getElementById("s-visc").value);
  p[3] = parseFloat(document.getElementById("s-cells").value);
  p[4] = parseFloat(document.getElementById("s-swirl").value);
  p[5] = parseFloat(document.getElementById("s-freq").value);
  p[6] = state.paletteId;
  p[7] = document.getElementById("t-custom").checked ? 1.0 : 0.0;

  const hex = document.getElementById("custom-color").value;
  p[8] = parseInt(hex.slice(1, 3), 16) / 255.0;
  p[9] = parseInt(hex.slice(3, 5), 16) / 255.0;
  p[10] = parseInt(hex.slice(5, 7), 16) / 255.0;
  p[11] = 0.88;
  p[13] = document.getElementById("t-pour").checked ? 1.0 : 0.0;
  if (p[14] <= 0.01) p[14] = 0.88;
}

function updateStats() {
  const kb = (state.wasmBytes / 1024).toFixed(1);
  const mb = ((state.stateLen * 4) / (1024 * 1024)).toFixed(2);
  engineStats.textContent =
    `wasm: ${kb} KB · grid: ${state.gridW}×${state.gridH} · mem: ${mb} MB · step: ${state.stepMsSmooth.toFixed(1)} ms`;
}

function formatTime(sec) {
  const s = Math.max(0, Math.floor(sec));
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

function startRecording() {
  const e = state.wasm;
  if (!e || state.recording) return;

  const [rw, rh] = document.getElementById("sel-rec-res").value.split("x").map((v) => parseInt(v, 10));
  const fps = parseInt(document.getElementById("sel-rec-fps").value, 10);
  const qp = parseInt(document.getElementById("sel-rec-qp").value, 10);
  state.recW = rw;
  state.recH = rh;
  state.recFps = fps;
  state.recQp = qp;
  state.recFrames = 0;

  captureCanvas.width = rw;
  captureCanvas.height = rh;

  freeRecBuffers();
  state.recFrameBytes = rw * rh * 4;
  state.recBufPtr = e.blood_alloc(REC_BUFFER_BYTES, 16) >>> 0;
  state.recMetaPtr = e.blood_alloc(REC_META_LEN * 4, 16) >>> 0;
  state.recSizesPtr = e.blood_alloc(REC_MAX_FRAMES * 4, 16) >>> 0;
  state.recOffsetsPtr = e.blood_alloc(REC_MAX_FRAMES * 4, 16) >>> 0;
  state.recSyncPtr = e.blood_alloc(REC_MAX_FRAMES * 4, 16) >>> 0;
  state.recFramePtr = e.blood_alloc(state.recFrameBytes, 16) >>> 0;
  invalidateViews();

  if (!state.recBufPtr || !state.recMetaPtr || !state.recSizesPtr || !state.recOffsetsPtr || !state.recSyncPtr || !state.recFramePtr) {
    freeRecBuffers();
    alert("Could not allocate WASM recording buffer.");
    return;
  }

  new Uint8Array(e.memory.buffer, state.recMetaPtr, REC_META_LEN * 4).fill(0);
  const ok = e.mp4_begin(
    rw, rh, fps, qp, 60, REC_MAX_FRAMES,
    state.recBufPtr, REC_BUFFER_BYTES,
    state.recMetaPtr, REC_META_LEN
  );
  if (!ok) {
    freeRecBuffers();
    alert("Blood H.264 recorder failed to initialize.");
    return;
  }

  state.recording = true;
  state.recStartMs = performance.now();
  state.recLastCaptureMs = 0;
  btnRecord.classList.add("recording");
  recLabel.textContent = "REC 00:00 · 0f";
}

function captureRecFrame(now) {
  const e = state.wasm;
  if (!state.recording || !e) return;

  const interval = 1000 / state.recFps;
  if (state.recLastCaptureMs !== 0 && now - state.recLastCaptureMs < interval * 0.90) {
    return;
  }
  state.recLastCaptureMs = now;

  captureCtx.imageSmoothingEnabled = true;
  captureCtx.imageSmoothingQuality = "high";
  captureCtx.drawImage(canvas, 0, 0, state.recW, state.recH);

  if (state.pointerInside && state.pointerDown) {
    const cx = state.pointerX * state.recW;
    const cy = state.pointerY * state.recH;
    const rad = Math.max(6, state.brushRadius * state.recH * 0.85);
    captureCtx.save();
    captureCtx.strokeStyle = "rgba(255, 255, 255, 0.45)";
    captureCtx.lineWidth = 1.5;
    captureCtx.beginPath();
    captureCtx.arc(cx, cy, rad, 0, Math.PI * 2);
    captureCtx.stroke();
    captureCtx.restore();
  }

  const img = captureCtx.getImageData(0, 0, state.recW, state.recH);
  ensureViews();
  cachedRecFrameView.set(img.data);

  const count = e.mp4_add_frame(
    state.recFramePtr, state.recFrameBytes,
    0,
    state.recBufPtr, REC_BUFFER_BYTES,
    state.recMetaPtr, REC_META_LEN,
    state.recSizesPtr, REC_MAX_FRAMES,
    state.recOffsetsPtr, REC_MAX_FRAMES,
    state.recSyncPtr, REC_MAX_FRAMES
  );

  if (count < 0) {
    stopRecording();
    return;
  }

  state.recFrames = count;
  const elapsedSec = (now - state.recStartMs) / 1000;
  const kb = (e.mp4_bytes_used(state.recMetaPtr, REC_META_LEN) >>> 0) / 1024;
  const sizeStr = kb >= 1024 ? `${(kb / 1024).toFixed(2)} MB` : `${Math.round(kb)} KB`;
  recLabel.textContent = `REC ${formatTime(elapsedSec)} · ${count}f · ${sizeStr}`;
}

function stopRecording() {
  const e = state.wasm;
  if (!state.recording || !e) return;
  state.recording = false;
  btnRecord.classList.remove("recording");
  recLabel.textContent = "Record MP4";

  const totalBytes = e.mp4_finish(
    state.recBufPtr, REC_BUFFER_BYTES,
    state.recMetaPtr, REC_META_LEN,
    state.recSizesPtr, REC_MAX_FRAMES,
    state.recOffsetsPtr, REC_MAX_FRAMES,
    state.recSyncPtr, REC_MAX_FRAMES
  ) >>> 0;

  if (totalBytes <= 64 || state.recFrames === 0) {
    freeRecBuffers();
    return;
  }

  const mp4Copy = new Uint8Array(totalBytes);
  mp4Copy.set(new Uint8Array(e.memory.buffer, state.recBufPtr, totalBytes));
  freeRecBuffers();

  if (state.recBlobUrl) URL.revokeObjectURL(state.recBlobUrl);
  state.recBlob = new Blob([mp4Copy], { type: "video/mp4" });
  state.recBlobUrl = URL.createObjectURL(state.recBlob);

  const durSec = (state.recFrames / state.recFps).toFixed(2);
  const rawBytes = state.recFrames * state.recW * state.recH * 1.5;
  const ratio = (rawBytes / totalBytes).toFixed(1);
  const kb = totalBytes / 1024;
  const sizeStr = kb >= 1024 ? `${(kb / 1024).toFixed(2)} MB` : `${Math.round(kb)} KB`;
  mp4Meta.textContent =
    `BT.709 · QP${state.recQp} · ${state.recW}×${state.recH} · ${state.recFps}fps · ${state.recFrames}f (${durSec}s) · ${sizeStr} (${ratio}×)`;
  mp4Video.src = state.recBlobUrl;
  mp4Video.currentTime = 0;
  mp4Modal.classList.remove("hidden");
  mp4Video.play().catch(() => {});
}

function toggleRecording() {
  if (state.recording) stopRecording();
  else startRecording();
}

function closeMp4Modal() {
  mp4Modal.classList.add("hidden");
  mp4Video.pause();
}

btnRecord.addEventListener("click", toggleRecording);
document.getElementById("btn-mp4-close").addEventListener("click", closeMp4Modal);
document.getElementById("btn-mp4-discard").addEventListener("click", () => {
  closeMp4Modal();
  if (state.recBlobUrl) {
    URL.revokeObjectURL(state.recBlobUrl);
    state.recBlobUrl = null;
    state.recBlob = null;
  }
});
document.getElementById("btn-mp4-download").addEventListener("click", () => {
  if (!state.recBlobUrl) return;
  const a = document.createElement("a");
  a.href = state.recBlobUrl;
  a.download = `acrylic-waterfall-blood264-hq-${Date.now()}.mp4`;
  a.click();
});
mp4Modal.addEventListener("click", (e) => { if (e.target === mp4Modal) closeMp4Modal(); });
mp4Modal.addEventListener("pointerenter", () => { cursorRing.style.opacity = "0"; });

function resolveActiveMode(e) {
  if (e.shiftKey) return 4;
  if (e.altKey) return 2;
  if (e.buttons & 2) return 3;
  if (e.buttons & 4) return 2;
  return state.toolMode;
}

function updateCursorRing(clientX, clientY, mode) {
  const pxSize = Math.max(24, state.brushRadius * window.innerHeight * 2.0);
  cursorRing.style.opacity = state.pointerInside ? "1" : "0";
  cursorRing.style.left = `${clientX}px`;
  cursorRing.style.top = `${clientY}px`;
  cursorRing.className = "";
  if (mode === 4) {
    cursorRing.style.width = `${pxSize * 1.15}px`;
    cursorRing.style.height = `${Math.max(18, pxSize * 0.34)}px`;
    cursorRing.style.transform = `translate(-50%, -50%) rotate(${state.lastAngle}rad)`;
    cursorRing.classList.add("knife");
  } else {
    cursorRing.style.width = `${pxSize}px`;
    cursorRing.style.height = `${pxSize}px`;
    cursorRing.style.transform = "translate(-50%, -50%)";
    if (mode === 3) cursorRing.classList.add("swirl");
    if (mode === 2) cursorRing.classList.add("pour");
  }
}

function sendGesture(mode, x0, y0, x1, y1, radius, strength) {
  const e = state.wasm;
  if (!e || !state.statePtr) return;
  const dx = x1 - x0;
  const dy = y1 - y0;
  const dist = Math.hypot(dx, dy);
  const maxStep = Math.max(0.012, radius * 0.32);
  const steps = Math.min(8, Math.max(1, Math.ceil(dist / maxStep)));
  let px = x0;
  let py = y0;
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const nx = x0 + dx * t;
    const ny = y0 + dy * t;
    e.paint_gesture(
      state.gridW, state.gridH,
      mode,
      px, py, nx, ny,
      radius, strength / Math.sqrt(steps),
      state.statePtr, state.stateLen,
      state.paramsPtr, PARAMS_LEN
    );
    px = nx;
    py = ny;
  }
}

canvas.addEventListener("contextmenu", (e) => e.preventDefault());
studioPanel.addEventListener("wheel", (e) => e.stopPropagation(), { passive: true });
studioPanel.addEventListener("pointerenter", () => { cursorRing.style.opacity = "0"; });

canvas.addEventListener("pointerenter", (e) => {
  state.pointerInside = true;
  state.pointerX = e.clientX / window.innerWidth;
  state.pointerY = e.clientY / window.innerHeight;
  state.prevX = state.pointerX;
  state.prevY = state.pointerY;
});

canvas.addEventListener("pointerleave", () => {
  state.pointerInside = false;
  state.pointerDown = false;
  cursorRing.style.opacity = "0";
});

canvas.addEventListener("pointerdown", (e) => {
  canvas.setPointerCapture(e.pointerId);
  state.pointerInside = true;
  state.pointerDown = true;
  state.activeMode = resolveActiveMode(e);
  const x = e.clientX / window.innerWidth;
  const y = e.clientY / window.innerHeight;
  state.pointerX = x;
  state.pointerY = y;
  state.prevX = x;
  state.prevY = y;
  updateCursorRing(e.clientX, e.clientY, state.activeMode);

  if (state.activeMode === 2) sendGesture(2, x, y, x, y, state.brushRadius * 1.15, 1.35);
  else if (state.activeMode === 3) sendGesture(3, x, y, x, y, state.brushRadius * 1.25, 1.15);
});

canvas.addEventListener("pointermove", (e) => {
  state.pointerInside = true;
  const x = e.clientX / window.innerWidth;
  const y = e.clientY / window.innerHeight;
  const dx = x - state.prevX;
  const dy = y - state.prevY;
  if (dx * dx + dy * dy > 0.00001) state.lastAngle = Math.atan2(dy, dx);
  const mode = state.pointerDown ? resolveActiveMode(e) : 0;
  state.activeMode = mode;

  if (state.pointerDown) {
    const strength = mode === 4 ? 1.25 : mode === 2 ? 1.25 : mode === 3 ? 1.35 : 1.15;
    const rad = mode === 3 ? state.brushRadius * 1.25 : state.brushRadius;
    sendGesture(mode, state.prevX, state.prevY, x, y, rad, strength);
  } else {
    sendGesture(0, state.prevX, state.prevY, x, y, state.brushRadius * 0.78, 0.85);
  }

  state.prevX = x;
  state.prevY = y;
  state.pointerX = x;
  state.pointerY = y;
  updateCursorRing(e.clientX, e.clientY, state.pointerDown ? mode : state.toolMode);
});

window.addEventListener("pointerup", () => { state.pointerDown = false; });

canvas.addEventListener("dblclick", (e) => {
  const x = e.clientX / window.innerWidth;
  const y = e.clientY / window.innerHeight;
  state.wasm?.paint_torch(
    state.gridW, state.gridH,
    x, y, 0.22,
    state.statePtr, state.stateLen,
    state.paramsPtr, PARAMS_LEN
  );
});

canvas.addEventListener("wheel", (e) => {
  e.preventDefault();
  const next = Math.min(0.22, Math.max(0.03, state.brushRadius + (e.deltaY < 0 ? 0.01 : -0.01)));
  state.brushRadius = next;
  const slider = document.getElementById("s-brush");
  slider.value = next.toFixed(3);
  document.getElementById("v-brush").textContent = next.toFixed(3);
  updateCursorRing(e.clientX, e.clientY, state.toolMode);
}, { passive: false });

function bindSlider(id, readoutId, onChange, digits = 2) {
  const el = document.getElementById(id);
  const out = document.getElementById(readoutId);
  const apply = () => {
    const val = parseFloat(el.value);
    out.textContent = val.toFixed(digits);
    onChange(val);
  };
  el.addEventListener("input", apply);
  apply();
}

bindSlider("s-flow", "v-flow", () => syncParamsFromUI(), 2);
bindSlider("s-visc", "v-visc", () => syncParamsFromUI(), 2);
bindSlider("s-cells", "v-cells", () => syncParamsFromUI(), 2);
bindSlider("s-swirl", "v-swirl", () => syncParamsFromUI(), 2);
bindSlider("s-freq", "v-freq", () => syncParamsFromUI(), 2);
bindSlider("s-brush", "v-brush", (v) => { state.brushRadius = v; }, 3);
bindSlider("s-gloss", "v-gloss", (v) => { state.gloss = v; }, 2);
bindSlider("s-relief", "v-relief", (v) => { state.relief = v; }, 2);
bindSlider("s-mica", "v-mica", (v) => { state.mica = v; }, 2);

document.getElementById("t-pour").addEventListener("change", syncParamsFromUI);
document.getElementById("t-custom").addEventListener("change", syncParamsFromUI);
document.getElementById("custom-color").addEventListener("input", () => {
  document.getElementById("t-custom").checked = true;
  selectTool(2);
  syncParamsFromUI();
});

function selectTool(mode) {
  state.toolMode = mode;
  document.querySelectorAll(".tool-btn").forEach((btn) => {
    btn.classList.toggle("active", parseInt(btn.dataset.mode, 10) === mode);
  });
}

document.querySelectorAll(".tool-btn").forEach((btn) => {
  btn.addEventListener("click", () => selectTool(parseInt(btn.dataset.mode, 10)));
});

function selectPalette(pid) {
  state.paletteId = pid;
  document.querySelectorAll(".swatch").forEach((sw) => {
    sw.classList.toggle("active", parseInt(sw.dataset.palette, 10) === pid);
  });
  syncParamsFromUI();
}

document.querySelectorAll(".swatch").forEach((sw) => {
  sw.addEventListener("click", () => selectPalette(parseInt(sw.dataset.palette, 10)));
});

document.getElementById("btn-settings").addEventListener("click", () => studioPanel.classList.toggle("collapsed"));
document.getElementById("btn-close-panel").addEventListener("click", () => studioPanel.classList.add("collapsed"));

function togglePause() {
  state.paused = !state.paused;
  document.getElementById("icon-pause").classList.toggle("hidden", state.paused);
  document.getElementById("icon-play").classList.toggle("hidden", !state.paused);
}

document.getElementById("btn-pause").addEventListener("click", togglePause);

function resetCascade() {
  const e = state.wasm;
  if (!e) return;
  syncParamsFromUI();
  e.paint_init(
    state.gridW, state.gridH,
    state.statePtr, state.stateLen,
    state.paramsPtr, PARAMS_LEN,
    state.paletteId
  );
}

document.getElementById("btn-reset").addEventListener("click", resetCascade);
document.getElementById("btn-torch").addEventListener("click", () => {
  state.wasm?.paint_torch(
    state.gridW, state.gridH,
    0.5, 0.5, 1.5,
    state.statePtr, state.stateLen,
    state.paramsPtr, PARAMS_LEN
  );
});

document.getElementById("btn-snap").addEventListener("click", () => {
  const a = document.createElement("a");
  a.href = canvas.toDataURL("image/png");
  a.download = `acrylic-waterfall-${Date.now()}.png`;
  a.click();
});

document.getElementById("sel-res").addEventListener("change", (ev) => {
  const [w, h] = ev.target.value.split("x").map((v) => parseInt(v, 10));
  allocateGrid(w, h);
});

window.addEventListener("keydown", (e) => {
  if (e.target.tagName === "INPUT" || e.target.tagName === "SELECT") return;
  if (e.code === "Escape") closeMp4Modal();
  else if (e.code === "Space") { e.preventDefault(); togglePause(); }
  else if (e.key === "r" || e.key === "R") resetCascade();
  else if (e.key === "t" || e.key === "T") {
    state.wasm?.paint_torch(
      state.gridW, state.gridH, 0.5, 0.5, 1.5,
      state.statePtr, state.stateLen, state.paramsPtr, PARAMS_LEN
    );
  }
  else if (e.key === "v" || e.key === "V") toggleRecording();
  else if (e.key === "h" || e.key === "H") document.body.classList.toggle("ui-hidden");
  else if (e.key >= "1" && e.key <= "6") selectPalette(parseInt(e.key, 10) - 1);
});

let statTick = 0;

function frame(now) {
  requestAnimationFrame(frame);
  const dtRaw = Math.min(0.05, Math.max(0.001, (now - state.lastFrameMs) / 1000));
  state.lastFrameMs = now;
  state.fpsSmooth = state.fpsSmooth * 0.90 + (1 / dtRaw) * 0.10;

  const e = state.wasm;
  if (!e || !state.statePtr) return;

  if (!state.paused) {
    if (state.pointerDown && (state.activeMode === 2 || state.activeMode === 3)) {
      const strength = state.activeMode === 2 ? 0.65 : 0.72;
      const rad = state.activeMode === 3 ? state.brushRadius * 1.25 : state.brushRadius;
      sendGesture(state.activeMode, state.pointerX, state.pointerY, state.pointerX, state.pointerY, rad, strength);
    }

    const t0 = performance.now();
    e.paint_step(
      state.gridW, state.gridH,
      Math.min(0.033, dtRaw),
      state.statePtr, state.stateLen,
      state.paramsPtr, PARAMS_LEN
    );
    const n = state.gridW * state.gridH;
    e.paint_render(
      state.gridW, state.gridH,
      state.statePtr, state.stateLen,
      state.paramsPtr, PARAMS_LEN,
      state.rgbaPtr, n * 4,
      state.metaPtr, n * 4
    );
    state.stepMsSmooth = state.stepMsSmooth * 0.88 + (performance.now() - t0) * 0.12;
    state.simTime += dtRaw;
  }

  ensureViews();
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, colorTex);
  gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, state.gridW, state.gridH, gl.RGBA, gl.UNSIGNED_BYTE, cachedRgbaView);

  gl.activeTexture(gl.TEXTURE1);
  gl.bindTexture(gl.TEXTURE_2D, metaTex);
  gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, state.gridW, state.gridH, gl.RGBA, gl.UNSIGNED_BYTE, cachedMetaView);

  gl.uniform2f(uniforms.cursor, state.pointerX, state.pointerY);
  gl.uniform1f(uniforms.time, state.simTime);
  gl.uniform1f(uniforms.gloss, state.gloss);
  gl.uniform1f(uniforms.relief, state.relief);
  gl.uniform1f(uniforms.mica, state.mica);

  gl.drawArrays(gl.TRIANGLES, 0, 3);

  if (state.recording) captureRecFrame(now);

  statTick++;
  if (statTick % 12 === 0) {
    fpsReadout.textContent = `${Math.round(state.fpsSmooth)} fps`;
    updateStats();
  }
}

async function boot() {
  try {
    const resp = await fetch("./paint_engine.wasm?v=2", { cache: "no-cache" });
    if (!resp.ok) throw new Error(`Failed to fetch paint_engine.wasm (${resp.status})`);
    const bytes = await resp.arrayBuffer();
    state.wasmBytes = bytes.byteLength;
    const { instance } = await WebAssembly.instantiate(bytes, {});
    state.wasm = instance.exports;
    if (typeof state.wasm.__wasm_call_ctors === "function") state.wasm.__wasm_call_ctors();
    allocateGrid(state.gridW, state.gridH);
    bootOverlay.classList.add("done");
    requestAnimationFrame(frame);
  } catch (err) {
    console.error(err);
    bootMsg.textContent = `Boot error: ${err.message}`;
  }
}

boot();
