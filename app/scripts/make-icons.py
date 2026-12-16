"""由 ../stopwatch/icon-1024.png 產生 Android 與 iOS 的 App 圖示和啟動畫面。
用法：python3 scripts/make-icons.py（需要 Pillow）"""
import os
from PIL import Image, ImageDraw

ROOT = os.path.join(os.path.dirname(__file__), '..')
SRC = Image.open(os.path.join(ROOT, '..', 'stopwatch', 'icon-1024.png')).convert('RGB')
APP_BG = (14, 16, 18)     # App 底色 #0e1012（啟動畫面）
ICON_BG = '#0B0D22'       # 自適應圖示的底色，接近圖示四角的星空色

def sized(n):
    return SRC.resize((n, n), Image.LANCZOS)

def round_icon(n):
    big = n * 4
    m = Image.new('L', (big, big), 0)
    ImageDraw.Draw(m).ellipse((0, 0, big - 1, big - 1), fill=255)
    out = sized(n).convert('RGBA')
    out.putalpha(m.resize((n, n), Image.LANCZOS))
    return out

def foreground(n):
    # 自適應圖示：只有中間 72/108 會被看見，把整個圖示放在這個範圍內
    out = Image.new('RGBA', (n, n), (0, 0, 0, 0))
    s = round(n * 72 / 108)
    out.paste(sized(s), ((n - s) // 2, (n - s) // 2))
    return out

def splash(w, h, frac):
    out = Image.new('RGB', (w, h), APP_BG)
    s = round(min(w, h) * frac)
    out.paste(sized(s), ((w - s) // 2, (h - s) // 2))
    return out

res = os.path.join(ROOT, 'android', 'app', 'src', 'main', 'res')
for d in sorted(os.listdir(res)):
    dd = os.path.join(res, d)
    for f in sorted(os.listdir(dd)):
        p = os.path.join(dd, f)
        if not f.endswith('.png'):
            continue
        w, h = Image.open(p).size
        if f == 'ic_launcher.png':
            sized(w).save(p, optimize=True)
        elif f == 'ic_launcher_round.png':
            round_icon(w).save(p, optimize=True)
        elif f == 'ic_launcher_foreground.png':
            foreground(w).save(p, optimize=True)
        elif f == 'splash.png':
            splash(w, h, 0.32).save(p, optimize=True)
with open(os.path.join(res, 'values', 'ic_launcher_background.xml'), 'w') as fh:
    fh.write('<?xml version="1.0" encoding="utf-8"?>\n<resources>\n'
             f'    <color name="ic_launcher_background">{ICON_BG}</color>\n</resources>\n')
with open(os.path.join(res, 'drawable', 'ic_launcher_background.xml'), 'w') as fh:
    fh.write('<?xml version="1.0" encoding="utf-8"?>\n<shape xmlns:android="http://schemas.android.com/apk/res/android" '
             f'android:shape="rectangle">\n    <solid android:color="{ICON_BG}" />\n</shape>\n')

ios = os.path.join(ROOT, 'ios', 'App', 'App', 'Assets.xcassets')
sized(1024).save(os.path.join(ios, 'AppIcon.appiconset', 'AppIcon-512@2x.png'), optimize=True)  # iOS 圖示不可有透明
sp = os.path.join(ios, 'Splash.imageset')
for f in os.listdir(sp):
    if f.endswith('.png'):
        w, h = Image.open(os.path.join(sp, f)).size
        splash(w, h, 0.22).save(os.path.join(sp, f), optimize=True)
print('icons ok')
