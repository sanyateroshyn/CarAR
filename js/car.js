import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { CarLights, LIGHTS_OFF } from './car-lights.js';

// Машинка: фізика руху однакова, а вигляд — або з примітивів, або з GLB-моделі.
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

// Розміри примітивної машинки
const PRIM = { wheelRadius: 0.04, wheelWidth: 0.03, wheelBase: 0.22, track: 0.17 };

export class Car extends THREE.Group {
  constructor() {
    super();

    this.speed = 0;      // поточна швидкість, м/с (мінус = назад)
    this.steer = 0;      // поточний кут передніх коліс, рад
    this.lightsMode = LIGHTS_OFF;
    this.groundPool = false; // пляма світла фар на землі (потрібна лише в AR)
    this.doors = [];         // { pivot, sign } — є лише в моделей з дверима (Door_XX)
    this.doorsOpen = false;
    this.doorAngle = 0;      // 0 — зачинені, 1 — відчинені

    // Розмір: уся машина (вигляд + фізика) масштабується від TOY_LENGTH
    this.sizeScale = 1;
    this.realLength = 4.3; // реальна довжина авто, м (для моделі береться з GLB)

    // Параметри, які потрібні фізиці (для моделі переписуються після завантаження)
    this.wheelRadius = PRIM.wheelRadius;
    this.wheelBase = PRIM.wheelBase;

    this.modelCache = new Map(); // id → підготовлена модель (щоб перемикання було миттєвим)
    this.loadToken = 0;          // щоб пізнє завантаження не перебило новіший вибір
    this.model = null;

    this.buildShadow(0.24, 0.42);
    this.usePrimitive();
  }

  // =====================================================================
  // Вибір вигляду: config із js/models.js або null — примітиви.
  // Якщо модель не завантажилась — лишаються примітиви, а помилка йде далі
  // =====================================================================
  async setModel(config) {
    const token = ++this.loadToken;
    if (!config?.url) {
      this.usePrimitive();
      return;
    }
    let prepared = this.modelCache.get(config.id);
    if (!prepared) {
      try {
        prepared = await prepareModel(config);
      } catch (err) {
        if (token === this.loadToken) this.usePrimitive();
        throw err;
      }
      this.modelCache.set(config.id, prepared);
    }
    if (token === this.loadToken) this.applyView(prepared); // поки вантажилось, могли вибрати іншу
  }

  // Ставить готовий вигляд: модель, колеса, параметри фізики, світло, тінь
  applyView(v) {
    if (this.view) this.remove(this.view);
    this.view = v.object;
    this.model = v.isModel ? v.object : null;
    this.add(this.view);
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

  usePrimitive() {
    if (!this.primitiveView) this.primitiveView = this.buildPrimitive();
    this.applyView(this.primitiveView);
  }

  // Для налаштування нової моделі: які матеріали в ній є (викликай з консолі: carAR.car.listMaterials())
  listMaterials() {
    const names = new Set();
    this.model?.traverse((o) => { if (o.isMesh) names.add(o.material?.name); });
    return [...names];
  }

  // =====================================================================
  // Вигляд 1: примітиви
  // =====================================================================
  buildPrimitive() {
    const { wheelRadius: R, wheelWidth: W, wheelBase, track } = PRIM;
    const group = new THREE.Group();

    const bodyMat = new THREE.MeshStandardMaterial({ color: 0xd8282f, roughness: 0.4, metalness: 0.2 });
    const glassMat = new THREE.MeshStandardMaterial({ color: 0x223344, roughness: 0.1, metalness: 0.5 });

    const body = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.05, 0.32), bodyMat);
    body.position.y = R + 0.02;
    group.add(body);

    const cabin = new THREE.Mesh(new THREE.BoxGeometry(0.13, 0.045, 0.14), glassMat);
    cabin.position.set(0, body.position.y + 0.025 + 0.0225, -0.03);
    group.add(cabin);

