// AR через 8th Wall Engine. Рушій відкриває камеру, малює відео на своєму <canvas> під полотном Unity
// і рахує позу телефона. Unity щокадру забирає стан через CarArBridge.jslib → CarAR.write().
// Масштаб 'absolute': одиниці — метри, підлога — y = 0.
(function () {
  const ENGINE_URL = 'https://cdn.jsdelivr.net/npm/@8thwall/engine-binary@1.0.0/dist/xr.js';
  const HIT_TYPES = { DETECTED_SURFACE: 1, ESTIMATED_SURFACE: 2, FEATURE_POINT: 3 };
  const MAX_GAP = 60; // мс: рушій працює через кадр Unity (камера дає 30, екран 60), але не рідше
  const HEADER = 32; // скільки float займає все, крім точок

  let XR8 = null;
  let canvas = null;

  const CarAR = (window.CarAR = {
    running: false,
    reality: null,          // остання поза з рушія
    trackingNormal: false,
    trackingReason: '',
    rendered: false,        // рушій намалював кадр, який ще не зчитано
    frameTime: 0,
    frames: 0,              // оброблено кадрів камери — для діагностики
    onStatus: () => {},     // текст для користувача (задає index.html)
    hitTest: () => XR8.XrController.hitTest(0.5, 0.5, Object.keys(HIT_TYPES)),

    // iPhone: викликати прямо в обробнику дотику, без await перед цим
    async start() {
      const motionOk = await requestMotionPermission();
      this.onStatus('Завантаження 8th Wall Engine…');
      XR8 = await loadEngine();
      if (typeof XR8.loadChunk === 'function') await XR8.loadChunk('slam');

      canvas = document.createElement('canvas');
      canvas.id = 'xr8-canvas';
      document.body.prepend(canvas);
      resize();
      window.addEventListener('resize', resize);

      XR8.XrController.configure({ scale: 'absolute', enableWorldPoints: true });
      XR8.addCameraPipelineModules([
        XR8.GlTextureRenderer.pipelineModule(), // відео з камери
        XR8.XrController.pipelineModule(),      // SLAM
        pipelineModule(),
      ]);
      XR8.run({ canvas, allowedDevices: XR8.XrConfig.device().MOBILE, ownRunLoop: false }); // кадри рушія запускає frame()
      this.running = true;
      this.onStatus(motionOk ? '' : 'Без дозволу на датчики руху трекінг може не працювати');
    },

    // Кадр рушія. Його викликає Unity на початку свого кадру — перед тим, як брати позу й малювати машину.
    // runPostRender зчитує зображення з відеокарти й чекає, поки вона домалює все в черзі. Тому він іде першим,
    // для попереднього кадру: за час між кадрами відеокарта вже звільнилась.
    // Safari не показує, що кадр камери той самий, і рушій обробляв би його двічі — тому стежимо за часом самі.
    frame() {
      if (!XR8.isInitialized()) return;
      const now = performance.now();
      if (this.rendered) {
        XR8.runPostRender();
        this.rendered = false;
        if (now - this.frameTime < MAX_GAP) return;
      }
      this.frameTime = now;
      this.frames++;
      XR8.runPreRender(now);
      XR8.runRender(); // → onRender, якщо рушій готовий
    },

    stop() {
      this.rendered = false;
      this.running = false;
      this.reality = null;
      this.trackingNormal = false;
      window.removeEventListener('resize', resize);
      if (XR8 && canvas) {
        XR8.stop();
        XR8.clearCameraPipelineModules();
      }
      canvas?.remove();
      canvas = null;
    },

    // Розкладка: 0 трекінг, 1 тип влучання, 2–4 позиція камери, 5–8 кватерніон, 9–24 матриця проєкції,
    // 25–27 точка влучання, 28 кількість точок трекінгу, з 32 — точки (x, y, z)
    write(out, wantHit) {
      const r = this.reality;
      if (!r) return 1;
      out[0] = this.trackingNormal ? 1 : 0;
      const p = r.position, q = r.rotation;
      out.set([p.x, p.y, p.z, q.x, q.y, q.z, q.w], 2);
      out.set(r.intrinsics, 9);

      out[1] = out[28] = 0;
      if (!wantHit) return 2;
      const hits = this.hitTest();
      const hit = Object.keys(HIT_TYPES).map((t) => hits.find((h) => h.type === t)).find(Boolean);
      out[1] = hit ? HIT_TYPES[hit.type] : 0;
      if (hit) out.set([hit.position.x, hit.position.y, hit.position.z], 25);

      const points = r.worldPoints || [];
      const n = Math.min(points.length, Math.floor((out.length - HEADER) / 3));
      out[28] = n;
      for (let i = 0; i < n; i++) {
        const w = points[i].position;
        out[HEADER + i * 3] = w.x;
        out[HEADER + i * 3 + 1] = w.y;
        out[HEADER + i * 3 + 2] = w.z;
      }
      return 2;
    },
  });

  function pipelineModule() {
    // Рушію треба сказати розмір полотна, інакше матриця проєкції = NaN
    const syncProjection = ({ canvasWidth, canvasHeight }) =>
      XR8.XrController.updateCameraProjectionMatrix({
        origin: { x: 0, y: 1.5, z: 0 },
        facing: { w: 1, x: 0, y: 0, z: 0 },
        cam: { pixelRectWidth: canvasWidth, pixelRectHeight: canvasHeight, nearClipPlane: 0.01, farClipPlane: 100 },
      });
    return {
      name: 'carar',
      onStart: syncProjection,
      onRender: () => { CarAR.rendered = true; },
      onCanvasSizeChange: syncProjection,
      onUpdate: ({ processCpuResult }) => {
        if (processCpuResult.reality) CarAR.reality = processCpuResult.reality;
      },
      onCameraStatusChange: (e) => {
        if (e.status === 'failed') CarAR.onStatus('Камера не відкрилась: ' + (e.reason || 'невідома причина'));
      },
      onException: (err) => {
        console.error(err);
        // Відмова в дозволі приходить як { type: 'permission', permission: 'camera' | 'devicemotion' | … }
        CarAR.onStatus(err?.type === 'permission'
          ? `Немає дозволу: ${err.permission}. Дозволь доступ і перезавантаж сторінку`
          : 'Помилка 8th Wall: ' + (err?.message || JSON.stringify(err)));
      },
      listeners: [{
        event: 'reality.trackingstatus',
        process: ({ detail }) => { 
          CarAR.trackingNormal = detail.status === 'NORMAL';
          CarAR.trackingReason = detail.status + ' ' + (detail.reason || '');
        },
      }],
    };
  }

  function resize() {
    const dpr = Math.min(window.devicePixelRatio, 2);
    canvas.width = window.innerWidth * dpr;
    canvas.height = window.innerHeight * dpr;
  }

  function loadEngine() {
    if (window.XR8) return Promise.resolve(window.XR8);
    return new Promise((resolve, reject) => {
      window.addEventListener('xrloaded', () => resolve(window.XR8), { once: true });
      const s = document.createElement('script');
      s.src = ENGINE_URL;
      s.async = true;
      s.crossOrigin = 'anonymous';
      s.dataset.preloadChunks = 'slam';
      s.onerror = () => { s.remove(); reject(new Error('Не вдалося завантажити 8th Wall Engine')); };
      document.head.appendChild(s);
    });
  }

  // iOS: один запит відкриває доступ і до руху, і до орієнтації
  async function requestMotionPermission() {
    const E = window.DeviceMotionEvent;
    if (!E || typeof E.requestPermission !== 'function') return true;
    try {
      return (await E.requestPermission()) === 'granted';
    } catch (err) {
      console.warn('Motion permission:', err);
      return false;
    }
  }
})();
