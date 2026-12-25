#!/usr/bin/env python3
"""Генерує сторінки кейсів із content/cases.json:
  cases/demos/<slug>/index.html  — демо (відкриті всім)
  cases/rooms/<slug>/index.html  — робочі кімнати (за кодом доступу або відкриті)
Шаблон: scripts/case-template.html. Запускається GitHub Action після збереження кейсів в адмінці.
Вручну: python3 scripts/build-cases.py"""
import html, json, pathlib, re, shutil, sys
from urllib.parse import quote

ROOT = pathlib.Path(__file__).resolve().parent.parent
MARK = '<!-- generated: scripts/build-cases.py, не редагуйте вручну -->'
SLUG = re.compile(r'^[a-z0-9]+(?:-[a-z0-9]+)*$')
REL = '../../../'  # від cases/<розділ>/<slug>/ до кореня сайту

esc = lambda s: html.escape(str(s if s is not None else ''), quote=True)
plain = lambda s: re.sub(r'\*(.+?)\*', r'\1', str(s or ''))
hl = lambda s: re.sub(r'\*(.+?)\*', r'<em>\1</em>', esc(s))


def url_ok(u, rel=REL):
    """http(s)-посилання лишає як є, відносний шлях прив'язує до кореня сайту, решту (javascript:, data: тощо) відкидає."""
    u = str(u or '').strip()
    if not u or re.search(r'[\s"\'<>`\\]', u):
        return ''
    if re.match(r'https?://[^/]', u, re.I):
        return u
    if re.match(r'^[a-z][a-z0-9+.-]*:', u, re.I) or u.startswith('//') or '..' in u.split('/'):
        return ''
    return rel + quote(u.lstrip('/'), safe="/:._-~%")


def paras(s):
    return ''.join('<p>%s</p>' % esc(p.strip()) for p in re.split(r'\n+', str(s or '')) if p.strip())


def ul(items):
    items = [i for i in (items or []) if str(i).strip()]
    return '<ul>%s</ul>' % ''.join('<li>%s</li>' % esc(i) for i in items) if items else ''


def script_json(obj):
    return json.dumps(obj, ensure_ascii=False).replace('<', '\\u003c').replace('>', '\\u003e').replace('&', '\\u0026')


