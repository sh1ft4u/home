import {writeFile, readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';

// ---------------------------------------------------------------- налаштування
const TOKEN = process.env.FH_TOKEN?.trim();
const API = 'https://api.freelancehunt.com/v2';
const OUT_FILE = 'reviews.json';
const CACHE_FILE = 'reviews-cache.json';
const CACHE_VERSION = 1;

const MAX_REVIEWS = Math.max(1, Number(process.env.REVIEWS_LIMIT) || 3);
const MIN_LEN = 40;
const HTTP_TIMEOUT = 15_000;      // мс, на один запит до API
const TR_TIMEOUT = 12_000;        // мс, на один запит до перекладача
const TR_RETRIES = 2;
const TR_CHUNK = 1200;            // символів на один запит перекладу
const CACHE_TTL_DAYS = 400;       // старіші записи кешу чистимо
const CACHE_MAX = 500;            // і не тримаємо більше, ніж треба

const PROFILE_WEB = 'https://freelancehunt.com/freelancer/oleg_chingaev.html#reviews';

if (!TOKEN) {
  throw new Error('Немає FH_TOKEN. Додайте секрет у Settings → Secrets and variables → Actions.');
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

// ------------------------------------------------------------------- HTTP-шар
/**
 * GET до API з таймаутом, одним-двома ретраями на 429/5xx і читанням Retry-After.
 * Повертає розпарсений JSON або null — скрипт не має падати на одному запиті.
 */
const get = async (path, attempt = 0) => {
  let res;
  try {
    res = await fetch(API + path, {
      headers: {
        Authorization: `Bearer ${TOKEN}`,
        Accept: 'application/json',
        'User-Agent': 'sift-reviews-bot'
      },
      signal: AbortSignal.timeout(HTTP_TIMEOUT),
      redirect: 'follow'
    });
  } catch (e) {
    if (attempt < TR_RETRIES) {
      await sleep(1000 * (attempt + 1));
      return get(path, attempt + 1);
    }
    console.log(path, e.name === 'TimeoutError' ? 'таймаут' : e.message);
    return null;
  }

  const body = await res.text();
  console.log(path, res.status);

  if ((res.status === 429 || res.status >= 500) && attempt < TR_RETRIES) {
    const ra = Number(res.headers.get('retry-after'));
    const wait = Number.isFinite(ra) && ra > 0 ? Math.min(ra * 1000, 15_000) : 1500 * (attempt + 1);
    console.log(`  ↳ чекаю ${wait} мс і повторюю`);
    await sleep(wait);
    return get(path, attempt + 1);
  }

  if (!res.ok) {
    console.log(body.slice(0, 500));
    return null;
  }

  try {
    return JSON.parse(body);
  } catch {
    console.log('Відповідь не є JSON:', body.slice(0, 200));
    return null;
  }
};

// --------------------------------------------------------------------- оцінка
/**
 * Freelancehunt показує оцінку за 5-бальною шкалою, а API віддає за 10-бальною.
 * Ділимо навпіл усе, що більше 5, і обмежуємо зверху 5.
 */
const to5 = n => {
  if (!Number.isFinite(n) || n <= 0) return null;
  const v = n > 5 ? n / 2 : n;
  return Math.round(Math.min(5, v) * 10) / 10;
};

/** Дістає число з скаляра або з типового об'єкта вигляду {value|amount|score}. */
const num = v => {
  if (v && typeof v === 'object') v = v.value ?? v.amount ?? v.score ?? v.average ?? null;
  if (v === null || v === undefined || v === '' || typeof v === 'boolean') return null;
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
};

const RATING_FIELDS = ['average_grade', 'average_rating', 'rating', 'grade', 'mark', 'score'];

/**
 * Об'єкт grades на Freelancehunt може бути двома різними речами:
 *   1) розподілом оцінок: {"5": 12, "4": 4, "3": 0} — ключ це оцінка, значення це кількість;
 *   2) розбивкою за критеріями: {"quality": 5, "deadline": 4}.
 * Перший випадок треба рахувати як зважене середнє, другий — як просте.
 * Просте усереднення кількостей (як було раніше) дає безглузде число.
 */
const ratingFromGrades = g => {
  if (!g || typeof g !== 'object') return null;
  const entries = Object.entries(g).map(([k, v]) => [Number(k), Number(v)]);
  const numeric = entries.filter(([k, v]) => Number.isFinite(k) && Number.isFinite(v) && k > 0 && v >= 0);

  if (numeric.length && numeric.every(([k, v]) => k <= 10 && Number.isInteger(v))) {
    const total = numeric.reduce((s, [, v]) => s + v, 0);
    if (total > 0) {
      return to5(numeric.reduce((s, [k, v]) => s + k * v, 0) / total);
    }
  }

  const values = entries.map(([, v]) => v).filter(v => Number.isFinite(v) && v > 0);
  if (values.length) return to5(values.reduce((s, v) => s + v, 0) / values.length);
  return null;
};

const rating = a => {
  for (const k of RATING_FIELDS) {
    const n = num(a[k]);
    if (n != null) return to5(n);
  }
  return ratingFromGrades(a.grades ?? a.ratings);
};

// ------------------------------------------------------------------ автор
const web = u => (typeof u === 'string' && /^https:\/\/(www\.)?freelancehunt\.com\//.test(u) ? u : '');

const firstOf = (...xs) => xs.find(x => x && typeof x === 'object') ?? {};

/**
 * Автор відгуку. Точні назви полів у відповіді API невідомі, тому пробуємо
 * типові місця плюс JSON:API-варіант із relationships. Якщо нічого не знайшлось —
 * на картці буде «Замовник» і кружечок «З» (це коректна деградація, не помилка).
 */
const person = (a, r) => {
  const p = firstOf(
    a.from_user, a.from, a.employer, a.client, a.author, a.user, a.customer, a.reviewer, a.review_author,
    r?.relationships?.from?.data?.attributes,
    r?.relationships?.author?.data?.attributes
  );

  const name = [p.first_name, p.last_name].filter(Boolean).join(' ').trim()
    || p.name || p.full_name || p.login || p.username || '';

  const av = p.avatar;
  const avatar = typeof av === 'string'
    ? av
    : (av?.large?.url ?? av?.medium?.url ?? av?.small?.url ?? av?.thumb?.url ?? av?.url ?? '');

  const url = web(p.url) || web(p.profile_url) || web(p.links?.self?.web) || web(p.links?.self);

  return {
    name: String(name).trim(),
    avatar: /^https:\/\//.test(avatar) ? avatar : '',
    url
  };
};

// ------------------------------------------------------------------ переклад
// Літери, яких немає в російській, і навпаки. Короткі українські фрази без
// і/ї/є/ґ («Дякую за роботу») свідомо відправляються на детекцію: якщо
// перекладач побачить uk, текст лишиться оригінальним і прапорець не ставиться.
const HAS_LETTER = /\p{L}/u;
const UK_ONLY = /[іїєґ]/i;
const RU_ONLY = /[ыэъё]/i;

const isUk = t => {
  const s = String(t ?? '');
  if (!HAS_LETTER.test(s)) return true;   // лише цифри/емодзі — перекладати нічого
  if (RU_ONLY.test(s)) return false;      // точно не українська
  return UK_ONLY.test(s);                 // решта — на розсуд детектора мови
};

/** Ріже довгий текст на шматки по реченнях, щоб не ловити 413 від перекладача. */
const chunk = (text, size = TR_CHUNK) => {
  if (text.length <= size) return [text];
  const parts = [];
  let buf = '';
  for (const piece of text.split(/(?<=[.!?…])\s+/)) {
    if ((buf + ' ' + piece).trim().length > size && buf) {
      parts.push(buf.trim());
      buf = piece;
    } else {
      buf = `${buf} ${piece}`.trim();
    }
  }
  if (buf) parts.push(buf.trim());
  return parts;
};

const translateOnce = async (text, attempt = 0) => {
  const url = 'https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=uk&dt=t&q='
    + encodeURIComponent(text);

  let res;
  try {
    res = await fetch(url, {
      headers: {'User-Agent': 'Mozilla/5.0 (compatible; sift-reviews-bot)'},
      signal: AbortSignal.timeout(TR_TIMEOUT)
    });
  } catch (e) {
    if (attempt < TR_RETRIES) {
      await sleep(800 * (attempt + 1));
      return translateOnce(text, attempt + 1);
    }
    throw new Error('мережа: ' + e.message);
  }

  if ((res.status === 429 || res.status >= 500) && attempt < TR_RETRIES) {
    const ra = Number(res.headers.get('retry-after'));
    const wait = Number.isFinite(ra) && ra > 0 ? Math.min(ra * 1000, 8000) : 1200 * (attempt + 1);
    await sleep(wait);
    return translateOnce(text, attempt + 1);
  }

  if (!res.ok) throw new Error('перекладач ' + res.status);

  const j = await res.json();

  // j[0] — масив сегментів, і в ньому бувають null: без ?. та Array.isArray
  // уся функція падала з TypeError на довгих текстах.
  const segments = Array.isArray(j?.[0]) ? j[0] : [];
  const out = segments.map(x => (Array.isArray(x) ? (x[0] ?? '') : '')).join('').trim();
  if (!out) throw new Error('порожній переклад');

  const detected = typeof j?.[2] === 'string' ? j[2].toLowerCase() : '';
  return {text: out, detected};
};

/** Переклад шматками + визначення мови. Повертає null, якщо переклад не потрібен. */
const translate = async source => {
  const chunks = chunk(source);
  const done = [];
  let detected = '';
  for (const c of chunks) {
    const r = await translateOnce(c);
    detected = detected || r.detected;
    done.push(r.text);
  }
  const out = done.join(' ').replace(/\s+/g, ' ').trim();
  return {text: out, detected};
};

// ---------------------------------------------------------------------- кеш
const keyOf = (...parts) => createHash('sha1').update(parts.join('\n')).digest('hex').slice(0, 16);

let cacheData = {version: CACHE_VERSION, items: {}};
let cacheDirty = false;

const loadCache = async () => {
  try {
    const raw = JSON.parse(await readFile(CACHE_FILE, 'utf8'));
    if (raw && typeof raw === 'object' && raw.items && typeof raw.items === 'object') {
      cacheData = {version: CACHE_VERSION, items: raw.items};
      console.log('Кеш:', Object.keys(cacheData.items).length, 'записів');
      return;
    }
  } catch {
    // файлу немає — спробуємо мігрувати зі старого reviews.json
  }

  // Міграція: раніше кеш лежав усередині reviews.json. Забираємо те, що там було.
  try {
    const old = JSON.parse(await readFile(OUT_FILE, 'utf8'));
    if (Array.isArray(old)) {
      let n = 0;
      for (const o of old) {
        if (!o?.original) continue;
        cacheData.items[keyOf(o.originalTitle || '', o.original)] = {
          title: o.title || '',
          text: o.text || '',
          translated: Boolean(o.translated),
          original: o.original,
          originalTitle: o.originalTitle || '',
          at: Date.now()
        };
        n++;
      }
      if (n) {
        cacheDirty = true;
        console.log('Міграція кешу з reviews.json:', n, 'записів');
      }
    }
  } catch {
    // немає чого мігрувати
  }
};

const cacheGet = key => {
  const e = cacheData.items[key];
  if (!e || typeof e !== 'object') return null;
  return {title: e.title, text: e.text, translated: Boolean(e.translated)};
};

const cacheSet = (key, value) => {
  cacheData.items[key] = {...value, at: Date.now()};
  cacheDirty = true;
};

const cachePrune = () => {
  const minAt = Date.now() - CACHE_TTL_DAYS * 86_400_000;
  let entries = Object.entries(cacheData.items).filter(([, e]) => (e?.at ?? 0) > minAt);
  if (entries.length > CACHE_MAX) {
    entries = entries.sort((a, b) => (b[1].at ?? 0) - (a[1].at ?? 0)).slice(0, CACHE_MAX);
    cacheDirty = true;
  }
  if (entries.length !== Object.keys(cacheData.items).length) {
    cacheData.items = Object.fromEntries(entries);
    cacheDirty = true;
  }
};

// ---------------------------------------------------------------- картка
const build = async (r, fallbackSource) => {
  const a = r.attributes ?? {};
  const original = String(a.comment ?? '').trim();
  const originalTitle = String(a.project?.name ?? '').trim();

  let title = originalTitle || 'Відгук замовника';
  let text = original;
  let translated = false;

  const key = keyOf(originalTitle, original);
  const cached = cacheGet(key);

  if (cached) {
    title = cached.title || title;
    text = cached.text || text;
    translated = cached.translated;
  } else {
    try {
      if (!isUk(original)) {
        const t = await translate(original);
        if (t.detected !== 'uk' && t.text && t.text !== original) {
          text = t.text;
          translated = true;
        }
      }
      if (originalTitle && !isUk(originalTitle)) {
        const t = await translate(originalTitle);
        if (t.detected !== 'uk' && t.text && t.text !== originalTitle) {
          title = t.text;
          translated = true;
        }
      }
      // Запам'ятовуємо навіть «переклад не потрібен», щоб не детектувати мову щоразу.
      cacheSet(key, {title, text, translated, original, originalTitle});
    } catch (e) {
      console.log('Переклад не вдався:', e.message);
      title = originalTitle || 'Відгук замовника';
      text = original;
      translated = false;
      // у кеш не пишемо — спробуємо наступного запуску
    }
  }

  const source = web(r.links?.self?.web)
    || web(a.links?.self?.web)
    || web(a.project?.url)
    || web(a.project?.links?.self?.web)
    || fallbackSource;

  const b = a.project?.budget;
  const budget = Number(b?.amount) > 0
    ? {amount: Number(b.amount), currency: String(b.currency || 'UAH')}
    : null;

  return {
    title,
    text,
    budget,
    rating: rating(a),
    date: a.published_at ?? null,
    translated,
    original,
    originalTitle,
    author: person(a, r),
    source
  };
};

// ------------------------------------------------------------------- збірка
await loadCache();

const me = await get('/my/profile');
const myId = me?.data?.id;
if (!myId) throw new Error('Не вдалося отримати профіль — перевірте FH_TOKEN і права токена.');

const profileWeb = web(me.data?.url) || web(me.data?.links?.self?.web) || PROFILE_WEB;

const reviews = (await get(`/freelancers/${myId}/reviews`)) ?? (await get('/my/reviews'));
const raw = reviews?.data;
if (!Array.isArray(raw) || !raw.length) throw new Error('Не вдалося отримати відгуки');

// Діагностика: які поля реально є у відгуку (без тексту)
const {comment: _c, ...rest} = raw[0]?.attributes ?? {};
console.log('Поля відгуку:', JSON.stringify(rest).slice(0, 800));

const usable = raw
  .filter(r => {
    const a = r.attributes ?? {};
    const text = String(a.comment ?? '').trim();
    if (!text || text.length < MIN_LEN) return false;
    if (a.is_pending || a.status === 'pending' || a.is_hidden) return false;
    if (/-{3,}/.test(text)) return false;             // роздільники в текстах
    if (/^\s*https?:\/\//.test(text)) return false;   // «відгук» з одного посилання
    return true;
  })
  .sort((x, y) => {
    const dx = Date.parse(x.attributes?.published_at ?? 0) || 0;
    const dy = Date.parse(y.attributes?.published_at ?? 0) || 0;
    return dy - dx;
  });

// Дублікати одного тексту (буває при повторній публікації) — лишаємо перший
const seen = new Set();
const picked = usable.filter(r => {
  const a = r.attributes ?? {};
  const k = keyOf(String(a.project?.name ?? ''), String(a.comment ?? '').trim());
  if (seen.has(k)) return false;
  seen.add(k);
  return true;
}).slice(0, MAX_REVIEWS);

const list = [];
for (const r of picked) list.push(await build(r, profileWeb));

if (!list.length) throw new Error('Відгуків з текстом не знайдено');

console.log('Автор першого відгуку:', JSON.stringify(list[0].author), 'джерело:', list[0].source);

cachePrune();
if (cacheDirty) {
  await writeFile(CACHE_FILE, JSON.stringify(cacheData, null, 2));
  console.log('Кеш збережено:', Object.keys(cacheData.items).length, 'записів');
}

await writeFile(OUT_FILE, JSON.stringify(list, null, 2) + '\n');
