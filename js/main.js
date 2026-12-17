import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { Car } from './car.js';
import { Joystick } from './joystick.js';
import { EightWallAR } from './ar-8thwall.js';
import { CAR_MODELS } from './models.js';

// Режими роботи:
//   'preview' — звичайна 3D-сцена (ПК; на телефоні — якщо AR не запустився)
//   '8w'      — AR через 8th Wall Engine (iPhone і Android). На телефоні вмикається одразу
let mode = 'preview';

// ---------- DOM ----------
const hint = document.getElementById('hint');
const modelsBar = document.getElementById('models');
const btnPlace = document.getElementById('btn-place');
const btnLights = document.getElementById('btn-lights');
const btnDoors = document.getElementById('btn-doors');
const btnTuning = document.getElementById('btn-tuning');
const tuningPanel = document.getElementById('tuning');
const btnTuningDone = document.getElementById('btn-tuning-done');
const overlay = document.getElementById('overlay');
const startScreen = document.getElementById('start');
const btnStart = document.getElementById('btn-start');
const loadingScreen = document.getElementById('loading');
const loadingFill = document.getElementById('loading-fill');
const loadingText = document.getElementById('loading-text');
const startMsg = document.getElementById('start-msg');
const joystick = new Joystick(document.getElementById('joystick'));
const setHint = (text) => (hint.textContent = text);

// Помилки — одразу на екран (на телефоні консолі не видно)
window.addEventListener('error', (e) => setHint('JS помилка: ' + e.message));
window.addEventListener('unhandledrejection', (e) => setHint('Помилка: ' + (e.reason?.message || e.reason)));

// ---------- Рендерер, сцена, камера ----------
const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
document.body.appendChild(renderer.domElement);

const scene = new THREE.Scene();
const PREVIEW_BG = new THREE.Color(0x87a7c7);
scene.background = PREVIEW_BG;

const camera = new THREE.PerspectiveCamera(60, window.innerWidth / window.innerHeight, 0.01, 300);
camera.position.set(0.6, 0.5, -0.7);

scene.add(new THREE.HemisphereLight(0xffffff, 0x666666, 2));
const sun = new THREE.DirectionalLight(0xffffff, 1.5);
sun.position.set(1, 2, 1);
scene.add(sun);

// Карта оточення: без неї металеві матеріали (диски, хром) виглядають чорними
const pmrem = new THREE.PMREMGenerator(renderer);
scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;

// ---------- Режим перегляду: підлога + орбітальна камера ----------
const previewGroup = new THREE.Group();
previewGroup.add(new THREE.Mesh(
  new THREE.PlaneGeometry(200, 200).rotateX(-Math.PI / 2),
  new THREE.MeshStandardMaterial({ color: 0x8a8a8a, roughness: 1 })
));
const grid = new THREE.GridHelper(200, 1000, 0x555555, 0x777777); // 200 м, клітинка 20 см
grid.position.y = 0.0005;
previewGroup.add(grid);
scene.add(previewGroup);

const controls = new OrbitControls(camera, renderer.domElement);
controls.target.set(0, 0.05, 0);
controls.update();
const savedCamera = { position: camera.position.clone(), target: controls.target.clone() };

// ---------- Машинка ----------
const car = new Car();
scene.add(car);

// =====================================================================
// Вибір моделі: по кнопці на кожну машинку (список — у js/models.js).
// Поки нова модель вантажиться — видно попередню
// =====================================================================
let modelIndex = 0;  // вибрана кнопкою
let shownIndex = -1; // та, що зараз на сцені
const modelButtons = CAR_MODELS.map((config, i) => {
  const b = document.createElement('button');
  b.className = 'btn';
  b.textContent = config.short || config.name;
  b.addEventListener('click', () => selectModel(i));
  modelsBar.appendChild(b);
  return b;
});

async function selectModel(index) {
  modelIndex = index;
  const config = CAR_MODELS[index];
  modelButtons.forEach((b, i) => b.classList.toggle('active', i === index));
  // Масштаб зберігаємо "у положенні повзунка": 1:1 лишається 1:1 і для нової машини
  const v = lengthToSlider(car.length);
  try {
    await car.setModel(config);
  } catch (err) {
    console.warn(`Модель "${config.name}" не завантажилась:`, err);
    if (index === modelIndex) {
      setHint(`Не вдалося завантажити "${config.name}"`);
      modelIndex = shownIndex; // лишається попередня — підсвічуємо її
      modelButtons.forEach((b, i) => b.classList.toggle('active', i === shownIndex));
    }
    return;
  }
  if (index !== modelIndex) return; // поки вантажилось, вибрали іншу
  shownIndex = index;
  if (hint.textContent.startsWith('Не вдалося завантажити')) setHint('');
  setCarLength(sliderToLength(v)); // у моделі своя реальна довжина — перераховуємо
  syncSlider();
  updateDoorsButton();
  updateTuning();
}

