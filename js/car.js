import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { CarLights, LIGHTS_OFF } from './car-lights.js';

// Машинка: GLB-модель (js/models.js) + фізика руху. Поки модель не завантажилась — машинки не видно.
// Розміри в метрах (в AR 1 одиниця = 1 метр).
// Локальні осі машинки: перед = +Z, верх = +Y, ліво = +X.

export const TOY_LENGTH = 0.35; // базова довжина машинки (іграшка ~35 см); setLength() масштабує від неї

const MAX_SPEED = 0.6;                       // м/с
const ACCEL = 1.2;                           // м/с² — як швидко набирає/скидає швидкість
const MAX_STEER = THREE.MathUtils.degToRad(30);
const STEER_SPEED = THREE.MathUtils.degToRad(180); // рад/с — як швидко крутиться кермо

// Двері: кут повного відчинення і швидкість
const DOOR_OPEN_ANGLE = THREE.MathUtils.degToRad(65);
const DOOR_SPEED = THREE.MathUtils.degToRad(110); // рад/с
const TRUNK_OPEN_ANGLE = THREE.MathUtils.degToRad(75); // кришка багажника (петля вгорі)

export class Car extends THREE.Group {
  constructor() {
    super();

    this.speed = 0;      // поточна швидкість, м/с (мінус = назад)
    this.steer = 0;      // поточний кут передніх коліс, рад
    this.lightsMode = LIGHTS_OFF;
    this.groundPool = false; // пляма світла фар на землі (потрібна лише в AR)
    this.doors = [];         // { pivot, axis, angle } — двері (Door_XX) і кришка багажника (Trunk), якщо є в моделі
    this.doorsOpen = false;
    this.doorAngle = 0;      // 0 — зачинені, 1 — відчинені

    // Розмір: уся машина (вигляд + фізика) масштабується від TOY_LENGTH
    this.sizeScale = 1;
    this.realLength = 4.3; // реальна довжина авто, м (береться з моделі після завантаження)

    // Параметри, які потрібні фізиці (переписуються після завантаження моделі)
    this.wheelRadius = 0.04;
    this.wheelBase = 0.2;
    this.wheels = [];
    this.lights = null;
    this.view = null;
    this.prepared = null;  // підготовлена модель, що зараз на сцені (з її тюнінгом)

    this.modelCache = new Map(); // id → Promise підготовленої моделі (щоб перемикання було миттєвим)
    this.loadToken = 0;          // щоб пізнє завантаження не перебило новіший вибір
    this.model = null;

    this.buildShadow(0.24, 0.42);
    this.shadow.visible = false; // тінь з'являється разом з моделлю
  }

  // =====================================================================
  // Вибір моделі: config із js/models.js.
  // Поки нова вантажиться — видно попередню; якщо не завантажилась — вона й лишається, а помилка йде далі
  // =====================================================================
  async setModel(config) {
    const token = ++this.loadToken;
    const prepared = await this.loadModel(config);
    if (token === this.loadToken) this.applyView(prepared); // поки вантажилось, могли вибрати іншу
  }

  // Завантажує модель один раз (повторні виклики, навіть паралельні, отримують той самий Promise)
  loadModel(config, onProgress) {
    let p = this.modelCache.get(config.id);
    if (!p) {
      p = prepareModel(config, onProgress);
      this.modelCache.set(config.id, p);
      p.catch(() => this.modelCache.delete(config.id)); // після збою можна спробувати знову
    }
    return p;
  }

  // Завантажити всі моделі наперед (екран завантаження). onProgress(0..1) — за байтами всіх файлів.
  // Помилки окремих моделей не зупиняють решту: повертає список назв, що не завантажились
  async preload(configs, onProgress) {
    const loaded = configs.map(() => 0);
    const total = configs.map(() => 0);
    const report = () => {
      const t = total.reduce((a, b) => a + b, 0);
      // Поки розміри файлів невідомі — рахуємо по штуках
      const f = total.every((x) => x > 0) ? loaded.reduce((a, b) => a + b, 0) / t : 0;
      onProgress?.(Math.min(1, f));
    };
    const results = await Promise.allSettled(
      configs.map((config, i) =>
        this.loadModel(config, (e) => {
          loaded[i] = e.loaded;
          if (e.total) total[i] = e.total;
          report();
        })
      )
    );
    onProgress?.(1);
    return configs.filter((_, i) => results[i].status === 'rejected').map((c) => c.name);
  }

