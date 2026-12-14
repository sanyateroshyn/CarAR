import * as THREE from 'three';

// AR через 8th Wall Engine (безкоштовний бінарник із SLAM, працює на iPhone і Android).
// Рушій сам відкриває камеру, малює відео на своєму <canvas> і рахує позу телефона.
// Ми беремо з нього позу + матрицю проєкції й рендеримо нашу three.js-сцену поверх.
//
// Масштаб 'absolute': одиниці в метрах, ПІДЛОГА — це площина y = 0
// (рушій сам оцінює висоту телефона над підлогою).

const ENGINE_URL = 'https://cdn.jsdelivr.net/npm/@8thwall/engine-binary@1.0.0/dist/xr.js';

// Що знайшли під центром екрана (у порядку пріоритету)
const HIT_INFO = {
  DETECTED_SURFACE: { color: 0x4cff7a, name: 'поверхня знайдена' },  // зелений
  ESTIMATED_SURFACE: { color: 0x4fc3f7, name: 'поверхня (оцінка)' }, // блакитний
  GROUND: { color: 0xffd54f, name: 'підлога (y = 0)' },              // жовтий
  FEATURE_POINT: { color: 0xffffff, name: 'точка' },                 // білий
};

export class EightWallAR {
  constructor({ scene, camera, renderer, onStatus, debugEl }) {
    this.scene = scene;
    this.camera = camera;
    this.renderer = renderer;
    this.onStatus = onStatus;
    this.debugEl = debugEl; // рядок діагностики масштабу (висота, відстань, FOV)

    this.reality = null;     // остання поза з рушія
    this.trackingStatus = 'LIMITED';
    this.trackingReason = '';
    this.hit = null;         // { position, type } — точка спавну
    this.placed = false;
    this.picking = false; // машинка стоїть, але користувач вибирає нове місце
    this.frame = 0;

    this.buildHelpers();
  }

