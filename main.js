'use strict';

document.addEventListener('DOMContentLoaded', () => {
  const snapshotButton = document.querySelector('button#snapshot');
  const filterSelect = document.querySelector('select#filter');

  const grainContainer = document.getElementById('grainContainer');
  const grainInput = document.getElementById('grain');
  const grainValue = document.getElementById('grainValue');

  const video = window.video = document.querySelector('video');
  const snapshotCanvas = window.canvas = document.querySelector('canvas');
  const snapCtx = snapshotCanvas.getContext('2d', { willReadFrequently: true });

  // Snapshot (right) canvas size
  snapshotCanvas.width = 480;
  snapshotCanvas.height = 360;

  // ---------------------
  // Live Canny canvas (left, replaces <video> when canny selected)
  // ---------------------
  const liveCannyCanvas = document.createElement('canvas');
  liveCannyCanvas.width = 480;
  liveCannyCanvas.height = 360;
  liveCannyCanvas.setAttribute('aria-label', 'Live canny preview');
  const liveCtx = liveCannyCanvas.getContext('2d', { willReadFrequently: true });

  // Insert live canny canvas in the same spot as the video (left column)
  video.parentElement?.insertBefore(liveCannyCanvas, video);

  // Offscreen buffer for grabbing frames from video
  const grabCanvas = document.createElement('canvas');
  grabCanvas.width = 480;
  grabCanvas.height = 360;
  const grabCtx = grabCanvas.getContext('2d', { willReadFrequently: true });

  // ---------------------
  // Snapshot button (right canvas updates ONLY here)
  // ---------------------
  snapshotButton.addEventListener('click', () => {
    const mode = filterSelect.value;

    if (mode !== 'canny') {
      // CSS filter snapshot
      snapshotCanvas.className = mode;
      snapCtx.drawImage(video, 0, 0, snapshotCanvas.width, snapshotCanvas.height);
      return;
    }

    // Canny snapshot copies the live canny preview
    snapshotCanvas.className = 'none';
    snapCtx.clearRect(0, 0, snapshotCanvas.width, snapshotCanvas.height);
    snapCtx.drawImage(liveCannyCanvas, 0, 0, snapshotCanvas.width, snapshotCanvas.height);
  });

  // ---------------------
  // UI events
  // ---------------------
  filterSelect.addEventListener('change', updateMode);

  if (grainInput && grainValue) {
    const syncGrain = () => (grainValue.textContent = String(grainInput.value));
    grainInput.addEventListener('input', syncGrain);
    syncGrain();
  }

  // ---------------------
  // Camera init
  // ---------------------
  navigator.mediaDevices.getUserMedia({ audio: false, video: true })
    .then((stream) => {
      window.stream = stream;
      video.srcObject = stream;

      video.addEventListener('loadedmetadata', () => {
        updateMode();
      }, { once: true });

      updateMode();
    })
    .catch((error) => {
      console.log('navigator.MediaDevices.getUserMedia error: ', error.message, error.name);
    });

  // =====================
  // Live canny loop (LEFT only)
  // =====================
  let rafId = null;

  function startCannyLoop() {
    if (rafId !== null) return;

    const loop = () => {
      if (filterSelect.value !== 'canny') {
        stopCannyLoop();
        return;
      }

      // Grab current frame
      grabCtx.drawImage(video, 0, 0, grabCanvas.width, grabCanvas.height);
      const img = grabCtx.getImageData(0, 0, grabCanvas.width, grabCanvas.height);

      // Process
      const g = Number(grainInput?.value ?? 35);
      const edged = cannyLike(img, grabCanvas.width, grabCanvas.height, g);

      // Paint ONLY to the live (left) canny canvas
      liveCtx.putImageData(edged, 0, 0);

      rafId = requestAnimationFrame(loop);
    };

    rafId = requestAnimationFrame(loop);
  }

  function stopCannyLoop() {
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
  }

  function show(el) { el.style.display = ''; }
  function hide(el) { el.style.display = 'none'; }

  function updateMode() {
    const mode = filterSelect.value;

    // Grain control only for canny
    if (grainContainer) {
      const on = (mode === 'canny');
      grainContainer.hidden = !on;
      grainContainer.style.display = on ? '' : 'none';
    }

    if (mode === 'canny') {
      // Left: show live canny canvas, hide video
      hide(video);
      show(liveCannyCanvas);

      // Ensure no CSS filter class is applied to canny surfaces
      liveCannyCanvas.className = 'none';

      // IMPORTANT: do NOT change snapshotCanvas here.
      // Snapshot stays whatever the last snapshot was.

      startCannyLoop();
    } else {
      // Left: show video with CSS filter class
      show(video);
      hide(liveCannyCanvas);

      video.className = mode;

      // IMPORTANT: do NOT change snapshotCanvas here either.
      // Snapshot stays whatever the last snapshot was.

      stopCannyLoop();
    }
  }

  // =====================
  // Canny-like edge detection
  // =====================
  let gray = null;
  let blur = null;
  let mag = null;
  let out = null;

  function cannyLike(imageData, w, h, grain01to100) {
    const src = imageData.data;
    const n = w * h;

    if (!gray || gray.length !== n) {
      gray = new Float32Array(n);
      blur = new Float32Array(n);
      mag = new Float32Array(n);
      out = new Uint8ClampedArray(n * 4);
    }

    // 1) grayscale
    for (let i = 0, p = 0; p < n; p++, i += 4) {
      const r = src[i], g = src[i + 1], b = src[i + 2];
      gray[p] = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    }

    // 2) blur (more grain => more smoothing)
    const g = Math.max(0, Math.min(100, grain01to100));
    const radius = Math.round(g / 25); // 0..4
    boxBlur(gray, blur, w, h, radius);

    // 3) Sobel magnitude
    mag.fill(0);
    for (let y = 1; y < h - 1; y++) {
      for (let x = 1; x < w - 1; x++) {
        const i = y * w + x;

        const a00 = blur[(y - 1) * w + (x - 1)];
        const a01 = blur[(y - 1) * w + x];
        const a02 = blur[(y - 1) * w + (x + 1)];
        const a10 = blur[y * w + (x - 1)];
        const a12 = blur[y * w + (x + 1)];
        const a20 = blur[(y + 1) * w + (x - 1)];
        const a21 = blur[(y + 1) * w + x];
        const a22 = blur[(y + 1) * w + (x + 1)];

        const gx = (-1 * a00) + (1 * a02) + (-2 * a10) + (2 * a12) + (-1 * a20) + (1 * a22);
        const gy = (1 * a00) + (2 * a01) + (1 * a02) + (-1 * a20) + (-2 * a21) + (-1 * a22);

        mag[i] = Math.hypot(gx, gy);
      }
    }

    // 4) thresholds (more grain => fewer edges)
    const highT = 60 + g * 1.4; // 60..200
    const lowT = highT * 0.5;

    // 5) black bg
    for (let p = 0, i = 0; p < n; p++, i += 4) {
      out[i] = 0; out[i + 1] = 0; out[i + 2] = 0; out[i + 3] = 255;
    }

    // cheap hysteresis-ish
    for (let y = 1; y < h - 1; y++) {
      for (let x = 1; x < w - 1; x++) {
        const i = y * w + x;
        const m = mag[i];

        if (m >= highT) {
          setWhite(out, i);
        } else if (m >= lowT) {
          const idxs = [
            i - w - 1, i - w, i - w + 1,
            i - 1,             i + 1,
            i + w - 1, i + w, i + w + 1
          ];
          let keep = false;
          for (let k = 0; k < idxs.length; k++) {
            if (mag[idxs[k]] >= highT) { keep = true; break; }
          }
          if (keep) setWhite(out, i);
        }
      }
    }

    return new ImageData(out, w, h);
  }

  function setWhite(rgba, p) {
    const i = p * 4;
    rgba[i] = 255; rgba[i + 1] = 255; rgba[i + 2] = 255; rgba[i + 3] = 255;
  }

  function boxBlur(src, dst, w, h, radius) {
    if (radius <= 0) {
      dst.set(src);
      return;
    }

    const tmp = new Float32Array(w * h);
    const window = radius * 2 + 1;

    // Horizontal
    for (let y = 0; y < h; y++) {
      let sum = 0;
      const row = y * w;

      for (let k = -radius; k <= radius; k++) {
        const x = clamp(k, 0, w - 1);
        sum += src[row + x];
      }
      tmp[row] = sum / window;

      for (let x = 1; x < w; x++) {
        const xAdd = clamp(x + radius, 0, w - 1);
        const xSub = clamp(x - radius - 1, 0, w - 1);
        sum += src[row + xAdd] - src[row + xSub];
        tmp[row + x] = sum / window;
      }
    }

    // Vertical
    for (let x = 0; x < w; x++) {
      let sum = 0;

      for (let k = -radius; k <= radius; k++) {
        const y = clamp(k, 0, h - 1);
        sum += tmp[y * w + x];
      }
      dst[x] = sum / window;

      for (let y = 1; y < h; y++) {
        const yAdd = clamp(y + radius, 0, h - 1);
        const ySub = clamp(y - radius - 1, 0, h - 1);
        sum += tmp[yAdd * w + x] - tmp[ySub * w + x];
        dst[y * w + x] = sum / window;
      }
    }
  }

  function clamp(v, lo, hi) {
    return v < lo ? lo : (v > hi ? hi : v);
  }

  // Initial visibility
  hide(liveCannyCanvas);
});