  // Ставить готовий вигляд: модель, колеса, параметри фізики, світло, тінь
  applyView(v) {
    if (this.view) this.remove(this.view);
    this.prepared = v;
    this.view = v.object;
    this.model = v.object;
    this.add(this.view);
    this.shadow.visible = true;
    for (const w of v.wheels) {
      w.spin.rotation.x = 0;
      w.steerPivot.rotation.y = 0;
    }
    this.wheels = v.wheels;
    this.doors = v.doors || [];
    this.doorsOpen = false;
    this.doorAngle = 0;
    this.applyDoors();
    this.wheelBase = v.wheelBase;
    this.wheelRadius = v.wheelRadius;
    this.realLength = v.realLength;
    this.shadow.scale.set(v.width * 1.1, 1, v.length * 1.05);
    this.installLights(v.lights);
  }

  // =====================================================================
  // Тюнінг (лише моделі з tuning у js/models.js): обвіс, капот, колір.
  // Стан зберігається в самій моделі — при поверненні до машинки тюнінг той самий
  // =====================================================================
  get tuning() {
    return this.prepared?.tuning || null;
  }

  // part — { kit?, hood?, color? }
  setTuning(part) {
    const v = this.prepared;
    if (!v?.tuning) return;
    Object.assign(v.tuning.state, part);
    applyTuning(v);
  }

  // Для налаштування нової моделі: які матеріали в ній є (викликай з консолі: carAR.car.listMaterials())
  listMaterials() {
    const names = new Set();
    this.model?.traverse((o) => { if (o.isMesh) names.add(o.material?.name); });
    return [...names];
  }

  // =====================================================================
  // Світло (див. car-lights.js) і тінь
  // =====================================================================
  installLights(params) {
    if (this.lights) this.remove(this.lights);
    this.lights = new CarLights(params);
    this.lights.setSizeScale(this.sizeScale);
    this.lights.setGroundPool(this.groundPool);
    this.lights.setMode(this.lightsMode);
    this.add(this.lights);
  }

  // Кнопка "Фари": вимк → ближнє → дальнє → вимк. Повертає новий режим
  cycleLights() {
    if (!this.lights) return this.lightsMode; // модель ще вантажиться
    this.lightsMode = this.lights.cycle();
    return this.lightsMode;
  }

  // Двері: відчинити/зачинити всі (плавно, у update). Повертає новий стан
  toggleDoors() {
    if (this.doors.length) this.doorsOpen = !this.doorsOpen;
    return this.doorsOpen;
  }

  get hasDoors() {
    return this.doors.length > 0;
  }

  applyDoors() {
    // Плавний старт і зупинка, як у справжніх дверей
    const t = this.doorAngle;
    const eased = t * t * (3 - 2 * t);
    for (const d of this.doors) d.pivot.rotation[d.axis] = eased * d.angle;
  }

  setGroundPool(enabled) {
    this.groundPool = enabled;
    this.lights?.setGroundPool(enabled);
  }

