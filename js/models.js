// Список машинок — для кожної вгорі екрана є своя кнопка.
//
// Щоб додати нову:
//   1. Сконвертуй модель: tools/convert_car.py (див. README) → models/<назва>.glb
//   2. Заповни для неї запис нижче: файл і назви матеріалів (їх видно в Blender
//      або в консолі браузера: carAR.car.listMaterials()).
//
// Поля:
//   name       — повна назва (у підказках)
//   short      — підпис на кнопці вибору
//   url        — шлях до GLB
//   headlights — матеріали скла фар (і рефлекторів за ним): вони світяться, по них шукаються центри фар
//   taillights — матеріали задніх ліхтарів
//   windows    — матеріали скла вікон, які треба затонувати
//   windowTint — сила тонування: 0 — прозоре, 1 — повністю чорне (за замовчуванням 0.92)
//   tuning     — (необов'язково) панель "Тюнінг": обвіси, капоти й кольори. Деталі-варіанти в GLB
//                позначені extras kits / hood (див. tools/convert_mps.py); перший у списку — за замовчуванням
// Якщо headlights/taillights не знайдено — фари ставляться приблизно за габаритами моделі.

export const CAR_MODELS = [
  {
    id: 'rx7',
    name: 'Mazda RX7',
    short: 'RX-7',
    url: 'models/rx7.glb',
    headlights: ['Glass 2', 'Chrome'],
    taillights: ['Brakelamp'],
    windows: ['Window Glass'],
    windowTint: 0.92, // салону не видно
  },
  {
    id: 'car2',
    name: 'Mazda CX-5',
    short: 'CX-5',
    url: 'models/car2.glb', // з CarModel/Car2/mazda_cx-5.glb через tools/convert_cx5.py
    headlights: ['glass0'],
    taillights: ['r_glass'],
    windows: ['d_glass', 'r_glass0'],
    windowTint: 0.15, // легке тонування — салон видно
  },
  {
    id: 'mps',
    name: 'Mazda 3 MPS',
    short: 'MPS',
    url: 'models/mps.glb', // CarModel/MPS/mps.glb (4 двері + багажник) через tools/patch_mps.py
    headlights: ['head_glass', 'head_reflector_kit00_headlight_on'],
    taillights: ['tail_lamp_kit00_brakelight_off'],
    windows: ['window'],
    windowTint: 0.6,
    tuning: {
      kits: [
        { id: 'KIT00', label: 'Сток' },
        { id: 'KIT01', label: '1' },
        { id: 'KIT02', label: '2' },
        { id: 'KIT03', label: '3' },
        { id: 'KIT04', label: '4' },
        { id: 'KITW01', label: 'W1', wide: true }, // широкий кузов
        { id: 'KITW02', label: 'W2', wide: true },
        { id: 'KITW03', label: 'W3', wide: true },
        { id: 'KITW04', label: 'W4', wide: true },
      ],
      wideTrack: 0.04, // м — на скільки виносити колеса з широким кузовом
      hoods: [
        { id: 'KIT00', label: 'Сток' },
        ...[1, 2, 3, 4, 5, 6, 7, 8].map((n) => ({ id: `STYLE0${n}`, label: String(n) })),
      ],
      paintMaterial: 'paint',
      colors: ['#1b3a8c', '#c41e3a', '#f2f2f2', '#1a1a1a', '#8c9198', '#ff6a00', '#ffd21f', '#2f8f4e', '#ff0a87'],
    },
  },
];
