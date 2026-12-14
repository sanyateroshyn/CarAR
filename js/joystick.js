// Простий віртуальний джойстик на Pointer Events.
// joystick.value -> { x, y } у діапазоні -1..1 (x: вправо +, y: вгору +)

export class Joystick {
  constructor(baseEl) {
    this.base = baseEl;
    this.knob = baseEl.querySelector('.knob');
    this.value = { x: 0, y: 0 };
    this.pointerId = null;

    baseEl.addEventListener('pointerdown', (e) => this.onDown(e));
    baseEl.addEventListener('pointermove', (e) => this.onMove(e));
    baseEl.addEventListener('pointerup', (e) => this.onUp(e));
    baseEl.addEventListener('pointercancel', (e) => this.onUp(e));
  }

  onDown(e) {
    if (this.pointerId !== null) return;
    this.pointerId = e.pointerId;
    // Захоплюємо палець: рухи поза колом все одно приходять сюди
    this.base.setPointerCapture(e.pointerId);
    this.onMove(e);
  }

  onMove(e) {
    if (e.pointerId !== this.pointerId) return;

    const rect = this.base.getBoundingClientRect();
    const radius = rect.width / 2;
    let dx = e.clientX - (rect.left + radius);
    let dy = e.clientY - (rect.top + radius);

    // Обмежуємо ручку межами кола
    const dist = Math.hypot(dx, dy);
    if (dist > radius) {
      dx = (dx / dist) * radius;
      dy = (dy / dist) * radius;
    }

    this.knob.style.transform = `translate(${dx}px, ${dy}px)`;
    // На екрані Y росте вниз, тому інвертуємо: вгору = +1
    this.value.x = dx / radius;
    this.value.y = -dy / radius;
  }

  onUp(e) {
    if (e.pointerId !== this.pointerId) return;
    this.pointerId = null;
    this.knob.style.transform = '';
    this.value.x = 0;
    this.value.y = 0;
  }
}