// =====================================================================
// Повзунок розміру: логарифмічна шкала від 10 см до реальної довжини авто
// (на лінійній шкалі весь "іграшковий" діапазон зайняв би 2% повзунка)
// =====================================================================
const sizeControl = document.getElementById('size-control');
const sizeTrack = document.getElementById('size-track');
const sizeFill = document.getElementById('size-fill');
const sizeThumb = document.getElementById('size-thumb');
const sizeLabel = document.getElementById('size-label');
const MIN_LENGTH = 0.1;

// v — положення повзунка 0..1 (0 = низ, 1 = верх)
const sliderToLength = (v) => MIN_LENGTH * Math.pow(car.realLength / MIN_LENGTH, v);
const lengthToSlider = (L) => Math.log(L / MIN_LENGTH) / Math.log(car.realLength / MIN_LENGTH);

function setCarLength(L) {
  // Майже реальний розмір — "притягуємо" рівно до 1:1
  if (L > car.realLength * 0.97) L = car.realLength;
  // Камеру НЕ рухаємо — інакше машина на екрані виглядає однаково і зміну не видно
  car.setLength(L);
  updateSizeLabel();
}

function updateSizeLabel() {
  const L = car.length;
  const text = L < 1 ? `${Math.round(L * 100)} см` : `${L.toFixed(2)} м`;
  const scale = car.realLength / L;
  const scaleText = scale < 1.05 ? '1:1' : scale < 10 ? `1:${scale.toFixed(1)}` : `1:${Math.round(scale)}`;
  sizeLabel.innerHTML = `${text}<small>${scaleText}</small>`;
}

// Малюємо повзунок у положенні v (0..1)
function drawSlider(v) {
  const pct = Math.min(1, Math.max(0, v)) * 100;
  sizeThumb.style.bottom = pct + '%';
  sizeFill.style.height = pct + '%';
}

function syncSlider() {
  drawSlider(lengthToSlider(car.length));
  updateSizeLabel();
}

// Перетягування пальцем/мишею: положення = висота точки дотику на треку.
// Поки тягнемо — біля повзунка видно розмір і масштаб
let sizePointer = null;
function onSizePointer(e) {
  if (e.pointerId !== sizePointer) return;
  const rect = sizeTrack.getBoundingClientRect();
  const v = Math.min(1, Math.max(0, (rect.bottom - e.clientY) / rect.height));
  setCarLength(sliderToLength(v));
  drawSlider(lengthToSlider(car.length)); // з урахуванням "притягування" до 1:1
  e.preventDefault();
}
sizeTrack.addEventListener('pointerdown', (e) => {
  sizePointer = e.pointerId;
  sizeTrack.setPointerCapture(e.pointerId); // рухи поза треком теж приходять сюди
  sizeControl.classList.add('dragging');
  onSizePointer(e);
});
sizeTrack.addEventListener('pointermove', onSizePointer);
const endSize = (e) => {
  if (e.pointerId !== sizePointer) return;
  sizePointer = null;
  sizeControl.classList.remove('dragging');
};
sizeTrack.addEventListener('pointerup', endSize);
sizeTrack.addEventListener('pointercancel', endSize);

syncSlider();

// =====================================================================
// Режим перегляду (без AR)
// =====================================================================
function setPreviewVisible(on) {
  scene.background = on ? PREVIEW_BG : null;
  car.setGroundPool(!on); // в AR світло фар малюємо плямою на землі (справжньої підлоги там нема)
  previewGroup.visible = on;
  controls.enabled = on;
}

function resetCarPreview() {
  scene.add(car);
  car.position.set(0, 0, 0);
  car.speed = 0;
  car.visible = true;
  camera.fov = 60;
  camera.near = 0.01;
  camera.far = 300;
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  // Стартова позиція камери — пропорційно розміру машини
  camera.position.copy(savedCamera.position).multiplyScalar(car.sizeScale);
  controls.target.copy(savedCamera.target).multiplyScalar(car.sizeScale);
  controls.update();
  car.faceCamera(camera); // як і в AR: мордою до нас під 45°, морда вправо
}

