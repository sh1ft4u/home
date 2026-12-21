/* Сторінки кейсів (cases/demos/*, cases/rooms/*): запуск демо в iframe, таймер, код доступу до кімнат.
   ВАЖЛИВО: таймер і накладка — лише зручність для відвідувача, їх можна прибрати в консолі браузера.
   Справжнє обмеження демо — у самій збірці демо (див. embed/README.md); посилання на закриті кімнати
   в HTML не потрапляє взагалі: його повертає сервер після перевірки коду. */
(() => {
  const D = JSON.parse(document.getElementById('case-data').textContent);
  const $ = s => document.querySelector(s);
  const body = $('#frame-body'), left = $('#left'), fs = $('#fs');
  let timer = 0;

  const safe = u => { try { const x = new URL(u, location.href); return /^https?:$/.test(x.protocol) ? x.href : ''; } catch { return ''; } };
  const stop = () => { clearInterval(timer); timer = 0; };
  const clear = () => body.querySelectorAll('iframe,.frame-start,.frame-over').forEach(e => e.remove());

  function mount(url) {
    const src = safe(url);
    if (!src) return false;
    clear();
    const f = document.createElement('iframe');
    f.title = D.title;
    f.setAttribute('allow', 'fullscreen; autoplay; clipboard-write');
    f.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-forms allow-popups allow-pointer-lock');
    f.src = src;
    body.append(f);
    fs.hidden = false;
    return true;
  }

  function over() {
    const f = body.querySelector('iframe');
    if (f) f.src = 'about:blank';
    const box = document.createElement('div');
    box.className = 'frame-over';
    const h = document.createElement('h3'); h.textContent = 'Час демо завершено';
    const p = document.createElement('p'); p.textContent = 'Сподобалось? Повна версія має увесь функціонал без обмежень.';
    const row = document.createElement('div'); row.className = 'row'; row.style.justifyContent = 'center';
    if (D.cta) {
      const a = document.createElement('a'); a.className = 'btn main'; a.href = D.cta; a.target = '_blank'; a.rel = 'noopener';
      a.textContent = D.ctaLabel || 'Отримати повну версію'; row.append(a);
    }
    const b = document.createElement('button'); b.type = 'button'; b.className = 'btn'; b.style.color = '#fff'; b.style.borderColor = '#fff';
    b.textContent = 'Почати знову'; b.onclick = () => run(); row.append(b);
    box.append(h, p, row);
    body.append(box);
  }

  function countdown(min) {
    stop();
    if (!min) { left.hidden = true; return; }
    const end = Date.now() + min * 60000;
    left.hidden = false;
    const tick = () => {
      const s = Math.max(0, Math.round((end - Date.now()) / 1000));
      left.textContent = 'Залишилось ' + Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
      if (!s) { stop(); over(); }
    };
    tick();
    timer = setInterval(tick, 1000);
  }

  function run() { if (mount(D.src)) countdown(D.minutes); }

  const start = $('#start');
  if (start) start.onclick = run;

  /* код доступу до закритої кімнати: адресу кімнати повертає сервер (scripts/rooms-access.gs) */
  const form = $('#gate');
  if (form) {
    const msg = $('#gate-msg'), key = 'room:' + D.slug;
    const go = async code => {
      msg.textContent = 'Перевіряю…';
      try {
        const r = await fetch(D.api, { method: 'POST', body: JSON.stringify({ action: 'room', slug: D.slug, code }) });
        const j = await r.json();
        if (!j.ok) throw new Error(j.error || 'code');
        if (!mount(j.url)) throw new Error('url');
        try { sessionStorage.setItem(key, code); } catch {}
      } catch (e) {
        msg.textContent = e.message === 'code' ? 'Невірний код доступу.' : e.message === 'expired' ? 'Термін доступу закінчився.' : e.message === 'limit' ? 'Забагато спроб. Спробуйте за хвилину.' : 'Не вдалося перевірити код. Спробуйте пізніше.';
        try { sessionStorage.removeItem(key); } catch {}
      }
    };
    form.onsubmit = e => { e.preventDefault(); const c = form.elements.code.value.trim(); if (c) go(c); };
    try { const s = sessionStorage.getItem(key); if (s) go(s); } catch {}
  }

  if (fs) fs.onclick = () => { const f = body.requestFullscreen || body.webkitRequestFullscreen; if (f) f.call(body); };

  /* поява блоків */
  const els = document.querySelectorAll('.rv');
  if (!('IntersectionObserver' in window)) els.forEach(e => e.classList.add('in'));
  else {
    const io = new IntersectionObserver(es => es.forEach(e => { if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); } }), { rootMargin: '0px 0px -6% 0px' });
    els.forEach(e => io.observe(e));
  }
})();
