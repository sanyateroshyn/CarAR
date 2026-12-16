// Список машинок — для кожної вгорі екрана є своя кнопка.
//
// Щоб додати нову:
//   1. Сконвертуй модель: tools/convert_car.py (див. README) → models/<назва>.glb
//   2. Заповни для неї запис нижче: файл і назви матеріалів (їх видно в Blender
//      або в консолі браузера: carAR.car.listMaterials()).
//   Поки файлу нема — замість моделі показується машинка з примітивів.
//
// Поля:
//   name       — повна назва (у підказках)
//   short      — підпис на кнопці вибору
//   url        — шлях до GLB (null — машинка з примітивів)
//   headlights — матеріали скла фар (і рефлекторів за ним): вони світяться, по них шукаються центри фар
//   taillights — матеріали задніх ліхтарів
//   windows    — матеріали скла вікон, які треба затонувати
//   windowTint — сила тонування: 0 — прозоре, 1 — повністю чорне (за замовчуванням 0.92)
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
];
