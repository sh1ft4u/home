/* Бейджі авторів відгуків. Назви, емодзі й пояснення змінюються тут. */
(() => {
const BADGES = {
  // покупці крамниці (ключі надсилає скрипт таблиці)
  first:     ['🌱', 'Перше знайомство', 'Перша покупка в ШІFT.Освіта'],
  repeat:    ['🔁', 'Знову з нами', 'Повторний покупець: 2–4 покупки'],
  regular:   ['⭐', 'Постійний покупець', 'Від 5 покупок матеріалів'],
  legend:    ['👑', 'Легенда ШІFT', '10 і більше покупок'],
  top:       ['💎', 'Топ-покупець', 'Придбав(ла) матеріалів на найбільшу суму'],
  collector: ['🧺', 'Колекціонер', '5 і більше різних матеріалів у колекції'],
  // замовники на фрилансі (рахуються з відгуків на сайті)
  back:      ['🔁', 'Повернувся знову', 'Двоє замовлень: співпраця сподобалась'],
  loyal:     ['🤝', 'Постійний замовник', '3–4 замовлення'],
  partner:   ['👑', 'Партнер команди', '5 і більше замовлень'],
  big:       ['💎', 'Найбільші проєкти', 'Найбільший сумарний бюджет серед замовників']
};

// замовники з фрилансу: однакове ім'я = одна людина
function mark(list) {
  const who = new Map();
  (list || []).forEach(v => {
    const name = String((v.author || {}).name || '').trim();
    if (v.manual || !name || !/^(фриланс|freelance)/i.test(String(v.category || ''))) return;
    const g = who.get(name) || { items: [], sum: 0 }, b = v.budget;
    g.items.push(v);
    if (b && (!b.currency || b.currency === 'UAH')) g.sum += Number(b.amount) || 0;
    who.set(name, g);
  });
  const top = [...who.values()].sort((a, b) => b.sum - a.sum)[0];
  who.forEach(g => {
    const n = g.items.length, keys = [];
    if (n >= 5) keys.push('partner'); else if (n >= 3) keys.push('loyal'); else if (n === 2) keys.push('back');
    if (g === top && g.sum > 0) keys.push('big');
    g.items.forEach(v => { v.badges = keys; });
  });
  return list;
}

// одна підказка на всю сторінку: не обрізається карткою і працює від дотику
let tip;
const hide = () => { if (tip) tip.hidden = true; };
function show(chip) {
  if (!tip) { tip = document.createElement('div'); tip.className = 'sb-tip'; tip.setAttribute('role', 'tooltip'); document.body.append(tip); }
  tip.textContent = chip.dataset.tip;
  tip.hidden = false;
  const r = chip.getBoundingClientRect(), w = tip.offsetWidth, h = tip.offsetHeight;
  tip.style.left = Math.max(8, Math.min(r.left + r.width / 2 - w / 2, document.documentElement.clientWidth - w - 8)) + 'px';
  tip.style.top = (r.top - h - 8 < 8 ? r.bottom + 8 : r.top - h - 8) + 'px';
}
addEventListener('scroll', hide, { passive: true, capture: true });
// обробники на сторінці, а не на кнопці: карусель копіює картки без обробників
const chipOf = e => e.target.closest && e.target.closest('.sb');
['mouseover', 'focusin', 'click'].forEach(t => document.addEventListener(t, e => { const c = chipOf(e); if (c) show(c); else if (t === 'click') hide(); }));
['mouseout', 'focusout'].forEach(t => document.addEventListener(t, e => { if (chipOf(e)) hide(); }));

function row(keys) {
  const found = (Array.isArray(keys) ? keys : []).filter(k => Object.hasOwn(BADGES, k));
  if (!found.length) return '';
  const box = document.createElement('div');
  box.className = 'sb-row';
  found.forEach(k => {
    const [icon, title, text] = BADGES[k], chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'sb sb-' + k;
    chip.textContent = icon + ' ' + title;
    chip.dataset.tip = text;
    chip.setAttribute('aria-label', title + ': ' + text);
    box.append(chip);
  });
  return box;
}

const style = document.createElement('style');
style.textContent = '.sb-row{display:flex;flex-wrap:wrap;gap:6px;margin-top:7px}' +
  '.sb{padding:3px 10px;border:1px solid #F59E0B66;border-radius:99px;background:#FEF3C7;color:#92400E;font:600 12px/1.5 Inter,system-ui,sans-serif;cursor:help}' +
  '.sb-first,.sb-back,.sb-repeat{border-color:#10B98155;background:#D1FAE5;color:#065F46}' +
  '.sb-top,.sb-big{border-color:#6366F155;background:#E0E7FF;color:#3730A3}' +
  '.sb-tip{position:fixed;z-index:10000;max-width:240px;padding:8px 12px;border-radius:10px;background:#24164A;color:#fff;font:400 13px/1.45 Inter,system-ui,sans-serif;pointer-events:none;box-shadow:0 8px 24px #0004}.sb-tip[hidden]{display:none}';
document.head.append(style);
window.ShiftBadges = { mark, row };
})();
