import * as THREE from 'three';

// Реалістичне світло машини.
//
// Проблема AR: справжньому світлу three.js нема на що падати — "підлога" там лише відео.
// Тому світло фар складається з кількох шарів:
//   1. Скло фар світиться (emissive) — теплий білий, як галоген (~4300K)
//   2. Ореоли (Sprite з радіальним градієнтом) — завжди дивляться на камеру
//   3. Об'ємні промені — ледь помітні конуси, що згасають з відстанню
//   4. Пляма світла на землі (для AR) — текстура з двома "пелюстками" і різкою межею
//   5. Справжні SpotLight — освітлюють підлогу в режимі перегляду і саму машину
// Плюс задні: габарити, стоп-сигнали при гальмуванні, білі ліхтарі заднього ходу.
//
// Усі розміри — у локальних координатах машини (довжина carLength), тому світло
// масштабується разом з машиною автоматично.

const HEAD_COLOR = new THREE.Color(0xfff1d6); // теплий білий
const TAIL_COLOR = new THREE.Color(0xff1a0a);
const REVERSE_COLOR = new THREE.Color(0xffffff);

// "Світлове" змішування, безпечне для AR.
// Звичайний AdditiveBlending додає колір, але не додає прозорість: на прозорому полотні
// поверх відео з камери виходить rgb > alpha. Це "некоректний" premultiplied-колір, і Safari на iPhone
// малює його як кольоровий шум (різнокольорові крапки), ще й не там, де треба.
// Тут додаємо колір × alpha і саму alpha теж — тож rgb ≤ alpha завжди.
const GLOW = {
  blending: THREE.CustomBlending,
  blendEquation: THREE.AddEquation,
  blendSrc: THREE.SrcAlphaFactor,
  blendDst: THREE.OneFactor,
  blendSrcAlpha: THREE.OneFactor,
  blendDstAlpha: THREE.OneFactor,
};

// Режими фар
export const LIGHTS_OFF = 0;
export const LIGHTS_LOW = 1;  // ближнє
export const LIGHTS_HIGH = 2; // дальнє

// Параметри режимів (довжини — у довжинах машини)
const BEAM = {
  [LIGHTS_LOW]: { reach: 3.0, angle: 32, aimDown: 0.9, spot: 1.0, halo: 1.0, cone: 0.09, pool: 0.55 },
  [LIGHTS_HIGH]: { reach: 6.0, angle: 20, aimDown: 0.25, spot: 2.2, halo: 1.6, cone: 0.14, pool: 0.4 },
};

export class CarLights extends THREE.Group {
  /**
   * @param {object} p
   * @param {THREE.Vector3[]} p.head  — центри фар (ліва, права), локальні координати машини
   * @param {THREE.Vector3[]} p.tail  — центри задніх ліхтарів
   * @param {number} p.carLength      — довжина машини в цих координатах
   * @param {number} p.carWidth
   * @param {number} p.frontZ         — z переднього бампера
   * @param {THREE.Material[]} p.lensMaterials  — матеріали скла фар (будуть світитись)
   * @param {THREE.Material[]} p.tailMaterials  — матеріали задніх ліхтарів
   */
  constructor(p) {
    super();
    this.p = p;
    this.mode = LIGHTS_OFF;
    this.braking = 0;    // 0..1, плавно
    this.reversing = 0;  // 0..1, плавно
    this.sizeScale = 1;
    this.poolEnabled = false;

    this.lensMaterials = p.lensMaterials || [];
    this.tailMaterials = p.tailMaterials || [];
    for (const m of this.lensMaterials) {
      m.emissive = HEAD_COLOR.clone();
      m.emissiveIntensity = 0;
    }
    for (const m of this.tailMaterials) {
      m.emissive = TAIL_COLOR.clone();
      m.emissiveIntensity = 0;
    }

    const L = p.carLength;
    const glowTex = makeGlowTexture();

    // ---------- Передні фари ----------
    this.heads = p.head.map((pos) => {
      const lamp = new THREE.Group();
      lamp.position.copy(pos);

      // Ореол
      const halo = new THREE.Sprite(new THREE.SpriteMaterial({
        map: glowTex, color: HEAD_COLOR, ...GLOW,
        transparent: true, depthWrite: false, opacity: 0,
      }));
      halo.position.z = L * 0.01; // трохи перед склом, щоб не ховався в ньому
      lamp.add(halo);

      // Об'ємний промінь (конус уздовж +Z)
      const cone = new THREE.Mesh(makeConeGeometry(), makeBeamMaterial());
      cone.renderOrder = 5;
      lamp.add(cone);

      // Справжнє світло
      const spot = new THREE.SpotLight(HEAD_COLOR, 0, 0, 0.5, 0.6, 2);
      spot.target.position.set(0, 0, 1);
      lamp.add(spot, spot.target);

      this.add(lamp);
      return { lamp, halo, cone, spot };
    });

    // ---------- Пляма світла на землі (для AR) ----------
    this.pool = new THREE.Mesh(
      new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2).translate(0, 0, 0.5), // починається в z=0, тягнеться вперед
      new THREE.MeshBasicMaterial({
        map: makePoolTexture(), color: HEAD_COLOR, ...GLOW,
        transparent: true, depthWrite: false, opacity: 0,
      })
    );
    this.pool.position.set(0, L * 0.004, p.frontZ - L * 0.05);
    this.pool.renderOrder = 4;
    this.pool.visible = false;
    this.add(this.pool);

