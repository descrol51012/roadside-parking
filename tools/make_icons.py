"""產生 PWA 圖示：深青綠底、白色定位圖釘內含「P」。用法：python3 tools/make_icons.py public/icons"""
import sys, os
from PIL import Image, ImageDraw, ImageFont

out = sys.argv[1]
os.makedirs(out, exist_ok=True)
FONT = "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"
BG, FG = (15, 118, 110), (255, 255, 255)

def draw(size, safe):  # safe: 內容佔畫面比例（maskable 需留安全區）
    S = size * 4  # 超取樣後縮小，邊緣平滑
    im = Image.new("RGB", (S, S), BG)
    d = ImageDraw.Draw(im)
    w = S * safe
    cx, top = S / 2, (S - w) / 2
    r = w * 0.36                     # 圖釘圓頭半徑
    cy = top + r + w * 0.04
    tip = top + w * 0.98             # 圖釘尖端
    # 由尖端畫到圓的切點，讓圖釘外形平滑
    D = tip - cy
    ty = cy + r * r / D
    tx = r * (1 - (r / D) ** 2) ** 0.5
    d.polygon([(cx - tx, ty), (cx + tx, ty), (cx, tip)], fill=FG)
    d.ellipse([cx - r, cy - r, cx + r, cy + r], fill=FG)
    f = ImageFont.truetype(FONT, int(r * 1.25))
    d.text((cx, cy + r * 0.04), "P", font=f, fill=BG, anchor="mm")
    return im.resize((size, size), Image.LANCZOS)

draw(192, 0.70).save(f"{out}/icon-192.png")
draw(512, 0.70).save(f"{out}/icon-512.png")
draw(512, 0.56).save(f"{out}/icon-maskable-512.png")
draw(180, 0.70).save(f"{out}/apple-touch-icon.png")
draw(32, 0.80).save(f"{out}/favicon-32.png")
print("ok")