function backToPreview() {
  mode = 'preview';
  setPreviewVisible(true);
  resetCarPreview();
  updatePlaceButton();
  setHint('');
}

// =====================================================================
// AR: 8th Wall Engine (iPhone і Android)
// =====================================================================
let eightWall = null;
const debugEl = document.getElementById('debug');
const showDebug = new URLSearchParams(location.search).has('debug'); // ?debug — висота телефона, FOV

async function startEightWall() {
  // Без await перед start(): iPhone дає дозвіл на датчики лише одразу після тапу
  eightWall = new EightWallAR({ scene, camera, renderer, onStatus: setHint, debugEl: showDebug ? debugEl : null });
  const starting = eightWall.start();
  mode = '8w';
  setPreviewVisible(false);
  car.visible = false;
  updatePlaceButton();
  try {
    await starting;
  } catch (err) {
    eightWall?.stop();
    eightWall = null;
    backToPreview();
    throw err;
  }
}

// Телефон чи планшет (iPad з iPadOS видає себе за Mac, але має сенсорний екран)
const isIOS =
  /iPhone|iPad|iPod/i.test(navigator.userAgent) ||
  (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
const isMobile = isIOS || /Android/i.test(navigator.userAgent);
// iOS дає дозвіл на датчики руху лише у відповідь на дотик (Chrome теж має requestPermission,
// але дозволяє без дотику — тому перевіряємо саме iOS)
const needsTap = isIOS && typeof window.DeviceMotionEvent?.requestPermission === 'function';

function launchAR() {
  startScreen.hidden = true;
  startEightWall().catch((err) => {
    console.error(err);
    startMsg.textContent = 'AR не запустився: ' + err.message;
    startScreen.hidden = false; // можна спробувати ще раз
  });
}
btnStart.addEventListener('click', launchAR);

// =====================================================================
// Старт: спершу вантажимо всі машинки (екран завантаження), потім — AR.
// Після цього перемикання між машинками миттєве
// =====================================================================
async function boot() {
  const failed = await car.preload(CAR_MODELS, (f) => {
    const pct = Math.round(f * 100);
    loadingFill.style.width = pct + '%';
    loadingText.textContent = `Завантаження машинок… ${pct}%`;
  });
  await selectModel(0);
  loadingScreen.hidden = true;
  if (failed.length) setHint('Не вдалося завантажити: ' + failed.join(', '));

  resetCarPreview(); // ПК: 3D-перегляд, керування стрілками/WASD; на телефоні — фон під стартовим екраном
  if (isMobile) {
    if (needsTap) startScreen.hidden = false;
    else launchAR();
  }
}
boot();

// =====================================================================
// Кнопки
// =====================================================================

// Розмістити: два стани кнопки (див. REF/ar_place&replace.pdf)
//   "📍 Розмістити" — машинка стоїть; натискання показує кільце, щоб вибрати нове місце
//   "✅ Сюди"       — йде вибір місця (кільце видно); натискання ставить машинку в кільце
const PIN_ICON =
  '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" ' +
  'd="M12 2a7 7 0 0 0-7 7c0 5.2 7 13 7 13s7-7.8 7-13a7 7 0 0 0-7-7zm0 9.6a2.6 2.6 0 1 1 0-5.2 2.6 2.6 0 0 1 0 5.2z"/></svg>';

function updatePlaceButton() {
  const picking = mode === '8w' && eightWall && (!eightWall.placed || eightWall.picking);
  btnPlace.innerHTML = picking ? '✅ Сюди' : `${PIN_ICON} Розмістити`;
}

btnPlace.addEventListener('click', () => {
  if (mode === '8w') eightWall?.place(car);
  else resetCarPreview();
  updatePlaceButton();
});
updatePlaceButton();

// Фари: вимк → ближнє → дальнє → вимк
const LIGHT_LABELS = ['Фари', 'Ближнє', 'Дальнє'];
btnLights.addEventListener('click', () => {
  const m = car.cycleLights();
  btnLights.textContent = LIGHT_LABELS[m];
  btnLights.classList.toggle('on', m !== 0);
});

// Двері: кнопка є лише в моделей з дверима
function updateDoorsButton() {
  btnDoors.hidden = !car.hasDoors;
  btnDoors.classList.toggle('on', car.doorsOpen);
  btnDoors.textContent = car.doorsOpen ? 'Зачинити' : 'Двері';
}
btnDoors.addEventListener('click', () => {
  car.toggleDoors();
  updateDoorsButton();
});

// =====================================================================
// Тюнінг: кнопка є лише в машинок з tuning (js/models.js); панель — обвіс, капот, колір
// =====================================================================
const tuneRows = {
  kit: document.getElementById('tune-kits'),
  hood: document.getElementById('tune-hoods'),
  color: document.getElementById('tune-colors'),
};
let tuningFor = null; // для якої моделі збудовані кнопки панелі

function buildTuningChips(cfg) {
  const make = (row, key, items) => {
    row.replaceChildren(...items.map(({ value, label, color }) => {
      const b = document.createElement('button');
      b.className = color ? 'chip color' : 'chip';
      b.dataset.value = value;
      if (color) {
        b.style.backgroundColor = color; // відблиск зверху — з style.css
        b.setAttribute('aria-label', color);
      } else {
        b.textContent = label;
      }
      b.addEventListener('click', () => {
        car.setTuning({ [key]: value });
        markTuning();
      });
      return b;
    }));
  };
  make(tuneRows.kit, 'kit', (cfg.kits || []).map((k) => ({ value: k.id, label: k.label })));
  make(tuneRows.hood, 'hood', (cfg.hoods || []).map((h) => ({ value: h.id, label: h.label })));
  make(tuneRows.color, 'color', (cfg.colors || []).map((c) => ({ value: c, color: c })));
  // Ряди без варіантів (напр. у машинки лише кольори) — ховаємо
  for (const row of Object.values(tuneRows)) row.parentElement.hidden = row.children.length === 0;
}

// Підсвітити вибране
function markTuning() {
  const state = car.tuning?.state;
  if (!state) return;
  for (const [key, row] of Object.entries(tuneRows)) {
    for (const b of row.children) {
      const on = b.dataset.value === state[key];
      b.classList.toggle('active', on);
      // Вибраний не влазить у ряд — прокручуємо до нього
      const x = b.offsetLeft - row.offsetLeft;
      if (on && (x < row.scrollLeft || x + b.offsetWidth > row.scrollLeft + row.clientWidth)) {
        row.scrollLeft = x - (row.clientWidth - b.offsetWidth) / 2;
      }
    }
  }
}

function updateTuning() {
  const t = car.tuning;
  btnTuning.hidden = !t;
  if (!t) {
    tuningPanel.hidden = true;
  } else if (tuningFor !== t) {
    buildTuningChips(t.config);
    tuningFor = t;
  }
  // Поки панель відкрита — джойстик і кнопки сховані (style.css), машинка стоїть
  overlay.classList.toggle('tuning-open', !tuningPanel.hidden);
  markTuning();
}

function setTuningOpen(open) {
  tuningPanel.hidden = !open;
  updateTuning();
}
btnTuning.addEventListener('click', () => setTuningOpen(true));
btnTuningDone.addEventListener('click', () => setTuningOpen(false));

// =====================================================================
// Головний цикл
// =====================================================================
const clock = new THREE.Clock();
const prevCarPos = new THREE.Vector3();

renderer.setAnimationLoop(() => {
  const dt = Math.min(clock.getDelta(), 0.1);

  if (mode === '8w') eightWall?.update();

  prevCarPos.copy(car.position);
  if (car.visible) {
    car.update(dt, { throttle: joystick.value.y, steer: joystick.value.x });
  }

  // У режимі перегляду камера їде слідом за машинкою
  if (mode === 'preview') {
    const delta = car.position.clone().sub(prevCarPos);
    camera.position.add(delta);
    controls.target.add(delta);
    controls.update();
  }

  renderer.render(scene, camera);
});

window.addEventListener('resize', () => {
  if (mode !== 'preview') return;
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

// Клавіатура для тесту на ПК (стрілки / WASD)
const keys = new Set();
window.addEventListener('keydown', (e) => keys.add(e.code));
window.addEventListener('keyup', (e) => keys.delete(e.code));
setInterval(() => {
  if (joystick.pointerId !== null) return;
  const up = keys.has('ArrowUp') || keys.has('KeyW');
  const down = keys.has('ArrowDown') || keys.has('KeyS');
  const left = keys.has('ArrowLeft') || keys.has('KeyA');
  const right = keys.has('ArrowRight') || keys.has('KeyD');
  joystick.value.y = (up ? 1 : 0) - (down ? 1 : 0);
  joystick.value.x = (right ? 1 : 0) - (left ? 1 : 0);
}, 16);

// Для налагодження з консолі: carAR.camera, carAR.eightWall.reality тощо
window.carAR = {
  scene, camera, renderer, car,
  get mode() { return mode; },
  get eightWall() { return eightWall; },
};