    // Фари-коробочки
    const headMat = new THREE.MeshStandardMaterial({ color: 0xffffee });
    const tailMat = new THREE.MeshStandardMaterial({ color: 0x550000 });
    const lampGeo = new THREE.BoxGeometry(0.035, 0.015, 0.005);
    const head = [], tail = [];
    for (const x of [0.05, -0.05]) {
      const h = new THREE.Mesh(lampGeo, headMat);
      h.position.set(x, R + 0.025, 0.163);
      const t = new THREE.Mesh(lampGeo, tailMat);
      t.position.set(x, R + 0.025, -0.163);
      group.add(h, t);
      head.push(h.position.clone());
      tail.push(t.position.clone());
    }
    const lights = {
      head, tail, carLength: 0.32, carWidth: 0.16, frontZ: 0.16,
      lensMaterials: [headMat], tailMaterials: [tailMat],
    };

    // Колеса: steerPivot (поворот) → spin (обертання) → меші
    const tireMat = new THREE.MeshStandardMaterial({ color: 0x111111, roughness: 0.9 });
    const hubMat = new THREE.MeshStandardMaterial({ color: 0xcccccc, metalness: 0.6, roughness: 0.3 });
    const tireGeo = new THREE.CylinderGeometry(R, R, W, 24).rotateZ(Math.PI / 2);
    const spokeGeo = new THREE.BoxGeometry(W * 1.05, R * 1.6, R * 0.3); // видно, що колесо крутиться

    const makeWheel = (x, z, isFront) => {
      const steerPivot = new THREE.Group();
      steerPivot.position.set(x, R, z);
      const spin = new THREE.Group();
      spin.add(new THREE.Mesh(tireGeo, tireMat), new THREE.Mesh(spokeGeo, hubMat));
      steerPivot.add(spin);
      group.add(steerPivot);
      return { steerPivot, spin, isFront };
    };

    const xSide = track / 2 + W / 2;
    const wheels = [
      makeWheel(+xSide, wheelBase / 2, true),   // переднє ліве
      makeWheel(-xSide, wheelBase / 2, true),   // переднє праве
      makeWheel(+xSide, -wheelBase / 2, false), // заднє ліве
      makeWheel(-xSide, -wheelBase / 2, false), // заднє праве
    ];

    return {
      object: group, isModel: false, wheels, lights,
      wheelBase: PRIM.wheelBase, wheelRadius: R,
      width: 0.22, length: 0.4,
      realLength: 4.3, // примітив "грає роль" звичайного легковика
    };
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
    for (const d of this.doors) d.pivot.rotation.y = d.sign * eased * DOOR_OPEN_ANGLE;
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
// Вигляд 2: GLB-модель (див. tools/convert_car.py і js/models.js)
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

async function prepareModel(config) {
  const gltf = await getLoader().loadAsync(config.url);
  const model = gltf.scene;

  // Масштаб до іграшки: беремо довжину моделі вздовж Z (модель експортована в реальних метрах)
  const size = new THREE.Box3().setFromObject(model).getSize(new THREE.Vector3());
  const k = TOY_LENGTH / size.z;
  model.scale.setScalar(k);

  // Колеса
  const wheels = [];
  for (const key of ['FL', 'FR', 'RL', 'RR']) {
    const steerPivot = model.getObjectByName(`Wheel_${key}`);
    const spin = model.getObjectByName(`Spin_${key}`);
    if (!steerPivot || !spin) throw new Error(`У моделі ${config.url} нема Wheel_${key} / Spin_${key}`);
    wheels.push({ steerPivot, spin, isFront: key[0] === 'F' });
  }
  // Двері (необов'язково): Door_XX з pivot на петлях. Ліві (L) відчиняються в +X, праві — в -X
  const doors = [];
  for (const key of ['FL', 'FR', 'RL', 'RR']) {
    const pivot = model.getObjectByName(`Door_${key}`);
    if (pivot) doors.push({ pivot, sign: key[1] === 'L' ? -1 : 1 });
  }

  // Параметри для фізики — з реальних позицій коліс (у масштабі іграшки)
  const fl = wheels[0].steerPivot.position;
  const rl = wheels[2].steerPivot.position;

  // Тонування вікон: темне майже непрозоре скло з відблисками — салону не видно
  tintWindows(model, config.windows || [], config.windowTint ?? DEFAULT_WINDOW_TINT);

  // Фари шукаємо, поки модель ще ні до чого не прикріплена — координати виходять у системі машини
  const box = new THREE.Box3().setFromObject(model);
  const head = findLamps(model, config.headlights || [], 'front') || guessLamps(box, 'front');
  const tail = findLamps(model, config.taillights || [], 'back') || guessLamps(box, 'back');

  return {
    object: model, isModel: true, wheels, doors,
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