def build(kind, c, cfg, site, tpl):
    slug, minutes = c['slug'], int(cfg.get('demo_minutes') or 0)
    contact = url_ok(cfg.get('contact_url'), REL) or 'https://telegram.me/sh1ft4u'
    cta = url_ok(c.get('cta_url'), REL) or contact
    title, summary = plain(c.get('title')), str(c.get('summary') or '').strip()
    image = url_ok(c.get('image'))
    is_room = kind == 'rooms'
    access = c.get('access') if c.get('access') in ('code', 'public') else 'code'
    data = {'kind': kind, 'slug': slug, 'title': title, 'cta': cta, 'ctaLabel': str(c.get('cta_label') or '')}
    warn = []

    if not is_room:
        src = url_ok(c.get('demo_url'))
        data.update(src=src, minutes=minutes)
        start = ('<h3>Спробуйте <em>демо</em></h3><p>Демо працює прямо на сторінці: без реєстрації й встановлення.%s</p>'
                 '<button class="btn main" id="start" type="button">▶ Запустити демо</button>'
                 % (' Сеанс триває %d хв.' % minutes if minutes else '')) if src else \
                '<h3>Демо <em>скоро</em></h3><p>Демо-версія ще готується. Напишіть мені, і я покажу проєкт особисто.</p>'
        if not src:
            warn.append('немає demo_url')
        bar_label = 'Демо-версія'
    elif access == 'public':
        src = url_ok(c.get('room_url'))
        data.update(src=src, minutes=0)
        start = ('<h3>Кімната <em>відкрита</em></h3><p>Повна робоча версія.</p><button class="btn main" id="start" type="button">▶ Відкрити кімнату</button>') if src else \
                '<h3>Кімната <em>скоро</em></h3><p>Адреса кімнати ще не додана.</p>'
        if not src:
            warn.append('немає room_url')
        bar_label = 'Робоча кімната'
    else:
        if c.get('room_url'):
            warn.append('room_url ігнорується для кімнат із кодом доступу (адреса береться з таблиці доступу)')
        api = url_ok(cfg.get('access_api'), '')
        if api:
            data.update(api=api)
            start = ('<h3>Введіть код <em>доступу</em></h3><form class="gate" id="gate" autocomplete="off">'
                     '<input name="code" type="password" placeholder="Код доступу" aria-label="Код доступу" required>'
                     '<button class="btn main" type="submit">Відкрити</button></form><p class="gate-msg" id="gate-msg" role="status"></p>')
        else:
            start = '<h3>Доступ <em>ще не налаштовано</em></h3><p>Адресу сервера перевірки кодів не вказано в адмінці («Кейси» → «Адреса скрипта доступу»).</p>'
            warn.append('не задано access_api: кімната не відкриється')
        bar_label = 'Закрита кімната'

    img_attr = ' has-img" style="--bg:url(\'%s\')' % image if image else ''
    frame = ('<div class="card frame rv"><div class="frame-bar" id="frame-bar"><span class="badge">%s</span><span id="left" hidden></span><span class="sp"></span>'
             '<button class="btn" id="fs" type="button" hidden>На весь екран</button></div>'
             '<div class="frame-body" id="frame-body"><div class="frame-start%s">%s</div></div></div>') % (bar_label, img_attr, start)

    tags = '<div class="tags" style="margin-top:18px">%s</div>' % ''.join('<span>%s</span>' % esc(t) for t in c.get('tags') or []) if c.get('tags') else ''

    compare = ''
    if not is_room and (c.get('demo_has') or c.get('full_has')):
        compare = '<div class="cmp rv"><div class="card yes"><h3>У <em>демо</em></h3>%s</div><div class="card full"><h3>У <em>повній</em> версії</h3>%s</div></div>' % (ul(c.get('demo_has')), ul(c.get('full_has')))

    if is_room:
        cta_html = ('<h2>Потрібна допомога з <em>доступом</em>?</h2><p>Напишіть мені, і я надішлю або відновлю код.</p>'
                    '<div class="row"><a class="btn main" href="%s" target="_blank" rel="noopener">Написати</a><a class="btn" href="%scases.html#rooms">До списку кімнат</a></div>') % (esc(contact), REL)
    else:
        cta_html = ('<h2>Сподобалось? Отримайте <em>повну версію</em></h2><p>Розкажіть про вашу задачу — підготую повну версію або зроблю схожу кімнату під ваш проєкт.</p>'
                    '<div class="row"><a class="btn main" href="%s" target="_blank" rel="noopener">%s</a><a class="btn" href="%scases.html#demos">Усі кейси</a></div>') % (esc(cta), esc(c.get('cta_label') or 'Замовити повну версію'), REL)

    seo = ''
    if not is_room:
        seo = ('<meta property="og:type" content="website"><meta property="og:locale" content="uk_UA"><meta property="og:site_name" content="ШІFT">'
               '<meta property="og:title" content="%s"><meta property="og:description" content="%s"><meta name="twitter:card" content="summary_large_image">') % (esc(title + ' — демо'), esc(summary))
        if site:
            page_url = '%s/cases/demos/%s/' % (site.rstrip('/'), slug)
            seo += '<link rel="canonical" href="%s"><meta property="og:url" content="%s">' % (esc(page_url), esc(page_url))
            if image and not image.startswith('http'):
                seo += '<meta property="og:image" content="%s/%s">' % (esc(site.rstrip('/')), esc(image[len(REL):]))
            elif image:
                seo += '<meta property="og:image" content="%s">' % esc(image)

    rep = {
        'GENERATED': MARK,
        'PAGE_TITLE': esc(title + (' — демо' if not is_room else '') + ' | ШІFT'),
        'DESC': esc(summary),
        'ROBOTS': '<meta name="robots" content="noindex,nofollow">\n' if is_room else '',
        'SEO': seo + ('\n' if seo else ''),
        'ROOT': REL, 'CONTACT': esc(contact),
        'SECTION': 'rooms' if is_room else 'demos', 'SECTION_LABEL': 'Мої кімнати' if is_room else 'Демо',
        'H1': hl(c.get('title')), 'LEAD': esc(summary), 'TAGS': tags, 'FRAME': frame,
        'BODY': paras(c.get('description')), 'COMPARE': compare, 'CTA': cta_html, 'DATA': script_json(data),
    }
    out = tpl
    for k, v in rep.items():
        out = out.replace('{{%s}}' % k, v)
    return out, warn


def main():
    cfg = json.loads((ROOT / 'content' / 'cases.json').read_text('utf-8'))
    seo_f = ROOT / 'content' / 'seo.json'
    site = (json.loads(seo_f.read_text('utf-8')).get('site_url') or '').strip() if seo_f.exists() else ''
    tpl = (ROOT / 'scripts' / 'case-template.html').read_text('utf-8')
    errors, made = [], {'demos': set(), 'rooms': set()}

    for kind in ('demos', 'rooms'):
        for i, c in enumerate(cfg.get(kind) or [], 1):
            slug = str(c.get('slug') or '')
            where = '%s #%d (%s)' % (kind, i, slug or 'без адреси')
            if not SLUG.match(slug):
                errors.append('%s: адреса має містити лише a-z, 0-9 та дефіси' % where); continue
            if slug in made[kind]:
                errors.append('%s: адреса повторюється' % where); continue
            if c.get('published') is False:
                continue
            if not str(c.get('title') or '').strip():
                errors.append('%s: немає назви' % where); continue
            page, warn = build(kind, c, cfg, site, tpl)
            for w in warn:
                print('УВАГА, %s: %s' % (where, w))
            d = ROOT / 'cases' / kind / slug
            d.mkdir(parents=True, exist_ok=True)
            (d / 'index.html').write_text(page, 'utf-8')
            made[kind].add(slug)

    if errors:
        sys.exit('Помилки в content/cases.json:\n  ' + '\n  '.join(errors))

    # прибрати згенеровані сторінки кейсів, яких уже немає (чужі файли не чіпаємо)
    for kind in ('demos', 'rooms'):
        base = ROOT / 'cases' / kind
        if not base.is_dir():
            continue
        for d in base.iterdir():
            f = d / 'index.html'
            if d.is_dir() and d.name not in made[kind] and f.exists() and MARK in f.read_text('utf-8'):
                shutil.rmtree(d)
                print('Видалено застарілу сторінку', d.relative_to(ROOT))

    print('Згенеровано: демо — %d, кімнат — %d' % (len(made['demos']), len(made['rooms'])))


if __name__ == '__main__':
    main()
