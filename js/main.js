import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { Car, TOY_LENGTH } from './car.js';
import { Joystick } from './joystick.js';
import { EightWallAR } from './ar-8thwall.js';
import { CAR_MODELS } from './models.js';

// Режими роботи:
//   'preview' — звичайна 3D-сцена (ПК, будь-який телефон)
//   'webxr'   — AR через WebXR (Android Chrome, під капотом ARCore)
//   '8w'      — AR через 8th Wall Engine (iPhone і Android)
let mode = 'preview';

// ---------- DOM ----------
const overlay = document.getElementById('overlay');
const hint = document.getElementById('hint');
const btnXR = document.getElementById('btn-xr');
const btn8w = document.getElementById('btn-8w');
const btnExit = document.getElementById('btn-exit');
const btnPlace = document.getElementById('btn-place');
const btnLights = document.getElementById('btn-lights');
const btnModel = document.getElementById('btn-model');
const btnDoors = document.getElementById('btn-doors');
const joystick = new Joystick(document.getElementById('joystick'));
const setHint = (text) => (hint.textContent = text);

// Помилки — одразу на екран (на телефоні консолі не видно)
window.addEventListener('error', (e) => setHint('JS помилка: ' + e.message));
window.addEventListener('unhandledrejection', (e) => setHint('Помилка: ' + (e.reason?.message || e.reason)));

// ---------- Рендерер, сцена, камера ----------
const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.xr.enabled = true;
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
// Вибір моделі (список — у js/models.js). Поки модель вантажиться — їздить машинка з примітивів
// =====================================================================
let modelIndex = 0;

async function selectModel(index) {
  modelIndex = index;
  const config = CAR_MODELS[index];
  btnModel.textContent = '🚗 ' + config.name;
  // Масштаб зберігаємо "у положенні повзунка": 1:1 лишається 1:1 і для нової машини
  const v = lengthToSlider(car.length);
  try {
    await car.setModel(config);
  } catch (err) {
    console.warn(`Модель "${config.name}" не завантажилась, показую примітиви:`, err);
    if (index === modelIndex) setHint(`"${config.name}": файлу моделі ще нема — показую примітиви`);
  }
  if (index !== modelIndex) return; // поки вантажилось, вибрали іншу
  if (car.model && hint.textContent.includes('файлу моделі ще нема')) setHint(config.name);
  setCarLength(sliderToLength(v)); // у моделі своя реальна довжина — перераховуємо
  syncSlider();
  updateDoorsButton();
}

btnModel.addEventListener('click', () => selectModel((modelIndex + 1) % CAR_MODELS.length));

// =====================================================================
// Повзунок розміру: логарифмічна шкала від 10 см до реальної довжини авто
// (на лінійній шкалі весь "іграшковий" діапазон зайняв би 2% повзунка)
// =====================================================================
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
  const scaleText =
    scale < 1.05 ? '1:1 (реальний)' : scale < 10 ? `1:${scale.toFixed(1)}` : `1:${Math.round(scale)}`;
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

// Перетягування пальцем/мишею: положення = висота точки дотику на треку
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
  onSizePointer(e);
});
sizeTrack.addEventListener('pointermove', onSizePointer);
const endSize = (e) => {
  if (e.pointerId === sizePointer) sizePointer = null;
};
sizeTrack.addEventListener('pointerup', endSize);
sizeTrack.addEventListener('pointercancel', endSize);

syncSlider();
selectModel(0);

function setPreviewVisible(on) {
  scene.background = on ? PREVIEW_BG : null;
  car.setGroundPool(!on); // в AR світло фар малюємо плямою на землі (справжньої підлоги там нема)
  previewGroup.visible = on;
  controls.enabled = on;
  btnXR.hidden = !on || !xrSupported;
  btn8w.hidden = !on;
  btnExit.hidden = on;
}

function resetCarPreview() {
  scene.add(car);
  car.position.set(0, 0, 0);
  car.rotation.set(0, 0, 0);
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
}

function backToPreview() {
  mode = 'preview';
  setPreviewVisible(true);
  resetCarPreview();
  btnPlace.textContent = 'Поставити';
  setHint('Режим перегляду (без AR)');
}

// =====================================================================
// WebXR (Android)
// =====================================================================
let xrSupported = false;
let hitTestSource = null;
let xrCarPlaced = false;

const reticle = new THREE.Mesh(
  new THREE.RingGeometry(0.06, 0.08, 32).rotateX(-Math.PI / 2),
  new THREE.MeshBasicMaterial({ color: 0xffffff })
);
reticle.matrixAutoUpdate = false;
reticle.visible = false;
scene.add(reticle);

