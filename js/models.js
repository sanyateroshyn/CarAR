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
//                позначені extras kits / hood (див. tools/convert_mps.py); перший у списку — за замовчуванням.
//                Усі поля необов'язкові: лише { paintMaterial, colors } — тоді в панелі тільки ряд "Колір".
//                defaultColor — колір на старті (інакше перший); pearl: true — перламутрова фарба; kits[].wide + wideTrack — винести колеса для широкого кузова
//   openDoors  — false: не відчиняти двері, навіть якщо вони є в моделі (кнопки "Двері" не буде)
// Якщо headlights/taillights не знайдено — фари ставляться приблизно за габаритами моделі.

// Кольори для панелі "Тюнінг" — однакові для всіх машинок: синій, червоний, білий, чорний (перламутрові)
const COLORS = ['#1b3a8c', '#c41e3a', '#f2f2f2', '#111111'];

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
    tuning: { paintMaterial: 'Body', pearl: true, colors: COLORS, defaultColor: '#c41e3a' }, // лише колір; рідний — червоний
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
    tuning: { paintMaterial: 'body', pearl: true, colors: COLORS, defaultColor: '#c41e3a' },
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
    openDoors: false, // двері й багажник у моделі є, але не відчиняються
    tuning: {
      kits: [
        { id: 'KIT00', label: 'Сток' },
        { id: 'KIT01', label: '1' },
        { id: 'KIT02', label: '2' },
        { id: 'KIT03', label: '3' },
      ],
      hoods: [
        { id: 'KIT00', label: 'Сток' },
        { id: 'STYLE01', label: '1' },
        { id: 'STYLE02', label: '2' },
        { id: 'STYLE03', label: '3' },
      ],
      paintMaterial: 'paint',
      pearl: true, // перламутр: лак + переливи кольору під різними кутами
      colors: COLORS,
    },
  },
];
