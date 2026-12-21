/**
 * Перевірка коду доступу до закритих кімнат (розділ «Мої кімнати» на cases.html).
 *
 * Як підключити:
 * 1. Створіть Google-таблицю з аркушем «Rooms» і колонками (перший рядок — заголовки):
 *      slug | code | url | expires | note
 *    slug — адреса кімнати з адмінки; code — код для клієнта; url — справжня адреса кімнати;
 *    expires — необов'язкова дата завершення доступу; note — ваші нотатки.
 * 2. У таблиці: Розширення → Apps Script → вставте цей код.
 * 3. Розгорнути → Нове розгортання → Веб-застосунок. Виконувати від свого імені, доступ — «Усі».
 * 4. Скопіюйте адресу (…/exec) в адмінку: Кейси → «Адреса скрипта доступу».
 *
 * Адреса кімнати (колонка url) віддається лише після правильного коду, тому в коді сайту її немає.
 * Розміщуйте кімнату там, де адресу не вгадати й не знайти пошуком (приватний Google Drive/Sites
 * з посиланням, окремий домен тощо), інакше хтось відкриє її напряму.
 * Для кожного клієнта можна завести окремий рядок із власним кодом і терміном.
 */
const SHEET = 'Rooms';
const MAX_TRIES = 8; // спроб на хвилину для однієї кімнати

function doPost(e) {
  let req = {};
  try { req = JSON.parse(e.postData.contents); } catch (err) { return out({ ok: false, error: 'request' }); }
  if (req.action !== 'room') return out({ ok: false, error: 'request' });

  const slug = String(req.slug || '').trim();
  const code = String(req.code || '').trim();
  if (!slug || !code) return out({ ok: false, error: 'code' });

  const cache = CacheService.getScriptCache();
  const key = 'tries:' + slug;
  const tries = Number(cache.get(key) || 0);
  if (tries >= MAX_TRIES) return out({ ok: false, error: 'limit' });

  const rows = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET).getDataRange().getValues();
  for (let i = 1; i < rows.length; i++) {
    const [rSlug, rCode, rUrl, rExpires] = rows[i];
    if (String(rSlug).trim() !== slug || String(rCode).trim() !== code) continue;
    if (rExpires && new Date(rExpires) < new Date()) return out({ ok: false, error: 'expired' });
    return out({ ok: true, url: String(rUrl).trim() });
  }

  cache.put(key, String(tries + 1), 60);
  return out({ ok: false, error: 'code' });
}

function out(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
