// Роздільність шару Unity в AR: якщо телефон не встигає, знижується сходинками й назад не росте — щоб картинка не мерехтіла.
// iPhone з машиною в кадрі: 2 → 50–52 кадри, 1.6 → 55–57.
(function () {
  const STEPS = [2, 1.6, 1.3];
  const TARGET = 54;    // кадрів за секунду
  const SLOW = 3;       // секунд поспіль нижче цілі — час знижувати

  window.CarARQuality = {
    scale: null,
    start(instance) {
      const forced = Number(new URLSearchParams(location.search).get('scale')); // ?scale=1.5 — для проб
      const set = (scale) => { this.scale = instance.Module.devicePixelRatio = Math.min(devicePixelRatio, scale); };
      set(forced || STEPS[0]);
      if (forced || devicePixelRatio < STEPS[1]) return;

      let step = 0, frames = 0, since = performance.now(), slow = 0;
      const tick = (now) => {
        frames++;
        if (now - since >= 1000) {
          const fps = frames * 1000 / (now - since);
          const paused = now - since > 1500; // вкладка була згорнута
          frames = 0;
          since = now;
          if (!CarAR.running || paused || fps >= TARGET) slow = 0;
          else slow++;
          if (slow === SLOW) {
            slow = 0;
            set(STEPS[++step]);
            if (step === STEPS.length - 1) return;
          }
        }
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    },
  };
})();