    // ---------- Задні ліхтарі: габарити/стоп + задній хід ----------
    this.tails = p.tail.map((pos) => {
      const red = new THREE.Sprite(new THREE.SpriteMaterial({
        map: glowTex, color: TAIL_COLOR, ...GLOW,
        transparent: true, depthWrite: false, opacity: 0,
      }));
      red.position.copy(pos);
      red.position.z -= L * 0.01;

      const white = new THREE.Sprite(red.material.clone());
      white.material.color = REVERSE_COLOR.clone();
      white.position.copy(red.position);
      white.position.x *= 0.75; // ліхтар заднього ходу ближче до центру

      this.add(red, white);
      return { red, white };
    });

    // Невелике червоне підсвічування землі ззаду при гальмуванні (лише справжнє світло)
    this.brakeLight = new THREE.PointLight(TAIL_COLOR, 0, 0, 2);
    this.brakeLight.position.set(0, p.tail[0].y, p.tail[0].z - L * 0.1);
    this.add(this.brakeLight);

    this.apply();
  }

  setMode(mode) {
    this.mode = mode;
    this.apply();
  }

  cycle() {
    this.setMode((this.mode + 1) % 3);
    return this.mode;
  }

  // Машина збільшилась у s разів — світло з decay=2 слабне з квадратом відстані,
  // тож силу джерел множимо на s², щоб освітленість виглядала однаково
  setSizeScale(s) {
    this.sizeScale = s;
    this.apply();
  }

  // Пляма на землі потрібна лише в AR (в режимі перегляду підлогу освітлюють SpotLight)
  setGroundPool(enabled) {
    this.poolEnabled = enabled;
    this.apply();
  }

  // Щокадру: плавно вмикаємо стоп-сигнали / задній хід
  update(dt, { braking, reversing }) {
    const k = Math.min(1, dt * 12);
    this.braking += ((braking ? 1 : 0) - this.braking) * k;
    this.reversing += ((reversing ? 1 : 0) - this.reversing) * k;
    this.applyTail();
  }

  apply() {
    const L = this.p.carLength;
    const on = this.mode !== LIGHTS_OFF;
    const b = BEAM[this.mode] || BEAM[LIGHTS_LOW];
    const s2 = this.sizeScale * this.sizeScale;

    for (const m of this.lensMaterials) m.emissiveIntensity = on ? (this.mode === LIGHTS_HIGH ? 6 : 4) : 0;

    for (const h of this.heads) {
      h.halo.material.opacity = on ? 0.9 : 0;
      h.halo.scale.setScalar(L * 0.28 * b.halo);
      h.halo.visible = on;

      // Куди світить: вперед на reach довжин машини, трохи вниз (ближнє — на дорогу)
      const lampY = h.lamp.position.y;
      const target = new THREE.Vector3(h.lamp.position.x * 0.3, lampY * (1 - b.aimDown), L * b.reach);
      const dir = target.clone().normalize();
      h.cone.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), dir);
      const len = L * b.reach;
      const radius = len * Math.tan(THREE.MathUtils.degToRad(b.angle / 2));
      h.cone.scale.set(radius, radius, len);
      h.cone.material.uniforms.uOpacity.value = b.cone;
      h.cone.visible = on;

      h.spot.angle = THREE.MathUtils.degToRad(b.angle);
      h.spot.target.position.copy(target);
      h.spot.intensity = on ? b.spot * 1.3 * s2 : 0;
    }

    // Пляма на землі: ширша для ближнього, довша для дальнього
    this.pool.scale.set(L * (this.mode === LIGHTS_HIGH ? 1.6 : 2.2), 1, L * b.reach * 1.1);
    this.pool.material.opacity = b.pool;
    this.pool.visible = on && this.poolEnabled;

    this.applyTail();
  }

  applyTail() {
    const L = this.p.carLength;
    const parking = this.mode !== LIGHTS_OFF ? 0.35 : 0; // габарити горять разом з фарами
    const red = Math.max(parking, this.braking);          // стоп-сигнал яскравіший

    for (const m of this.tailMaterials) m.emissiveIntensity = red * 4;
    for (const t of this.tails) {
      t.red.material.opacity = red * 0.9;
      t.red.scale.setScalar(L * (0.12 + 0.1 * this.braking));
      t.red.visible = red > 0.01;
      t.white.material.opacity = this.reversing * 0.9;
      t.white.scale.setScalar(L * 0.12);
      t.white.visible = this.reversing > 0.01;
    }
    this.brakeLight.intensity = this.braking * 0.6 * this.sizeScale * this.sizeScale;
  }
}

