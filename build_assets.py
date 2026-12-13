"""Собирает app/src/main/assets/index.html из web/cow.html: всё локально, без интернета."""
import pathlib, re
root = pathlib.Path(__file__).parent
s = (root / 'web/cow.html').read_text(encoding='utf-8')
s = re.sub(r'<link rel="stylesheet" href="https://fonts[^>]*>\n', '', s)
for url, local in [
    ('https://cdn.jsdelivr.net/npm/three@0.147.0/build/three.min.js', 'lib/three.min.js'),
    ('https://cdn.jsdelivr.net/npm/three@0.147.0/examples/js/loaders/GLTFLoader.js', 'lib/GLTFLoader.js'),
    ('https://cdn.jsdelivr.net/npm/three@0.147.0/examples/js/utils/SkeletonUtils.js', 'lib/SkeletonUtils.js'),
]:
    assert url in s, url
    s = s.replace(url, local)
faces = ''
for subset, rng in [('cyrillic', 'U+0301,U+0400-045F,U+0490-0491,U+04B0-04B1,U+2116'), ('latin', 'U+0000-00FF,U+2000-206F')]:
    for fam, f, w in [('Rubik', f'rubik-{subset}-500-normal', 500), ('Rubik', f'rubik-{subset}-800-normal', 800),
                      ('Rubik Mono One', f'rubik-mono-one-{subset}-400-normal', 400)]:
        faces += f"@font-face{{font-family:'{fam}';font-weight:{w};src:url(fonts/{f}.woff2) format('woff2');unicode-range:{rng}}}\n"
s = s.replace('<style>\n', '<style>\n' + faces + '[hidden]{display:none!important}\n', 1)
head = '<!doctype html>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no">\n'
(root / 'app/src/main/assets/index.html').write_text(head + s, encoding='utf-8')