async function checkXRSupport() {
  xrSupported = !!navigator.xr && (await navigator.xr.isSessionSupported('immersive-ar').catch(() => false));
  btnXR.hidden = !xrSupported || mode !== 'preview';
}

async function startXR() {
  const session = await navigator.xr.requestSession('immersive-ar', {
    requiredFeatures: ['hit-test'],
    optionalFeatures: ['dom-overlay'],
    domOverlay: { root: overlay },
  });
  renderer.xr.setReferenceSpaceType('local');
  await renderer.xr.setSession(session);

  const viewerSpace = await session.requestReferenceSpace('viewer');
  hitTestSource = await session.requestHitTestSource({ space: viewerSpace });

  mode = 'webxr';
  setPreviewVisible(false);
  btnExit.hidden = true; // у WebXR вихід — системною кнопкою "назад"
  car.visible = false;
  xrCarPlaced = false;
  xrPicking = false;
  setHint('Поводи телефоном над підлогою, потім торкнись екрана');

  session.addEventListener('select', () => {
    if (!xrCarPlaced) placeCarXR();
  });
  session.addEventListener('end', () => {
    hitTestSource?.cancel();
    hitTestSource = null;
    reticle.visible = false;
    backToPreview();
  });
}

function placeCarXR() {
  if (!reticle.visible) return;
  car.position.setFromMatrixPosition(reticle.matrix);
  car.speed = 0;
  car.visible = true;
  xrCarPlaced = true;
  xrPicking = false;
  setHint('Керуй джойстиком');
}

// =====================================================================
// 8th Wall Engine (iPhone і Android)
// =====================================================================
let eightWall = null;

async function startEightWall() {
  // Без await перед start(): iPhone дає дозвіл на датчики лише одразу після тапу
  eightWall = new EightWallAR({ scene, camera, renderer, onStatus: setHint, debugEl: document.getElementById('debug') });
  const starting = eightWall.start();
  mode = '8w';
  setPreviewVisible(false);
  car.visible = false;
  try {
    await starting;
  } catch (err) {
    stopEightWall();
    throw err;
  }
}

function stopEightWall() {
  eightWall?.stop();
  eightWall = null;
  backToPreview();
}

function stopCurrentAR() {
  if (mode === '8w') stopEightWall();
}

// =====================================================================
// Кнопки
// =====================================================================
const showError = (err) => {
  console.error(err);
  setHint('Помилка: ' + err.message);
};

btnXR.addEventListener('click', () => startXR().catch(showError));
btn8w.addEventListener('click', () => startEightWall().catch(showError));
btnExit.addEventListener('click', () => stopCurrentAR());

// Коли машинка вже стоїть, мітка схована: перше натискання показує її знову ("Сюди"), друге — ставить
let xrPicking = false;
btnPlace.addEventListener('click', () => {
  let picking = false;
  if (mode === 'webxr') {
    if (xrCarPlaced && !xrPicking) xrPicking = picking = true;
    else placeCarXR();
  } else if (mode === '8w') {
    picking = eightWall?.place(car) && eightWall.placed;
  } else resetCarPreview();
  btnPlace.textContent = picking ? 'Сюди' : 'Поставити';
});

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

// Дотик до джойстика/кнопок не повинен вважатися "тапом по AR-сцені" у WebXR
for (const el of [joystick.base, btnPlace, btnLights, btnModel, btnDoors, document.getElementById('size-control')]) {
  el.addEventListener('beforexrselect', (e) => e.preventDefault());
}

// =====================================================================
// Головний цикл
// =====================================================================
const clock = new THREE.Clock();
const prevCarPos = new THREE.Vector3();

renderer.setAnimationLoop((time, frame) => {
  const dt = Math.min(clock.getDelta(), 0.1);

  if (mode === 'webxr' && frame && hitTestSource) {
    const results = frame.getHitTestResults(hitTestSource);
    if (results.length > 0) {
      const pose = results[0].getPose(renderer.xr.getReferenceSpace());
      reticle.matrix.fromArray(pose.transform.matrix);
      reticle.visible = !xrCarPlaced || xrPicking;
    } else {
      reticle.visible = false;
    }
  }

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

checkXRSupport();

// Для налагодження з консолі: carAR.camera, carAR.eightWall.reality тощо
window.carAR = {
  scene, camera, renderer, car,
  get mode() { return mode; },
  get eightWall() { return eightWall; },
};