  // ---------- Площина трекінгу (сітка) + точка спавну (кільце) ----------
  buildHelpers() {
    // Сітка 3×3 м, клітинка 10 см. Ставимо на висоту знайденої поверхні під кільцем
    this.grid = new THREE.GridHelper(3, 30, 0xffffff, 0xffffff);
    this.grid.material.transparent = true;
    this.grid.material.opacity = 0.35;
    this.grid.material.depthWrite = false;
    this.grid.visible = false;

    // Кільце + точка в центрі — сюди стане машинка
    this.ringMat = new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide, depthTest: false });
    this.reticle = new THREE.Group();
    this.reticle.add(new THREE.Mesh(new THREE.RingGeometry(0.06, 0.08, 32).rotateX(-Math.PI / 2), this.ringMat));
    this.reticle.add(new THREE.Mesh(new THREE.CircleGeometry(0.012, 16).rotateX(-Math.PI / 2), this.ringMat));
    this.reticle.renderOrder = 10;
    this.reticle.visible = false;

    // Точки трекінгу (worldPoints) — 3D-точки, за які "зачепився" SLAM
    this.maxPoints = 2000;
    const pointsGeo = new THREE.BufferGeometry();
    pointsGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(this.maxPoints * 3), 3));
    pointsGeo.setDrawRange(0, 0);
    this.points = new THREE.Points(
      pointsGeo,
      new THREE.PointsMaterial({ color: 0x66ff88, size: 5, sizeAttenuation: false, depthTest: false })
    );
    this.points.frustumCulled = false;
    this.points.renderOrder = 9;

    // Математична площина підлоги y = 0 — для запасного варіанту, якщо hit-test нічого не дав
    this.groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
    this.ray = new THREE.Ray();
  }

  async start() {
    // iPhone: дозвіл на датчики треба просити ОДРАЗУ після натискання (без await перед цим)
    const motionOk = await requestMotionPermission();

    this.onStatus('Завантаження 8th Wall Engine…');
    const XR8 = await loadEngine();
    if (typeof XR8.loadChunk === 'function') await XR8.loadChunk('slam');
    this.XR8 = XR8;

    // Окреме полотно для відео з камери — під нашим 3D-полотном
    this.canvas = document.createElement('canvas');
    this.canvas.id = 'xr8-canvas';
    document.body.prepend(this.canvas);
    this.resize();
    this.onResize = () => this.resize();
    window.addEventListener('resize', this.onResize);

    XR8.XrController.configure({ scale: 'absolute' }); // реальні метри, підлога y = 0

    XR8.addCameraPipelineModules([
      XR8.GlTextureRenderer.pipelineModule(), // малює відео з камери на canvas
      XR8.XrController.pipelineModule(),      // SLAM / трекінг світу
      this.pipelineModule(),                  // наш модуль: забирає позу
    ]);

    XR8.run({ canvas: this.canvas, allowedDevices: XR8.XrConfig.device().MOBILE });

    this.scene.add(this.grid, this.reticle, this.points);
    this.onStatus(
      motionOk
        ? 'Повільно поводи телефоном — рушій визначає підлогу і масштаб'
        : 'Без дозволу на датчики руху трекінг може не працювати'
    );
  }

  // Наш модуль у конвеєрі рушія
  pipelineModule() {
    // Рушію треба сказати розмір полотна і near/far, інакше матриця проєкції = NaN
    const syncProjection = (width, height) => {
      this.XR8.XrController.updateCameraProjectionMatrix({
        origin: { x: 0, y: 1.5, z: 0 },          // стартова позиція (y ігнорується в absolute)
        facing: { w: 1, x: 0, y: 0, z: 0 },
        cam: {
          pixelRectWidth: width,
          pixelRectHeight: height,
          nearClipPlane: 0.01,
          farClipPlane: 100,
        },
      });
    };

    return {
      name: 'carar',
      onStart: ({ canvasWidth, canvasHeight }) => syncProjection(canvasWidth, canvasHeight),
      onCanvasSizeChange: ({ canvasWidth, canvasHeight }) => syncProjection(canvasWidth, canvasHeight),
      onUpdate: ({ processCpuResult }) => {
        if (processCpuResult.reality) this.reality = processCpuResult.reality;
      },
      onCameraStatusChange: (e) => {
        console.log('[8w] camera', e.status, e.reason || '');
        if (e.status === 'failed') this.onStatus('Камера не відкрилась: ' + (e.reason || 'невідома причина'));
      },
      onException: (err) => {
        console.error(err);
        this.onStatus('Помилка 8th Wall: ' + (err?.message || err));
      },
      listeners: [
        {
          event: 'reality.trackingstatus',
          process: ({ detail }) => {
            this.trackingStatus = detail.status;
            this.trackingReason = detail.reason || '';
          },
        },
      ],
    };
  }

  resize() {
    const dpr = Math.min(window.devicePixelRatio, 2);
    this.canvas.width = window.innerWidth * dpr;
    this.canvas.height = window.innerHeight * dpr;
  }

  // Викликається щокадру з головного циклу
  update() {
    const r = this.reality;
    if (!r) return;

    // 1. Поза і проєкція камери — прямо з рушія
    this.camera.projectionMatrix.fromArray(r.intrinsics);
    this.camera.projectionMatrixInverse.copy(this.camera.projectionMatrix).invert();
    this.camera.quaternion.set(r.rotation.x, r.rotation.y, r.rotation.z, r.rotation.w);
    this.camera.position.set(r.position.x, r.position.y, r.position.z);
    this.camera.updateMatrixWorld();

    // 2. Точки трекінгу
    this.updatePoints(r.worldPoints || []);
    // Коли машинка вже стоїть — мітки не заважають (повертаються, якщо вибираємо нове місце)
    const showMarkers = !this.placed || this.picking;
    this.points.visible = showMarkers;

    // 3. Точка спавну під центром екрана
    this.hit = this.findSpawnPoint();

    if (this.hit) {
      const info = HIT_INFO[this.hit.type];
      this.reticle.position.copy(this.hit.position);
      this.ringMat.color.setHex(info.color);
      this.reticle.visible = showMarkers;

      // Сітка-площина: на висоті точки, "прилипає" до клітинок по 10 см, щоб не дрижала
      this.grid.position.set(
        Math.round(this.hit.position.x * 10) / 10,
        this.hit.position.y,
        Math.round(this.hit.position.z * 10) / 10
      );
      this.grid.material.color.setHex(info.color);
      this.grid.visible = showMarkers && this.hit.type !== 'FEATURE_POINT';
    } else {
      this.reticle.visible = false;
      this.grid.visible = false;
    }

    this.updateStatusText();
    this.updateDebug();
  }

  updatePoints(worldPoints) {
    const attr = this.points.geometry.attributes.position;
    const n = Math.min(worldPoints.length, this.maxPoints);
    for (let i = 0; i < n; i++) {
      const p = worldPoints[i].position;
      attr.setXYZ(i, p.x, p.y, p.z);
    }
    attr.needsUpdate = true;
    this.points.geometry.setDrawRange(0, n);
    this.pointCount = n;
  }

  findSpawnPoint() {
    // а) hit-test рушія з центру екрана (координати 0..1)
    const results = this.XR8.XrController.hitTest(0.5, 0.5, ['DETECTED_SURFACE', 'ESTIMATED_SURFACE', 'FEATURE_POINT']);
    const surface =
      results.find((h) => h.type === 'DETECTED_SURFACE') ||
      results.find((h) => h.type === 'ESTIMATED_SURFACE');
    if (surface) return toHit(surface);

    // б) промінь з камери перетинаємо з підлогою y = 0
    if (this.trackingStatus === 'NORMAL') {
      this.ray.origin.copy(this.camera.position);
      this.ray.direction.set(0, 0, -1).applyQuaternion(this.camera.quaternion);
      const p = new THREE.Vector3();
      if (this.ray.intersectPlane(this.groundPlane, p) && p.distanceTo(this.camera.position) < 5) {
        return { position: p, type: 'GROUND' };
      }
    }

    // в) хоч якась точка
    const point = results.find((h) => h.type === 'FEATURE_POINT');
    return point ? toHit(point) : null;
  }

  updateStatusText() {
    let text;
    if (this.trackingStatus !== 'NORMAL') {
      text = `Трекінг: ${this.trackingStatus}${this.trackingReason ? ' (' + this.trackingReason + ')' : ''} — поводи телефоном`;
    } else if (this.placed && !this.picking) {
      text = 'Керуй джойстиком';
    } else if (this.hit) {
      text = `Кільце: ${HIT_INFO[this.hit.type].name} — натисни "Поставити"`;
    } else {
      text = 'Наведи камеру на підлогу';
    }
    if (!this.placed || this.picking) text += ` · точок: ${this.pointCount || 0}`;
    if (text !== this.lastText) {
      this.lastText = text;
      this.onStatus(text);
    }
  }

  // Перше натискання, коли машинка вже стоїть, — показати мітку (вибір місця),
  // наступне — поставити. Повертає true, якщо після виклику йде вибір місця
  place(car) {
    if (this.placed && !this.picking) {
      this.picking = true;
      return true;
    }
    if (!this.hit) {
      this.onStatus('Точку ще не знайдено — поводи телефоном');
      return this.picking || !this.placed;
    }
    car.position.copy(this.hit.position);
    // Розвертаємо машинку "від нас" — туди, куди дивиться камера
    const dir = new THREE.Vector3(0, 0, -1).applyQuaternion(this.camera.quaternion);
    car.rotation.set(0, Math.atan2(dir.x, dir.z), 0);
    car.speed = 0;
    car.visible = true;
    this.placed = true;
    this.picking = false;
    return false;
  }

  // Діагностика масштабу: в режимі 'absolute' y камери = висота телефона над підлогою, м.
  // Якщо ці числа не збігаються з реальністю — рушій неправильно оцінив масштаб.
  updateDebug() {
    if (!this.debugEl || this.frame++ % 10) return; // оновлюємо ~6 разів на секунду
    const h = this.camera.position.y;
    const d = this.hit ? this.camera.position.distanceTo(this.hit.position) : null;
    const vfov = THREE.MathUtils.radToDeg(2 * Math.atan(1 / this.camera.projectionMatrix.elements[5]));
    this.debugEl.hidden = false;
    this.debugEl.textContent =
      `телефон над підлогою: ${h.toFixed(2)} м · до кільця: ${d ? d.toFixed(2) + ' м' : '—'} · FOV: ${vfov.toFixed(0)}°`;
  }

  stop() {
    if (this.debugEl) this.debugEl.hidden = true;
    if (this.XR8) {
      this.XR8.stop();
      this.XR8.clearCameraPipelineModules();
    }
    window.removeEventListener('resize', this.onResize);
    this.canvas?.remove();
    this.scene.remove(this.grid, this.reticle, this.points);
    this.reality = null;
    this.placed = false;
  }
}

// ---------- Допоміжне ----------

const toHit = (h) => ({ position: new THREE.Vector3(h.position.x, h.position.y, h.position.z), type: h.type });

// Скрипт рушія вантажимо лише коли потрібен (він великий)
function loadEngine() {
  if (window.XR8) return Promise.resolve(window.XR8);
  return new Promise((resolve, reject) => {
    window.addEventListener('xrloaded', () => resolve(window.XR8), { once: true });
    const s = document.createElement('script');
    s.src = ENGINE_URL;
    s.async = true;
    s.crossOrigin = 'anonymous';
    s.dataset.preloadChunks = 'slam';
    s.onerror = () => reject(new Error('Не вдалося завантажити 8th Wall Engine'));
    document.head.appendChild(s);
  });
}

// iOS 13+: один запит відкриває доступ і до руху, і до орієнтації.
// Два запити одночасно iOS відхиляє — тому лише один, і без винятку при відмові.
async function requestMotionPermission() {
  const E = window.DeviceMotionEvent;
  if (!E || typeof E.requestPermission !== 'function') return true; // Android / ПК
  try {
    return (await E.requestPermission()) === 'granted';
  } catch (err) {
    console.warn('Motion permission:', err);
    return false;
  }
}
