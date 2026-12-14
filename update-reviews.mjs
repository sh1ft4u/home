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



// Оцінка: якщо API віддає шкалу 10, переводимо на 5 (як на Freelancehunt)
const to5 = n => n == null ? null : Math.round((n > 5 ? n / 2 : n) * 10) / 10;

const web = u => typeof u === 'string' && /^https:\/\/(www\.)?freelancehunt\.com\//.test(u) ? u : '';

// Автор відгуку: ім'я, аватарка, профіль
const person = a => {
  const p = a.from ?? a.employer ?? a.client ?? a.author ?? a.user ?? {};
  const name = [p.first_name, p.last_name].filter(Boolean).join(' ') || p.name || p.login || '';
  const av = p.avatar;
  const avatar = typeof av === 'string' ? av : (av?.large?.url ?? av?.small?.url ?? av?.url ?? '');
  const url = web(p.url) || web(p.links?.self?.web) || web(p.profile_url);
  return {name, avatar: /^https:\/\//.test(avatar) ? avatar : '', url};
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

const build = async r => {
  const a = r.attributes;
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
  const source = web(r.links?.self?.web) || web(a.links?.self?.web) || web(a.project?.url) || web(a.project?.links?.self?.web) || 'https://freelancehunt.com/freelancer/oleg_chingaev.html#reviews';
  const b = a.project?.budget;
  const budget = Number(b?.amount) > 0 ? {amount: Number(b.amount), currency: b.currency || 'UAH'} : null;
  return {title, text, budget, rating: to5(rating(a)), date: a.published_at, translated, original, originalTitle, author: person(a), source};
};

const me = await get('/my/profile');
if (!me) throw new Error('Не вдалося отримати профіль');

const reviews = await get(`/freelancers/${me.data.id}/reviews`) ?? await get('/my/reviews');
if (!reviews) throw new Error('Не вдалося отримати відгуки');

// Для діагностики: які поля є у відгуку (без тексту)
const {comment, ...rest} = reviews.data[0]?.attributes ?? {};
console.log('Поля відгуку:', JSON.stringify(rest).slice(0, 800));

const picked = reviews.data
  .filter(r => r.attributes.comment && !r.attributes.is_pending && r.attributes.comment.trim().length >= 40 && !/-{3,}/.test(r.attributes.comment))
  .sort((a, b) => new Date(b.attributes.published_at) - new Date(a.attributes.published_at))
  .slice(0, 3);

const list = [];
for (const r of picked) list.push(await build(r));
console.log('Автор першого відгуку:', JSON.stringify(list[0]?.author), 'джерело:', list[0]?.source);

if (!list.length) throw new Error('Відгуків з текстом не знайдено');
await writeFile('reviews.json', JSON.stringify(list, null, 2));
console.log('Збережено:', list.length, 'оцінки:', list.map(l => l.rating).join(', '), 'переклад:', list.map(l => l.translated).join(', '), 'бюджети:', list.map(l => l.budget?.amount ?? 'немає').join(', '));
