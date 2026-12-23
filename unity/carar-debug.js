// Діагностика з телефона: лише з ?debug щосекунди надсилає на свій сервер (POST debug) швидкодію й консоль.
// Має бути перед рушіями: міряє їхні кадри. Знімків камери не надсилає. Сервер не приймає — вимикається.
(function () {
  if (!new URLSearchParams(location.search).has('debug')) return;
  const session = Math.random().toString(36).slice(2, 7);
  let log = [];
  let frames = 0, last = 0, longest = 0, work = 0, longestWork = 0, frameWork = 0;
  let loops = {}, waits = {}, draws = 0;

  const add = (level, args) => {
    if (log.length < 100) log.push(level + ': ' + args.map((a) => a?.stack || (typeof a === 'object' ? JSON.stringify(a) : String(a))).join(' ').slice(0, 600));
  };
  for (const level of ['warn', 'error']) {
    const original = console[level];
    console[level] = (...args) => { try { add(level, args); } catch { /* об'єкт не серіалізується */ } original.apply(console, args); };
  }
  addEventListener('error', (e) => add('error', [e.message, e.filename + ':' + e.lineno]));
  addEventListener('unhandledrejection', (e) => add('rejection', [e.reason]));

  // Скільки триває робота кожного циклу кадру (Unity, 8th Wall)
  const raf = window.requestAnimationFrame.bind(window);
  window.requestAnimationFrame = (callback) => raf((t) => {
    const from = performance.now();
    try { callback(t); } finally {
      const ms = performance.now() - from;
      const name = callback.name || String(callback).replace(/\s+/g, ' ').slice(0, 50);
      loops[name] = (loops[name] || 0) + ms;
      frameWork += ms;
    }
  });
  raf(function tick(t) {
    if (last) longest = Math.max(longest, t - last);
    last = t;
    frames++;
    work += frameWork;
    longestWork = Math.max(longestWork, frameWork);
    frameWork = 0;
    raf(tick);
  });

  // Виклики WebGL, на яких браузер може чекати відеокарту
  for (const type of [window.WebGLRenderingContext, window.WebGL2RenderingContext]) {
    if (!type) continue;
    for (const name of ['getParameter', 'getError', 'finish', 'readPixels', 'getBufferSubData', 'clientWaitSync', 'checkFramebufferStatus', 'texImage2D', 'texSubImage2D']) {
      const original = Object.getOwnPropertyDescriptor(type.prototype, name)?.value;
      if (!original) continue;
      type.prototype[name] = function (...args) {
        const from = performance.now();
        try { return original.apply(this, args); } finally {
          const w = (waits[name] ||= [0, 0]);
          w[0]++;
          w[1] += performance.now() - from;
        }
      };
    }
    for (const name of ['drawElements', 'drawArrays', 'drawElementsInstanced', 'drawArraysInstanced']) {
      const original = Object.getOwnPropertyDescriptor(type.prototype, name)?.value;
      if (original) type.prototype[name] = function (...args) { draws++; return original.apply(this, args); };
    }
  }

  const round = (x) => Math.round(x * 100) / 100;
  let since = performance.now();
  const timer = setInterval(async () => {
    const now = performance.now(), n = Math.max(frames, 1);
    const size = (id) => { const c = document.getElementById(id); return c ? c.width + 'x' + c.height : null; };
    const report = {
      session, t: Math.round(now / 1000),
      fps: round(frames * 1000 / (now - since)),
      longestFrameMs: round(longest), workMs: round(work / n), longestWorkMs: round(longestWork),
      loopsMs: Object.fromEntries(Object.entries(loops).map(([k, v]) => [k, round(v / n)])),
      glWaits: Object.fromEntries(Object.entries(waits).map(([k, [c, ms]]) => [k, [round(c / n), round(ms / n)]])), // на кадр: разів, мс
      draws: round(draws / n),
      unity: size('unity-canvas'), xr8: size('xr8-canvas'), dpr: devicePixelRatio, scale: window.CarARQuality?.scale,
      ar: !!window.CarAR?.running, tracking: window.CarAR?.trackingReason, arFrames: window.CarAR?.frames, visible: document.visibilityState,
      status: document.getElementById('status')?.textContent, log,
    };
    if (now < 3000) report.ua = navigator.userAgent;
    since = now; log = []; loops = {}; waits = {};
    frames = draws = longest = work = longestWork = 0;
    try {
      const r = await fetch('debug', { method: 'POST', body: JSON.stringify(report) });
      if (r.status === 404 || r.status === 405 || r.status === 501) clearInterval(timer);
    } catch { /* зв'язок зник — спробуємо за секунду */ }
  }, 1000);
})();
