#!/usr/bin/env python3
"""Записує мета-теги з content/seo.json у <head> файлу index.html (між маркерами
<!-- seo:start --> і <!-- seo:end -->), щоб їх бачили Telegram, Facebook, Google
та інші боти, які не виконують JavaScript. Запускається GitHub Action після
кожного збереження SEO в адмінці. Можна запустити й вручну: python3 scripts/apply-seo.py"""
import json, re, html, pathlib, sys

root = pathlib.Path(__file__).resolve().parent.parent
idx = root / 'index.html'
src = root / 'content' / 'seo.json'
cfg = json.loads(src.read_text('utf-8')) if src.exists() else {}

def g(k, d=''):
    v = cfg.get(k)
    return (str(v).strip() if v else '') or d

q = lambda s: html.escape(s, quote=True)

title = g('title', 'ШІFT — Олег Чингаєв')
desc = g('description')
share_title = g('share_title', title)
share_desc = g('share_description', desc)
site = g('site_url')
site = (site.rstrip('/') + '/') if site else ''
image = g('image')
if image and not re.match(r'https?://', image):
    image = site + image.lstrip('/') if site else ''
name = g('site_name', 'ШІFT')

lines = [
    '<title>%s</title>' % q(title),
    '<meta name="description" content="%s">' % q(desc),
    '<meta property="og:type" content="website">',
    '<meta property="og:locale" content="uk_UA">',
    '<meta property="og:site_name" content="%s">' % q(name),
    '<meta property="og:title" content="%s">' % q(share_title),
    '<meta property="og:description" content="%s">' % q(share_desc),
    '<meta name="twitter:card" content="summary_large_image">',
    '<meta name="twitter:title" content="%s">' % q(share_title),
    '<meta name="twitter:description" content="%s">' % q(share_desc),
]
if site:
    lines += ['<link rel="canonical" href="%s">' % q(site), '<meta property="og:url" content="%s">' % q(site)]
if image:
    lines += ['<meta property="og:image" content="%s">' % q(image), '<meta name="twitter:image" content="%s">' % q(image)]

block = '<!-- seo:start -->\n' + '\n'.join(lines) + '\n<!-- seo:end -->'
text = idx.read_text('utf-8')
new, n = re.subn(r'<!-- seo:start -->.*?<!-- seo:end -->', lambda m: block, text, count=1, flags=re.S)
if n != 1:
    sys.exit('Не знайдено маркери <!-- seo:start --> / <!-- seo:end --> в index.html')
if new != text:
    idx.write_text(new, 'utf-8')
    print('index.html оновлено')
else:
    print('Без змін')