  // Проста "тінь-пляма" під машинкою — в AR дуже допомагає відчуттю, що вона стоїть на поверхні
  buildShadow(width, length) {
    const geo = new THREE.CircleGeometry(0.5, 32);
    geo.rotateX(-Math.PI / 2);
    const mat = new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.35, depthWrite: false });
    this.shadow = new THREE.Mesh(geo, mat);
    this.shadow.scale.set(width, 1, length);
    this.shadow.position.y = 0.001;
    this.add(this.shadow);
  }

  // Довжина машини в метрах: від іграшки до реального розміру
  setLength(meters) {
    this.sizeScale = meters / TOY_LENGTH;
    this.scale.setScalar(this.sizeScale);
    this.lights?.setSizeScale(this.sizeScale);
  }

  get length() {
    return TOY_LENGTH * this.sizeScale;
  }

  // Розвертає машинку мордою до камери під кутом 45°, морда — у праву частину екрана.
  // Напрям = бісектриса між "до глядача" і "вправо на екрані" (обидва — в площині підлоги)
  faceCamera(camera) {
    const toViewer = new THREE.Vector3(0, 0, 1).applyQuaternion(camera.quaternion).setY(0).normalize();
    const right = new THREE.Vector3(1, 0, 0).applyQuaternion(camera.quaternion).setY(0).normalize();
    const front = toViewer.add(right);
    this.rotation.set(0, Math.atan2(front.x, front.z), 0); // перед машинки = локальна +Z
  }

  // =====================================================================
  // Рух
  // input.throttle: -1..1 (вперед/назад), input.steer: -1..1 (вліво/вправо)
  // =====================================================================
  update(dt, input) {
    if (!this.view) return; // модель ще не завантажилась

    // 1. Плавно наближаємо швидкість до бажаної
    // Більша машина — пропорційно більша швидкість і розгін (щоб "відчуття" було однакове)
    const s = this.sizeScale;
    this.speed = approach(this.speed, input.throttle * MAX_SPEED * s, ACCEL * s * dt);

    // 2. Плавно повертаємо кермо. Вправо = мінус, бо ліво в нас +X
    this.steer = approach(this.steer, -input.steer * MAX_STEER, STEER_SPEED * dt);

    // 3. "Велосипедна" модель: кутова швидкість корпусу = v * tan(кут) / колісна база
    const yawRate = (this.speed * Math.tan(this.steer)) / (this.wheelBase * s);
    this.rotation.y += yawRate * dt;

    // 4. Рухаємось вперед у напрямку, куди дивиться машинка
    const distance = this.speed * dt;
    this.position.x += Math.sin(this.rotation.y) * distance;
    this.position.z += Math.cos(this.rotation.y) * distance;

    // 5. Колеса: кут обертання = пройдений шлях / радіус
    const spinDelta = distance / (this.wheelRadius * s);
    for (const w of this.wheels) {
      w.spin.rotation.x += spinDelta;
      if (w.isFront) w.steerPivot.rotation.y = this.steer;
    }

    // 6. Двері
    const doorTarget = this.doorsOpen ? 1 : 0;
    if (this.doorAngle !== doorTarget) {
      this.doorAngle = approach(this.doorAngle, doorTarget, (DOOR_SPEED / DOOR_OPEN_ANGLE) * dt);
      this.applyDoors();
    }

    // 7. Стоп-сигнали: джойстик проти руху = гальмування; задній хід — білі ліхтарі
    const moving = Math.abs(this.speed) > 0.02 * s;
    const braking = moving && input.throttle * this.speed < 0 && Math.abs(input.throttle) > 0.1;
    this.lights.update(dt, { braking, reversing: this.speed < -0.02 * s && !braking });
  }
}

// =====================================================================
// GLB-модель (див. tools/convert_car.py і js/models.js)
// Очікувана ієрархія: Wheel_FL → Spin_FL (і так само FR, RL, RR)
// =====================================================================
let gltfLoader = null;
function getLoader() {
  if (!gltfLoader) {
    const draco = new DRACOLoader();
    draco.setDecoderPath('https://cdn.jsdelivr.net/npm/three@0.170.0/examples/jsm/libs/draco/gltf/');
    gltfLoader = new GLTFLoader();
    gltfLoader.setDRACOLoader(draco);
  }
  return gltfLoader;
}

