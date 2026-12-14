import {writeFile} from 'node:fs/promises';

const get = async path => {
  const res = await fetch('https://api.freelancehunt.com/v2' + path, {
    headers: {Authorization: `Bearer ${process.env.FH_TOKEN?.trim()}`}
  });
  const body = await res.text();
  console.log(path, res.status);
  if (!res.ok) console.log(body.slice(0, 500));
  return res.ok ? JSON.parse(body) : null;
};

const me = await get('/my/profile');
if (!me) throw new Error('Не вдалося отримати профіль');
console.log('ID:', me.data.id);

const reviews = await get(`/freelancers/${me.data.id}/reviews`) ?? await get('/my/reviews');
if (!reviews) throw new Error('Не вдалося отримати відгуки');

const list = reviews.data
  .map(r => r.attributes)
  .filter(a => a.comment && !a.is_pending)
  .sort((a, b) => new Date(b.published_at) - new Date(a.published_at))
  .slice(0, 3)
  .map(a => ({title: a.project?.name || 'Відгук замовника', text: a.comment, date: a.published_at}));

if (!list.length) throw new Error('Відгуків з текстом не знайдено');
await writeFile('reviews.json', JSON.stringify(list, null, 2));
console.log('Збережено:', list.length);
