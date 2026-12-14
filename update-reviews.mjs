import {writeFile, readFile} from 'node:fs/promises';

const get = async path => {
  const res = await fetch('https://api.freelancehunt.com/v2' + path, {
    headers: {Authorization: `Bearer ${process.env.FH_TOKEN?.trim()}`}
  });
  const body = await res.text();
  console.log(path, res.status);
  if (!res.ok) console.log(body.slice(0, 500));
  return res.ok ? JSON.parse(body) : null;
};

// Шукає оцінку у відомих полях або рахує середнє з об'єкта grades
const rating = a => {
  for (const k of ['average_grade', 'rating', 'grade', 'mark', 'score']) {
    const n = Number(a[k]);
    if (typeof a[k] !== 'object' && Number.isFinite(n) && n > 0) return Math.round(n * 10) / 10;
  }
  const g = a.grades ?? a.ratings;
  if (g && typeof g === 'object') {
    const nums = Object.values(g).map(Number).filter(n => Number.isFinite(n) && n > 0);
    if (nums.length) return Math.round(nums.reduce((s, n) => s + n, 0) / nums.length * 10) / 10;
  }
  return null;
};


// --- Автопереклад ---
// Українським вважаємо текст з літерами і/ї/є/ґ (або без жодних літер)
const isUk = t => /[іїєґ]/i.test(t) || !/[a-zа-яё]/i.test(t);

const translate = async text => {
  const url = 'https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=uk&dt=t&q=' + encodeURIComponent(text);
  const res = await fetch(url);
  if (!res.ok) throw new Error('translate ' + res.status);
  const j = await res.json();
  const out = j[0].map(x => x[0]).join('').trim();
  if (!out) throw new Error('порожній переклад');
  return out;
};

// Кеш: щоб не перекладати той самий відгук щодня
let old = [];
try { old = JSON.parse(await readFile('reviews.json', 'utf8')); } catch {}
const cache = new Map(old.filter(o => o.translated).map(o => [o.originalTitle + '\n' + o.original, o]));

const build = async a => {
  const original = a.comment.trim();
  const originalTitle = a.project?.name || '';
  let title = originalTitle || 'Відгук замовника', text = original, translated = false;
  const cached = cache.get(originalTitle + '\n' + original);
  if (cached) {
    ({title, text} = cached); translated = true;
  } else {
    try {
      if (!isUk(original)) { text = await translate(original); translated = true; }
      if (originalTitle && !isUk(originalTitle)) { title = await translate(originalTitle); translated = true; }
    } catch (e) {
      console.log('Переклад не вдався:', e.message);
      title = originalTitle || 'Відгук замовника'; text = original; translated = false;
    }
  }
  return {title, text, rating: rating(a), date: a.published_at, translated, original, originalTitle};
};

const me = await get('/my/profile');
if (!me) throw new Error('Не вдалося отримати профіль');

const reviews = await get(`/freelancers/${me.data.id}/reviews`) ?? await get('/my/reviews');
if (!reviews) throw new Error('Не вдалося отримати відгуки');

// Для діагностики: які поля є у відгуку (без тексту)
const {comment, ...rest} = reviews.data[0]?.attributes ?? {};
console.log('Поля відгуку:', JSON.stringify(rest).slice(0, 800));

const picked = reviews.data
  .map(r => r.attributes)
  .filter(a => a.comment && !a.is_pending && a.comment.trim().length >= 40 && !/-{3,}/.test(a.comment))
  .sort((a, b) => new Date(b.published_at) - new Date(a.published_at))
  .slice(0, 3);

const list = [];
for (const a of picked) list.push(await build(a));

if (!list.length) throw new Error('Відгуків з текстом не знайдено');
await writeFile('reviews.json', JSON.stringify(list, null, 2));
console.log('Збережено:', list.length, 'оцінки:', list.map(l => l.rating).join(', '), 'переклад:', list.map(l => l.translated).join(', '));