async function prepareModel(config, onProgress) {
  const gltf = await getLoader().loadAsync(config.url, onProgress);
  const model = gltf.scene;

  // Тюнінг: усі варіанти деталей лежать у моделі, видно лише вибрані (до вимірів — щоб рахувати сток)
  const tuning = config.tuning ? prepareTuning(model, config.tuning) : null;

  // Масштаб до іграшки: беремо довжину моделі вздовж Z (модель експортована в реальних метрах)
  const size = visibleBox(model).getSize(new THREE.Vector3());
  const k = TOY_LENGTH / size.z;
  model.scale.setScalar(k);

  // Колеса
  const wheels = [];
  for (const key of ['FL', 'FR', 'RL', 'RR']) {
    const steerPivot = model.getObjectByName(`Wheel_${key}`);
    const spin = model.getObjectByName(`Spin_${key}`);
    if (!steerPivot || !spin) throw new Error(`У моделі ${config.url} нема Wheel_${key} / Spin_${key}`);
    wheels.push({ steerPivot, spin, isFront: key[0] === 'F', baseX: steerPivot.position.x });
  }
  // Двері (необов'язково): Door_XX з pivot на петлях. Ліві (L) відчиняються в +X, праві — в -X.
  // Trunk — кришка багажника з петлею вгорі: піднімається поворотом навколо X
  const doors = [];
  if (config.openDoors !== false) for (const key of ['FL', 'FR', 'RL', 'RR']) {
    const pivot = model.getObjectByName(`Door_${key}`);
    if (pivot) doors.push({ pivot, axis: 'y', angle: (key[1] === 'L' ? -1 : 1) * DOOR_OPEN_ANGLE });
  }
  const trunk = model.getObjectByName('Trunk');
  if (trunk && config.openDoors !== false) doors.push({ pivot: trunk, axis: 'x', angle: TRUNK_OPEN_ANGLE });

  // Параметри для фізики — з реальних позицій коліс (у масштабі іграшки)
  const fl = wheels[0].steerPivot.position;
  const rl = wheels[2].steerPivot.position;

  // Тонування вікон: темне майже непрозоре скло з відблисками — салону не видно
  tintWindows(model, config.windows || [], config.windowTint ?? DEFAULT_WINDOW_TINT);

  // Фари шукаємо, поки модель ще ні до чого не прикріплена — координати виходять у системі машини
  const box = visibleBox(model);
  const head = findLamps(model, config.headlights || [], 'front') || guessLamps(box, 'front');
  const tail = findLamps(model, config.taillights || [], 'back') || guessLamps(box, 'back');

  const prepared = {
    object: model, wheels, doors, tuning,
    wheelBase: Math.abs(fl.z - rl.z) * k,
    wheelRadius: fl.y * k, // центр колеса на висоті радіуса (низ шин на y = 0)
    width: size.x * k, length: size.z * k,
    realLength: size.z,
    lights: {
      head: head.centers, tail: tail.centers,
      carLength: size.z * k, carWidth: size.x * k, frontZ: box.max.z,
      lensMaterials: head.materials, tailMaterials: tail.materials,
    },
  };
  if (tuning) applyTuning(prepared);
  return prepared;
}

// Габарити лише видимих деталей (Box3.setFromObject рахує й сховані варіанти тюнінгу)
function visibleBox(model) {
  model.updateMatrixWorld(true);
  const box = new THREE.Box3();
  model.traverseVisible((o) => { if (o.isMesh) box.expandByObject(o); });
  return box;
}

// Деталі-варіанти позначені в GLB полями userData.kits / userData.hood (див. tools/convert_mps.py)
function prepareTuning(model, cfg) {
  const variants = [];
  const paints = new Map(); // матеріал з GLB → матеріал фарби (той самий або перламутровий)
  model.traverse((o) => {
    if (o.userData.kits || o.userData.hood) variants.push(o);
    if (!o.isMesh || o.material?.name !== (cfg.paintMaterial || 'paint')) return;
    if (!paints.has(o.material)) paints.set(o.material, cfg.pearl ? pearlPaint(o.material) : o.material);
    o.material = paints.get(o.material);
  });
  // Обвіси й капоти — необов'язкові (у машинки можуть бути лише кольори)
  const state = { kit: cfg.kits?.[0].id, hood: cfg.hoods?.[0].id, color: cfg.defaultColor || cfg.colors?.[0] };
  const t = { config: cfg, state, variants, paints: [...new Set(paints.values())] };
  for (const o of variants) o.visible = isVariantShown(o, state);
  return t;
}

