'use strict';

document.addEventListener('DOMContentLoaded', () => {
  const snapshotButton = document.querySelector('button#snapshot');
  const filterSelect = document.querySelector('select#filter');

  const grainContainer = document.getElementById('grainContainer');
  const grainInput = document.getElementById('grain');
  const grainValue = document.getElementById('grainValue');

  const video = document.querySelector('video');
  const snapshotCanvas = document.querySelector('canvas');
  const snapCtx = snapshotCanvas.getContext('2d', { willReadFrequently: true });

  // Sizes used everywhere
  const W = 480, H = 360;
  snapshotCanvas.width = W;
  snapshotCanvas.height = H;

  // Detect Edge (Chromium)
  const isEdge = /\sEdg\//.test(navigator.userAgent);

  // ---------------------
  // Live canvas (LEFT) — used for ALL modes (fixes Edge CSS-filter-on-video issues)
  // ---------------------
  const liveCanvas = document.createElement('canvas');
  liveCanvas.width = W;
  liveCanvas.height = H;
  liveCanvas.setAttribute('aria-label', 'Live preview');
  const liveCtx = liveCanvas.getContext('2d', { willReadFrequently: true });

  // Put live canvas where the video is
  video.parentElement?.insertBefore(liveCanvas, video);

  // Hide the <video> (it remains the camera source)
  video.style.display = 'none';

  // Offscreen buffer for canny processing
  const grabCanvas = document.createElement('canvas');
  grabCanvas.width = W;
  grabCanvas.height = H;
  const grabCtx = grabCanvas.getContext('2d', { willReadFrequently: true });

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
  // Snapshot button (RIGHT updates ONLY here)
  // ---------------------
  snapshotButton.addEventListener('click', () => {
    // Snapshot is always the most recent frame from LEFT canvas
    snapshotCanvas.className = 'none'; // canvas is already filtered in pixels
    snapCtx.clearRect(0, 0, W, H);
    snapCtx.drawImage(liveCanvas, 0, 0, W, H);
  });

  // ---------------------
  // Start camera (Edge: explicit play() helps)
  // ---------------------
  startCamera().then(() => {
    updateMode();
    startLoop();
  }).catch((e) => {
    console.log('Camera failed:', e.name, e.message);
  });

  async function startCamera() {
    // Try explicit size first, then fallback
    const tries = [
      { audio: false, video: { width: { ideal: 1280 }, height: { ideal: 720 } } },
      { audio: false, video: true }
    ];

    let lastErr = null;
    for (const constraints of tries) {
      try {
        const stream = await navigator.mediaDevices.getUserMedia(constraints);
        video.srcObject = stream;

        // Important for Edge autoplay
        try { await video.play(); } catch (_) {}

        // Some browsers need metadata to be ready
        await new Promise((res) => {
          if (video.readyState >= 1) return res();
          video.addEventListener('loadedmetadata', res, { once: true });
        });

        return;
      } catch (err) {
        lastErr = err;
      }
    }
    throw lastErr || new Error('Unknown camera error');
  }

  // ---------------------
  // Render loop (LEFT only)
  // ---------------------
  let mode = filterSelect.value;
  let rafId = null;

  // Avoid stacking createImageBitmap promises on Edge
  let bitmapBusy = false;

  function updateMode() {
    mode = filterSelect.value;

    if (grainContainer) {
      const on = (mode === 'canny');
      grainContainer.hidden = !on;
      grainContainer.style.display = on ? '' : 'none';
    }
  }

  function startLoop() {
    if (rafId) return;

    const tick = () => {
      renderLive();
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
  }

  function renderLive() {
    if (video.readyState < 2) {
      // No frame yet
      liveCtx.clearRect(0, 0, W, H);
      return;
    }

    if (mode !== 'canny') {
      // Canvas-native filters (stable in Edge), with an Edge workaround for
      // some GPU/driver issues that show a solid color when drawing video->canvas.
      liveCtx.clearRect(0, 0, W, H);
      liveCtx.filter = cssFilterForMode(mode);

      if (isEdge && 'createImageBitmap' in window) {
        if (bitmapBusy) return; // keep last drawn frame
        bitmapBusy = true;

        createImageBitmap(video)
          .then((bmp) => {
            liveCtx.drawImage(bmp, 0, 0, W, H);
            bmp.close?.();
          })
          .catch(() => {
            // Fallback to direct draw if ImageBitmap fails
            liveCtx.drawImage(video, 0, 0, W, H);
          })
          .finally(() => {
            liveCtx.filter = 'none';
            bitmapBusy = false;
          });

        return;
      }

      liveCtx.drawImage(video, 0, 0, W, H);
      liveCtx.filter = 'none';
      return;
    }

    // Canny: process pixels
    grabCtx.drawImage(video, 0, 0, W, H);
    const img = grabCtx.getImageData(0, 0, W, H);
    const g = Number(grainInput?.value ?? 35);
    const edged = cannyLike(img, W, H, g);

    liveCtx.putImageData(edged, 0, 0);
  }

  function cssFilterForMode(m) {
    switch (m) {
      case 'grayscale': return 'grayscale(1)';
      case 'sepia': return 'sepia(1)';
      case 'invert': return 'invert(1)';
      case 'blur': return 'blur(3px)';
      case 'none':
      default: return 'none';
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

    // 4) thresholds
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
});