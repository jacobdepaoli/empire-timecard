# Builds the square app icons from the Empire Electric badge logo.
# The icon is the "E" from the EMPIRE wordmark over the green lightning line.
# Usage: python3 tools/make-icons.py   (needs rsvg-convert)
import re, subprocess, pathlib
root = pathlib.Path(__file__).resolve().parent.parent
src = (root / "public/brand/logo-on-dark.svg").read_text()
paths = re.findall(r'<path fill="(#[0-9A-F]+)" fill-rule="evenodd" d="([^"]*)"', src)
split = lambda d: [x for x in re.split(r'(?=M)', d.strip()) if x.strip()]
E = split(paths[0][1])[0]                                  # first letter of EMPIRE
B = max(split(paths[1][1]), key=lambda sp: len(sp))        # the lightning line
GREEN = "#65BF3D"

def mark(cx, cy, k=1.0):
    es, bsx, bsy = 1.15 * k, 0.34 * k, 0.95 * k
    eh, bh, gap = 192 * es, 110 * bsy, 24 * k
    top = cy - (eh + gap + bh) / 2
    ex, bx = cx - 190 * es / 2, cx - 1216 * bsx / 2
    return (f'<path fill="#FFFFFF" fill-rule="evenodd" transform="translate({ex:.2f},{top:.2f}) scale({es:.4f}) translate(-150,-80)" d="{E}"/>'
            f'<path fill="{GREEN}" fill-rule="evenodd" transform="translate({bx:.2f},{top + eh + gap:.2f}) scale({bsx:.4f},{bsy:.4f}) translate(-150,-282)" d="{B}"/>')

def icon(border=True, k=1.0):
    bg = (f'<rect width="512" height="512" rx="104" fill="{GREEN}"/><rect x="14" y="14" width="484" height="484" rx="92" fill="#000000"/>'
          if border else '<rect width="512" height="512" fill="#000000"/>')
    return f'<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">{bg}{mark(256, 256, k)}</svg>'

out = root / "public/brand"
(out / "icon.svg").write_text(icon())
tmp = pathlib.Path("/tmp")
(tmp / "maskable.svg").write_text(icon(border=False, k=0.78))   # Android: content inside the safe zone
(tmp / "apple.svg").write_text(icon(border=False, k=0.92))      # iOS rounds the corners itself
run = lambda w, s, o: subprocess.run(["rsvg-convert", "-w", str(w), str(s), "-o", str(out / o)], check=True)
run(64, out / "icon.svg", "favicon-64.png")
run(192, out / "icon.svg", "icon-192.png")
run(512, out / "icon.svg", "icon-512.png")
run(512, tmp / "maskable.svg", "icon-maskable-512.png")
run(180, tmp / "apple.svg", "apple-touch-icon.png")
print("icons written to", out)
