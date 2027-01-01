/**
 * update-reviews.mjs
 *
 * Тягне з Freelancehunt API v2 відгуки та статистику профілю, перекладає
 * українською і пише рівно три файли, без дублювання даних:
 *
 *   data/reviews.json        — лише масив відгуків (слайдер на головній і сторінка відгуків)
 *   data/profile.json        — лише об'єкт профілю (міні-профіль і цифри блоку «Фриланс»)
 *   data/reviews-cache.json  — пам'ять перекладів і проєктів (єдиний навмисний дубль)
 *
 * Запуск: node scripts/update-reviews.mjs
 *
 * Опис послуг у профіль НЕ витягується: він редагується вручну в index.html.
 * Комітити треба всі три файли.
 */
import {writeFile, readFile, mkdir} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {createHash} from 'node:crypto';

// ---------------------------------------------------------------- налаштування
const TOKEN = process.env.FH_TOKEN?.trim();
const API = 'https://api.freelancehunt.com/v2';
// Скрипт лежить у scripts/, згенеровані дані — у data/ (шляхи не залежать від того, звідки запущено)
const DATA_DIR = fileURLToPath(new URL('../data/', import.meta.url));
const OUT_REVIEWS = join(DATA_DIR, 'reviews.json');
const OUT_PROFILE = join(DATA_DIR, 'profile.json');
const CACHE_FILE = join(DATA_DIR, 'reviews-cache.json');
const CACHE_VERSION = 2;

// Беремо відгуки за останні 12 місяців: від початку поточного місяця минулого року (у січні 2027 — з 1 січня 2026).
//   REVIEWS_YEAR=2025  — лише цей календарний рік;   REVIEWS_YEAR=all — без обмеження за часом.
// Решту відгуків відвідувач бачить у профілі на Freelancehunt (посилання на сторінці відгуків).
const YEAR_ENV = String(process.env.REVIEWS_YEAR ?? '').trim().toLowerCase();
const YEAR = /^\d{4}$/.test(YEAR_ENV) ? Number(YEAR_ENV) : null;
const SINCE = YEAR || YEAR_ENV === 'all' ? null : `${new Date().getFullYear() - 1}-${String(new Date().getMonth() + 1).padStart(2, '0')}-01`;
// запобіжник на випадок дуже великої кількості відгуків за період
const MAX_REVIEWS = Math.max(1, Number(process.env.REVIEWS_MAX) || 200);
// Якщо за період відгуків менше за це число, доповнюємо найсвіжішими з минулих,
// щоб слайдер на головній не порожнів. 0 — не доповнювати.
const MIN_KEEP = process.env.REVIEWS_MIN?.trim() ? Math.max(0, Number(process.env.REVIEWS_MIN) || 0) : 3;
const MAX_PAGES = 10;
// Мінімальна довжина тексту відгуку. За замовчуванням обмеження немає (відсікаються лише порожні):
// на сторінці відгуків показуємо все. Короткі відгуки з головної прибирає сама головна (мін. 25 символів).
const MIN_LEN = Math.max(1, Number(process.env.REVIEWS_MIN_LEN) || 1);
const HTTP_TIMEOUT = 15_000;
const TR_TIMEOUT = 12_000;
const TR_RETRIES = 2;
const TR_CHUNK = 1200;
const CACHE_TTL_DAYS = 400;
const CACHE_MAX = 500;

// Джерело відгуку. Поки всі дані з Freelancehunt, але поле є в кожному записі,
// тож у reviews.json можна вручну дописати відгук з іншої платформи.
const DEFAULT_CATEGORY = 'Фриланс';
const CATEGORY_BY_HOST = {
  'freelancehunt.com': 'Фриланс',
  'www.freelancehunt.com': 'Фриланс',
  'facebook.com': 'Фейсбук',
  'www.facebook.com': 'Фейсбук',
  'linkedin.com': 'LinkedIn',
  'www.linkedin.com': 'LinkedIn',
  'upwork.com': 'Upwork',
  'kwork.com': 'Kwork'
};

const PROFILE_WEB = 'https://freelancehunt.com/freelancer/oleg_chingaev.html';

