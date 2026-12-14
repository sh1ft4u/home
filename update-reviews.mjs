import {writeFile} from 'node:fs/promises';
const res = await fetch('https://api.freelancehunt.com/v2/my/reviews', {
  headers: {Authorization: `Bearer ${process.env.FH_TOKEN}`}
});
if (!res.ok) throw new Error('API: ' + res.status);
const {data} = await res.json();
const list = data
  .map(r => r.attributes)
  .filter(a => a.comment && !a.is_pending)
  .sort((a, b) => new Date(b.published_at) - new Date(a.published_at))
  .slice(0, 3)
  .map(a => ({title: a.project?.name || 'Відгук замовника', text: a.comment, date: a.published_at}));
if (list.length) await writeFile('reviews.json', JSON.stringify(list));