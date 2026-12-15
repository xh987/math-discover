from PIL import Image, ImageDraw, ImageFont
import os

OUT = "/Users/xh/Documents/data/trae_work/数学发明家/pwa"
os.makedirs(OUT, exist_ok=True)

PAPER = (248, 243, 232)
CARD = (255, 253, 247)
INK = (37, 33, 27)
COLORS = [(217, 79, 43), (231, 168, 30), (29, 127, 112), (53, 101, 143)]
FONT = "/System/Library/Fonts/STHeiti Medium.ttc"


def make(size, maskable=False):
    s = size
    img = Image.new("RGB", (s, s), PAPER)
    d = ImageDraw.Draw(img)

    step = max(10, s // 32)
    for y in range(step // 2, s, step):
        for x in range(step // 2, s, step):
            d.ellipse([x, y, x + max(1, s // 300), y + max(1, s // 300)], fill=(236, 227, 210))

    scale = 0.78 if maskable else 0.92
    box = int(s * scale)
    ring = max(4, int(s * 0.035))
    shadow = max(3, int(s * 0.014))
    cx, cy = s / 2, s / 2
    r = box / 2 - shadow * 2

    d.ellipse([cx - r + shadow, cy - r + shadow, cx + r + shadow, cy + r + shadow], fill=INK)
    d.ellipse([cx - r, cy - r, cx + r, cy + r], fill=CARD, outline=INK, width=ring)

    font = ImageFont.truetype(FONT, int(r * 1.16))
    t = "数"
    bbox = d.textbbox((0, 0), t, font=font)
    tw, th = bbox[2] - bbox[0], bbox[3] - bbox[1]
    d.text((cx - tw / 2 - bbox[0], cy - th / 2 - bbox[1] - r * 0.05), t, font=font, fill=INK)

    dot = max(3, int(s * 0.028))
    gap = dot * 3.2
    y = cy + r * 0.62
    total = gap * 3
    for i, c in enumerate(COLORS):
        x = cx - total / 2 + i * gap
        d.ellipse([x - dot, y - dot, x + dot, y + dot], fill=c)

    name = f"icon-{s}.png" if not maskable else f"icon-maskable-{s}.png"
    path = os.path.join(OUT, name)
    img.save(path, "PNG", optimize=True)
    print("wrote", path, img.size)


make(192)
make(512)
make(512, maskable=True)
make(192, maskable=True)