// Перламутрова фарба: шар лаку (чіткі відблиски) + іридесценція — тонка плівка, через яку
// відблиски переливаються іншим відтінком залежно від кута (як у перламутру)
function pearlPaint(src) {
  return new THREE.MeshPhysicalMaterial({
    name: src.name,
    color: src.color,
    side: src.side,
    metalness: 0.45,
    roughness: 0.3,
    clearcoat: 1,
    clearcoatRoughness: 0.04,
    iridescence: 0.7,
    iridescenceIOR: 1.5,
    iridescenceThicknessRange: [250, 600],
    envMapIntensity: 1.2,
  });
}

function isVariantShown(o, state) {
  const { kits, hood } = o.userData;
  if (kits && !kits.split(' ').includes(state.kit)) return false;
  if (hood && !hood.split(' ').includes(state.hood)) return false;
  return true;
}

function applyTuning(v) {
  const { config, state, variants, paints } = v.tuning;
  for (const o of variants) o.visible = isVariantShown(o, state);
  if (state.color) for (const m of paints) m.color.set(state.color);
  // Широкий кузов — ширші арки: колеса виносимо назовні (координати моделі — у метрах)
  const wide = config.kits?.find((k) => k.id === state.kit)?.wide ? config.wideTrack || 0 : 0;
  for (const w of v.wheels) w.steerPivot.position.x = w.baseX + Math.sign(w.baseX) * wide;
}

// Сила тонування вікон за замовчуванням (0 — прозоре, 1 — повністю чорне); для кожної машинки — windowTint у models.js
const DEFAULT_WINDOW_TINT = 0.92;

function tintWindows(model, materialNames, tint) {
  model.traverse((o) => {
    const m = o.material;
    if (!o.isMesh || !materialNames.includes(m?.name)) return;
    m.color.setHex(0x05070a);   // майже чорне з холодним відтінком
    m.opacity = tint;
    m.transparent = true;
    m.roughness = 0.03;         // гладке — чіткі відблиски
    m.metalness = 0.6;          // відбиває оточення, як справжнє тоноване скло
    m.envMapIntensity = 1.5;
    m.depthWrite = true;        // салон за склом не "просвічує" через сортування прозорості
    m.needsUpdate = true;
  });
}

// Якщо матеріалів фар не вказано — ставимо фари приблизно: по краях бампера, трохи вище середини висоти
function guessLamps(box, side) {
  const size = box.getSize(new THREE.Vector3());
  const z = side === 'front' ? box.max.z : box.min.z;
  const y = box.min.y + size.y * 0.4;
  const x = size.x * 0.33;
  return { centers: [new THREE.Vector3(x, y, z), new THREE.Vector3(-x, y, z)], materials: [] };
}

// Знаходить центри лівої і правої фари за мешами з потрібним матеріалом.
// Координати — у системі машини (модель уже відмасштабована)
function findLamps(model, materialNames, side) {
  model.updateMatrixWorld(true);
  const boxes = { left: new THREE.Box3(), right: new THREE.Box3() };
  const materials = new Set();
  const v = new THREE.Vector3();
  model.traverse((o) => {
    if (!o.isMesh || !materialNames.includes(o.material?.name)) return;
    materials.add(o.material);
    const pos = o.geometry.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i).applyMatrix4(o.matrixWorld);
      (v.x > 0 ? boxes.left : boxes.right).expandByPoint(v);
    }
  });
  const centers = [boxes.left, boxes.right]
    .filter((b) => !b.isEmpty())
    .map((b) => {
      const c = b.getCenter(new THREE.Vector3());
      c.z = side === 'front' ? b.max.z : b.min.z; // на зовнішній поверхні скла
      return c;
    });
  if (centers.length === 0) return null;
  return { centers, materials: [...materials] };
}

function approach(current, target, maxDelta) {
  if (current < target) return Math.min(current + maxDelta, target);
  return Math.max(current - maxDelta, target);
}