// ---------------------------------------------------------------------------
// Текстури й матеріали (генеруються в коді — жодних файлів)
// ---------------------------------------------------------------------------

// Радіальний градієнт: яскраве ядро + м'який ореол.
// Рахуємо попіксельно, а не createRadialGradient: Safari "дизерить" canvas-градієнти —
// підмішує шум окремо в R, G, B, і в AR це видно як різнокольорові крапки.
function makeGlowTexture() {
  const size = 128;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d');
  const img = g.createImageData(size, size);
  const stops = [[0, 1], [0.12, 0.85], [0.35, 0.25], [1, 0]];
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      const r = Math.hypot(px + 0.5 - size / 2, py + 0.5 - size / 2) / (size / 2);
      let a = 0;
      for (let k = 1; k < stops.length; k++) {
        const [r0, a0] = stops[k - 1], [r1, a1] = stops[k];
        if (r <= r1) { a = a0 + (a1 - a0) * (r - r0) / (r1 - r0); break; }
      }
      const i = (py * size + px) * 4;
      img.data[i] = img.data[i + 1] = img.data[i + 2] = 255;
      img.data[i + 3] = Math.round(Math.max(0, a) * 255);
    }
  }
  g.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

// Пляма світла фар на землі: дві "пелюстки" від лівої і правої фари,
// що розширюються вперед, яскраві в середині і з різкою дальньою межею (як у ближнього світла)
function makePoolTexture() {
  const W = 128, H = 256;
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const g = c.getContext('2d');
  const img = g.createImageData(W, H);
  for (let py = 0; py < H; py++) {
    // t: 0 — біля машини, 1 — найдальша точка.
    // CanvasTexture має flipY, тож верхній рядок картинки (py=0) потрапляє на v=1 — це край біля машини
    const t = py / (H - 1);
    const spread = 0.13 + 0.45 * t;                         // промінь швидко розширюється
    const along = smooth(0, 0.05, t) * (1 - smooth(0.8, 1, t)); // старт одразу біля бампера, різкий кінець
    const fade = 1 - 0.55 * t;                              // далі — тьмяніше
    for (let px = 0; px < W; px++) {
      const x = px / (W - 1) - 0.5;
      let v = 0;
      for (const lx of [-0.2, 0.2]) {
        const d = (x - lx * (1 - 0.8 * t)) / spread;        // промені зливаються в одну пляму вдалині
        v += Math.exp(-d * d * 2.2);
      }
      v = Math.min(1, v * 0.6) * along * fade;
      const i = (py * W + px) * 4;
      img.data[i] = img.data[i + 1] = img.data[i + 2] = 255;
      img.data[i + 3] = Math.round(v * 255);
    }
  }
  g.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

// Конус довжиною 1 і радіусом 1 на дальньому кінці, вузький біля фари, уздовж +Z
function makeConeGeometry() {
  const geo = new THREE.CylinderGeometry(1, 0.04, 1, 32, 1, true); // верх широкий, низ вузький
  geo.translate(0, 0.5, 0);          // низ (біля фари) — в 0
  geo.rotateX(Math.PI / 2);          // вісь Y → Z
  return geo;
}

// Шейдер променя: згасає з відстанню і на краях (виглядає як світло в повітрі)
function makeBeamMaterial() {
  return new THREE.ShaderMaterial({
    uniforms: {
      uColor: { value: HEAD_COLOR.clone() },
      uOpacity: { value: 0.1 },
    },
    vertexShader: /* glsl */ `
      varying float vAlong;
      varying vec3 vNormal;
      varying vec3 vViewDir;
      void main() {
        vAlong = uv.y; // 0 — біля фари, 1 — дальній кінець
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vViewDir = normalize(-mv.xyz);
        vNormal = normalize(normalMatrix * normal);
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      uniform float uOpacity;
      varying float vAlong;
      varying vec3 vNormal;
      varying vec3 vViewDir;
      void main() {
        float fadeLen = pow(1.0 - vAlong, 2.0) * smoothstep(0.0, 0.05, vAlong);
        float edge = pow(abs(dot(normalize(vNormal), normalize(vViewDir))), 1.5); // м'які краї
        float a = uOpacity * fadeLen * edge;
        gl_FragColor = vec4(uColor, a);
      }
    `,
    transparent: true,
    depthWrite: false,
    ...GLOW,
    side: THREE.DoubleSide,
  });
}

function smooth(a, b, x) {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}
