# Builds the app icons from the official Empire Electric app icon artwork (tools/icon-source.png).
# Usage: python3 tools/make-icons.py   (needs Pillow)
import base64, io, pathlib
from PIL import Image

root = pathlib.Path(__file__).resolve().parent.parent
out = root / "public/brand"
BG = (21, 21, 21, 255)  # the badge's dark background

src = Image.open(root / "tools/icon-source.png").convert("RGBA")
side = max(src.size)
sq = Image.new("RGBA", (side, side), (0, 0, 0, 0))          # rounded badge, transparent corners
sq.paste(src, ((side - src.width) // 2, (side - src.height) // 2), src)

def flat(scale=1.0):
    # Full-bleed square with a solid background (iOS and Android mask the corners themselves).
    bg = Image.new("RGBA", (side, side), BG)
    s = int(side * scale)
    art = sq.resize((s, s), Image.LANCZOS)
    o = (side - s) // 2
    bg.alpha_composite(art, (o, o))
    return bg

def save(img, size, name, rgb=False):
    im = img.resize((size, size), Image.LANCZOS)
    (im.convert("RGB") if rgb else im).save(out / name)

save(sq, 64, "favicon-64.png")
save(sq, 192, "icon-192.png")
save(sq, 512, "icon-512.png")
save(flat(0.82), 512, "icon-maskable-512.png", rgb=True)   # keeps the mark inside Android's safe zone
save(flat(1.0), 180, "apple-touch-icon.png", rgb=True)

buf = io.BytesIO(); sq.resize((512, 512), Image.LANCZOS).save(buf, "PNG")
b64 = base64.b64encode(buf.getvalue()).decode()
(out / "icon.svg").write_text(
    f'<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="512" height="512" viewBox="0 0 512 512">'
    f'<image width="512" height="512" href="data:image/png;base64,{b64}" xlink:href="data:image/png;base64,{b64}"/></svg>')
print("icons written to", out)