if (!TOKEN) {
  throw new Error('Немає FH_TOKEN. Додайте секрет у Settings → Secrets and variables → Actions.');
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

// ------------------------------------------------------------------- HTTP-шар
let lastStatus = 0; // код останньої відповіді (0 — відповіді не було)
const get = async (path, attempt = 0, silent = false) => {
  let res;
  lastStatus = 0;
  try {
    res = await fetch(API + path, {
      headers: {
        Authorization: `Bearer ${TOKEN}`,
        Accept: 'application/json',
        'Accept-Language': 'uk',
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

  lastStatus = res.status;
  const body = await res.text();
  if (!silent) console.log(path, res.status);

  if ((res.status === 429 || res.status >= 500) && attempt < TR_RETRIES) {
    const ra = Number(res.headers.get('retry-after'));
    const wait = Number.isFinite(ra) && ra > 0 ? Math.min(ra * 1000, 15_000) : 1500 * (attempt + 1);
    console.log(`  ↳ чекаю ${wait} мс і повторюю`);
    await sleep(wait);
    return get(path, attempt + 1);
  }

  if (!res.ok) {
    if (!silent) console.log(body.slice(0, 500));
    return null;
  }

  try {
    return JSON.parse(body);
  } catch {
    console.log('Відповідь не є JSON:', body.slice(0, 200));
    return null;
  }
};

/** Збирає всі сторінки списку (JSON:API: links.next). */
const getAll = async path => {
  const out = [];
  let next = path;
  for (let i = 0; i < MAX_PAGES && next; i++) {
    const res = await get(next);
    if (!res) return i ? out : null;
    out.push(...(Array.isArray(res.data) ? res.data : []));
    const n = res.links?.next;
    next = typeof n === 'string' && n
      ? (n.startsWith(API) ? n.slice(API.length) : (n.startsWith('/') ? n : null))
      : null;
  }
  return out;
};

// --------------------------------------------------------------------- числа
const num = v => {
  if (v && typeof v === 'object') v = v.value ?? v.amount ?? v.score ?? v.average ?? null;
  if (v === null || v === undefined || v === '' || typeof v === 'boolean') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

const to5 = n => {
  if (!Number.isFinite(n) || n <= 0) return null;
  const v = n > 5 ? n / 2 : n;
  return Math.round(Math.min(5, v) * 10) / 10;
};

const RATING_FIELDS = ['average_grade', 'average_rating', 'rating', 'grade', 'mark', 'score'];

const ratingFromGrades = g => {
  if (!g || typeof g !== 'object') return null;
  const entries = Object.entries(g).map(([k, v]) => [Number(k), Number(v)]);
  const numeric = entries.filter(([k, v]) => Number.isFinite(k) && Number.isFinite(v) && k > 0 && v >= 0);

  if (numeric.length && numeric.every(([k, v]) => k <= 10 && Number.isInteger(v))) {
    const total = numeric.reduce((s, [, v]) => s + v, 0);
    if (total > 0) return to5(numeric.reduce((s, [k, v]) => s + k * v, 0) / total);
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

const photo = av => {
  if (typeof av === 'string') return /^https:\/\//.test(av) ? av : '';
  const url = av?.large?.url ?? av?.medium?.url ?? av?.small?.url ?? av?.url ?? '';
  return /^https:\/\//.test(url) ? url : '';
};

const person = (a, r) => {
  const p = firstOf(
    a.from_user, a.from, a.employer, a.client, a.author, a.user, a.customer, a.reviewer, a.review_author,
    r?.relationships?.from?.data?.attributes,
    r?.relationships?.author?.data?.attributes
  );

  const name = [p.first_name, p.last_name].filter(Boolean).join(' ').trim()
    || p.name || p.full_name || p.login || p.username || '';

  const url = web(p.url) || web(p.profile_url) || web(p.links?.self?.web) || web(p.links?.self);

  return {name: String(name).trim(), avatar: photo(p.avatar), url};
};

/** Категорія за посиланням на джерело; усе невідоме — «Фриланс». */
const categoryOf = (source, explicit) => {
  const given = String(explicit ?? '').trim();
  if (given) return given;
  try {
    const host = new URL(source).hostname.toLowerCase();
    for (const [k, v] of Object.entries(CATEGORY_BY_HOST)){
      if (host === k || host.endsWith('.' + k)) return v;
    }
  } catch {}
  return DEFAULT_CATEGORY;
};

// ------------------------------------------------------------------ переклад
const HAS_LETTER = /\p{L}/u;
const UK_ONLY = /[іїєґ]/i;
const RU_ONLY = /[ыэъё]/i;

const isUk = t => {
  const s = String(t ?? '');
  if (!HAS_LETTER.test(s)) return true;
  if (RU_ONLY.test(s)) return false;
  return UK_ONLY.test(s);
};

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
  const segments = Array.isArray(j?.[0]) ? j[0] : [];
  const out = segments.map(x => (Array.isArray(x) ? (x[0] ?? '') : '')).join('').trim();
  if (!out) throw new Error('порожній переклад');

  const detected = typeof j?.[2] === 'string' ? j[2].toLowerCase() : '';
  return {text: out, detected};
};

const translate = async source => {
  const chunks = chunk(source);
  const done = [];
  let detected = '';
  for (const c of chunks) {
    const r = await translateOnce(c);
    detected = detected || r.detected;
    done.push(r.text);
  }
  return {text: done.join(' ').replace(/\s+/g, ' ').trim(), detected};
};

// ---------------------------------------------------------------------- кеш
// Формат запису: {o: оригінал, t: переклад, at: час}. Нічого зайвого.
const keyOf = (...parts) => createHash('sha1').update(parts.join('\n')).digest('hex').slice(0, 16);

let cacheData = {version: CACHE_VERSION, items: {}, projects: {}};
let cacheDirty = false;

const normalizeEntry = e => {
  if (!e || typeof e !== 'object') return null;
  const o = e.o ?? e.original ?? '';
  const t = e.t ?? e.text ?? '';
  if (!o && !t) return null;
  return {o, t, at: Number(e.at) || Date.now()};
};

const loadCache = async () => {
  try {
    const raw = JSON.parse(await readFile(CACHE_FILE, 'utf8'));
    if (raw && typeof raw === 'object' && raw.items && typeof raw.items === 'object') {
      const items = {};
      for (const [k, v] of Object.entries(raw.items)){
        const e = normalizeEntry(v);
        if (e) items[k] = e;
      }
      const projects = raw.projects && typeof raw.projects === 'object' ? raw.projects : {};
      cacheData = {version: CACHE_VERSION, items, projects};
      console.log('Кеш:', Object.keys(items).length, 'записів');
      return;
    }
  } catch {
    // файлу немає — спробуємо мігрувати зі старого reviews.json
  }

  try {
    const raw = JSON.parse(await readFile(OUT_REVIEWS, 'utf8'));
    const old = Array.isArray(raw) ? raw : (Array.isArray(raw?.reviews) ? raw.reviews : []);
    let n = 0;
    for (const r of old){
      const o = r?.original ?? '';
      const t = r?.text ?? '';
      if (!o) continue;
      cacheData.items[keyOf(o)] = {o, t, at: Date.now()};
      n++;
    }
    if (n){
      cacheDirty = true;
      console.log('Міграція кешу з reviews.json:', n, 'записів');
    }
  } catch {
    // немає чого мігрувати
  }
};

// Проєкт: веб-адреса й прапорець «персональний» не змінюються, тож запам'ятовуємо їх: {u: url, p: 0|1, at}
const projectGet = id => {
  const e = cacheData.projects?.[id];
  if (!e) return null;
  if (typeof e.u === 'string' && e.u) return {url: e.u, personal: e.p === 1};
  return e.p === 1 ? {url: '', personal: true} : null;
};
const projectSet = (id, url, personal) => {
  cacheData.projects = cacheData.projects || {};
  cacheData.projects[id] = {u: url, p: personal ? 1 : 0, at: Date.now()};
  cacheDirty = true;
};

const cacheGet = key => {
  const e = cacheData.items[key];
  return e && typeof e.o === 'string' ? e : null;
};

const cacheSet = (key, o, t) => {
  cacheData.items[key] = {o, t, at: Date.now()};
  cacheDirty = true;
};

const cachePrune = () => {
  const minAt = Date.now() - CACHE_TTL_DAYS * 86_400_000;
  let entries = Object.entries(cacheData.items).filter(([, e]) => (e?.at ?? 0) > minAt);
  if (entries.length > CACHE_MAX){
    entries = entries.sort((a, b) => (b[1].at ?? 0) - (a[1].at ?? 0)).slice(0, CACHE_MAX);
    cacheDirty = true;
  }
  if (entries.length !== Object.keys(cacheData.items).length){
    cacheData.items = Object.fromEntries(entries);
    cacheDirty = true;
  }
  const keepP = Object.entries(cacheData.projects || {}).filter(([, e]) => (e?.at ?? 0) > minAt);
  if (keepP.length !== Object.keys(cacheData.projects || {}).length){
    cacheData.projects = Object.fromEntries(keepP);
    cacheDirty = true;
  }
};

const localize = async text => {
  const src = String(text ?? '').trim();
  if (!src) return {text: src, changed: false};

  const key = keyOf(src);
  const hit = cacheGet(key);
  if (hit) return {text: hit.t || src, changed: Boolean(hit.t) && hit.t !== src};

  if (isUk(src)){
    cacheSet(key, src, src);
    return {text: src, changed: false};
  }

  try {
    const t = await translate(src);
    const out = (t.detected !== 'uk' && t.text) ? t.text : src;
    cacheSet(key, src, out);
    return {text: out, changed: out !== src};
  } catch (e) {
    console.log('Переклад не вдався:', e.message);
    return {text: src, changed: false};
  }
};

// ---------------------------------------------------------------- проєкт
// У самому відгуку є лише API-посилання на проєкт. Веб-адреса (links.self.web) і ознака
// «персональний» (attributes.is_personal) лежать у GET /projects/{id}.
let projectLogged = false;
const projectInfo = async p => {
  const id = String(p?.id ?? String(p?.self ?? p?.links?.self ?? '').match(/\/projects\/(\d+)/)?.[1] ?? '').trim();
  if (!/^\d+$/.test(id)) return null;

  const hit = projectGet(id);
  if (hit) return hit;

  const res = await get(`/projects/${id}`, 0, true);
  const d = res?.data;
  if (!d) {
    // Персональні проєкти API не віддає: 404 = персональний, адреси для нього немає.
    // Інші збої (429, 5xx, мережа) не означають нічого — тип лишаємо невідомим.
    if (lastStatus === 404) {
      projectSet(id, '', true);
      return {url: '', personal: true};
    }
    console.log(`/projects/${id}`, lastStatus || 'без відповіді');
    return null;
  }

  const url = web(d.links?.self?.web);
  const personal = d.attributes?.is_personal === true;
  if (!projectLogged) {
    projectLogged = true;
    console.log('Поля проєкту:', Object.keys(d.attributes ?? {}).join(', '),
      '| web:', url || '—', '| is_personal:', JSON.stringify(d.attributes?.is_personal ?? null));
  }
  if (url) projectSet(id, url, personal);
  return {url, personal};
};

// ---------------------------------------------------------------- картка
/**
 * Оригінал пишемо лише тоді, коли він відрізняється від перекладу:
 * інакше це те саме поле двічі.
 */
const build = async (r, fallbackSource) => {
  const a = r.attributes ?? {};
  const original = String(a.comment ?? '').trim();
  const originalTitle = String(a.project?.name ?? '').trim();

  const key = keyOf(original);
  const hit = cacheGet(key);

  let text = original;
  let title = originalTitle || 'Відгук замовника';
  let translated = false;

  if (hit){
    text = hit.t || original;
    translated = Boolean(hit.t) && hit.t !== original;
  } else {
    try {
      const t = await localize(original);
      text = t.text;
      translated = t.changed;
    } catch (e) {
      console.log('Переклад не вдався:', e.message);
    }
  }

  if (originalTitle){
    const t = await localize(originalTitle);
    title = t.text || originalTitle;
    if (t.changed) translated = true;
  }

  const info = await projectInfo(a.project);

  const source = info?.url
    || web(r.links?.self?.web)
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
    category: categoryOf(source, a.source_name ?? a.channel),
    budget,
    rating: rating(a),
    date: a.published_at ?? null,
    // personal — проєкт «персональний» (для конкретного виконавця), public — відкритий для всіх
    ...(info ? {projectKind: info.personal ? 'personal' : 'public'} : {}),
    translated,
    ...(translated && original !== text ? {original} : {}),
    ...(translated && originalTitle && originalTitle !== title ? {originalTitle} : {}),
    author: person(a, r),
    source
  };
};

// ------------------------------------------------------------ блок «Фриланс»
const pick = (src, keys) => {
  for (const k of keys){
    let cur = src;
    let ok = true;
    for (const part of k.split('.')){
      if (cur && typeof cur === 'object' && part in cur) cur = cur[part];
      else { ok = false; break; }
    }
    if (ok && cur !== null && cur !== undefined && cur !== '') return cur;
  }
  return null;
};

const merge = (...objs) => {
  const out = {};
  for (const o of objs) {
    for (const [k, v] of Object.entries(o ?? {})) {
      if (v !== undefined && v !== null) out[k] = v;
    }
  }
  return out;
};

/**
 * Тільки цифри й статуси. Опис послуг свідомо не беремо з cv —
 * він редагується вручну в index.html.
 */
const buildProfile = (a, webUrl, dates = {}) => {
  const skills = Array.isArray(a.skills)
    ? a.skills
        .filter(s => s && typeof s.name === 'string' && s.name.trim())
        .map(s => ({name: s.name.trim(), position: Number(s.rating_position) || 0}))
    : [];

  const positions = skills.map(s => s.position).filter(p => p > 0);
  const positive = num(a.positive_reviews) ?? 0;
  const negative = num(a.negative_reviews) ?? 0;
  const total = positive + negative;
  const status = String(a.status?.name ?? '').trim();

  return {
    updated: new Date().toISOString(),
    name: [a.first_name, a.last_name].filter(Boolean).join(' ').trim() || a.login || '',
    url: webUrl,
    avatar: photo(a.avatar),
    city: a.location?.city?.name ?? '',
    country: a.location?.country?.name ?? '',
    online: Boolean(a.is_online),
    plus: Boolean(a.is_plus_active),
    status,
    available: /available/i.test(status),
    memberSince: typeof a.created_at === 'string' ? a.created_at.slice(0, 10) : null,
    rating: to5(num(a.average_grade) ?? num(a.average_rating)),
    ratingPoints: num(a.rating),
    ratingPosition: num(a.rating_position),
    projects: num(a.completed_projects) ?? num(a.projects_count),
    reviewsTotal: num(a.reviews_count) ?? (total || null),
    positive,
    negative,
    arbitrages: num(a.arbitrages) ?? 0,
    firstPlaces: positions.filter(p => p === 1).length,
    bestPosition: positions.length ? Math.min(...positions) : 0,
    // нижче — те, чого може не бути в API: на сторінці показуємо лише наявне
    lastProject: dates.lastProject ?? null,
    lastReview: dates.lastReview ?? null,
    // за який рік (null — останні 12 місяців) і скільки відгуків лежить у reviews.json (решта — у профілі на Freelancehunt)
    reviewsYear: dates.year ?? null,
    reviewsInYear: dates.inYear ?? null,
    // назви полів з реального профілю Freelancehunt (перевірено на API)
    contestWins: num(pick(a, ['completed_contests'])),
    successRate: num(pick(a, ['success_rate'])),
    answerMinutes: num(pick(a, ['answered_average_minutes'])),
    activeProjects: num(pick(a, ['active_projects'])),
    viewCount: num(pick(a, ['view_count'])),
    skills
  };
};

// ------------------------------------------------------------------- збірка
await mkdir(DATA_DIR, {recursive: true});
await loadCache();

const me = await get('/my/profile');
const myId = me?.data?.id;
if (!myId) throw new Error('Не вдалося отримати профіль — перевірте FH_TOKEN і права токена.');

const profileWeb = web(me.data?.url) || web(me.data?.links?.self?.web) || PROFILE_WEB;

const raw = (await getAll(`/freelancers/${myId}/reviews`)) ?? (await getAll('/my/reviews'));
if (!Array.isArray(raw) || !raw.length) throw new Error('Не вдалося отримати відгуки');
console.log('Усього відгуків отримано з API:', raw.length);

const {comment: _c, ...rest} = raw[0]?.attributes ?? {};
console.log('Поля відгуку:', JSON.stringify(rest).slice(0, 800));

const usable = raw
  .filter(r => {
    const a = r.attributes ?? {};
    const text = String(a.comment ?? '').trim();
    if (!text || text.length < MIN_LEN) return false;
    if (a.is_pending || a.status === 'pending' || a.is_hidden) return false;
    if (/-{3,}/.test(text)) return false;
    if (/^\s*https?:\/\//.test(text)) return false;
    return true;
  })
  .sort((x, y) => {
    const dx = Date.parse(x.attributes?.published_at ?? 0) || 0;
    const dy = Date.parse(y.attributes?.published_at ?? 0) || 0;
    return dy - dx;
  });

const seen = new Set();
const deduped = usable.filter(r => {
  const a = r.attributes ?? {};
  const k = keyOf(String(a.project?.name ?? ''), String(a.comment ?? '').trim());
  if (seen.has(k)) return false;
  seen.add(k);
  return true;
});

// рік беремо з рядка дати як є (час за київським зсувом), без переходу в UTC
const yearOf = r => Number(String(r.attributes?.published_at ?? '').slice(0, 4)) || 0;
const dayOf = r => String(r.attributes?.published_at ?? '').slice(0, 10);
const inPeriod = YEAR ? deduped.filter(r => yearOf(r) === YEAR) : SINCE ? deduped.filter(r => dayOf(r) >= SINCE) : deduped;
const period = YEAR ? `за ${YEAR} рік` : SINCE ? `з ${SINCE}` : 'за весь час';
let picked = inPeriod.slice(0, MAX_REVIEWS);
if ((YEAR || SINCE) && picked.length < MIN_KEEP) {
  picked = deduped.filter(r => !YEAR || yearOf(r) <= YEAR).slice(0, Math.max(picked.length, MIN_KEEP)); // лише з минулого, не з майбутнього
  console.log(`Відгуків ${period}: ${inPeriod.length} — доповнено найсвіжішими з минулих, разом ${picked.length}`);
} else {
  console.log(`Відгуків ${period}: ${picked.length}`);
}

const list = [];
for (const r of picked) list.push(await build(r, profileWeb));

if (!list.length) throw new Error('Відгуків з текстом не знайдено');

console.log('Автор першого відгуку:', JSON.stringify(list[0].author), 'джерело:', list[0].source);

// --- статистика профілю; не має ламати відгуки, якщо щось піде не так ---
try {
  const freelancer = await get(`/freelancers/${myId}`);
  const merged = merge(freelancer?.data?.attributes, me?.data?.attributes);
  console.log('Поля профілю:', Object.keys(merged).join(', '));

  // дата останнього відгуку — з того, що вже завантажили
  const lastReview = raw
    .map(r => r?.attributes?.published_at)
    .filter(Boolean)
    .sort()
    .pop() ?? null;

  // дата останнього проєкту: спершу поля профілю, далі типовий список проєктів
  let lastProject = pick(merged, [
    'last_project_at', 'latest_project_at', 'last_project.published_at',
    'last_project.completed_at', 'last_project.created_at'
  ]);
  if (!lastProject){
    const res = (await get(`/freelancers/${myId}/projects`, 0, true)) ?? (await get('/my/projects', 0, true));
    const arr = Array.isArray(res?.data) ? res.data : [];
    const stamps = arr
      .map(x => pick(x?.attributes ?? {}, ['completed_at', 'finished_at', 'published_at', 'updated_at', 'created_at']))
      .filter(Boolean)
      .sort();
    lastProject = stamps.pop() ?? null;
    if (lastProject) console.log('Останній проєкт — зі списку проєктів');
    else console.log('Дата останнього проєкту недоступна в API — покажемо останній відгук');
  }

  const profile = buildProfile(merged, profileWeb, {lastProject, lastReview, year: YEAR, inYear: inPeriod.length});
  await writeFile(OUT_PROFILE, JSON.stringify(profile, null, 2) + '\n');
  console.log(
    'Профіль:', 'оцінка', profile.rating ?? '—',
    '| проєктів', profile.projects ?? '—',
    '| балів', profile.ratingPoints ?? '—',
    '| спеціальностей', profile.skills.length,
    '| №1 у', profile.firstPlaces,
    '| аватар', profile.avatar ? 'є' : 'немає',
    '| проєкт', profile.lastProject ?? '—',
    '| конкурси', profile.contestWins ?? '—',
    '| успішність', profile.successRate ?? '—',
    '| відповідь', profile.answerMinutes ?? '—',
    '| статус:', profile.status || '—', profile.online ? '(онлайн)' : '(офлайн)'
  );
} catch (e) {
  console.log('Статистику профілю не оновлено:', e.message);
}

cachePrune();
if (cacheDirty){
  await writeFile(CACHE_FILE, JSON.stringify(cacheData, null, 2));
  console.log('Кеш збережено:', Object.keys(cacheData.items).length, 'записів');
}

await writeFile(OUT_REVIEWS, JSON.stringify(list, null, 2) + '\n');

console.log(
  'Тип проєкту: персональних', list.filter(l => l.projectKind === 'personal').length,
  '| публічних', list.filter(l => l.projectKind === 'public').length,
  '| невідомо', list.filter(l => !l.projectKind).length,
  '| посилання на проєкт', list.filter(l => /\/project\//.test(l.source)).length, 'з', list.length
);
console.log(
  'Збережено відгуків:', list.length,
  '| оцінки:', list.map(l => l.rating ?? '—').join(', '),
  '| переклад:', list.map(l => (l.translated ? 'так' : 'ні')).join(', '),
  '| категорії:', list.map(l => l.category).join(', ')
);
