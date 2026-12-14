"""Encode the shipped field artwork as WebP: `uv run --with pillow python src/tools/art-webp.py`.

Every `public/art/*.png` is the master; the game loads its `.webp` twin, written here
beside it (quality 90, slowest/best method; alpha kept lossless). The art is drawn well
below its native size, so quality 90 is indistinguishable in play while the download is
about a sixth of the PNGs'. Rerun after adding or changing any PNG in `public/art`;
`src/app/art.test.ts` fails while a PNG has no WebP twin.
"""

from pathlib import Path

from PIL import Image

ART = Path(__file__).resolve().parents[2] / "public" / "art"

for png in sorted(ART.glob("*.png")):
    webp = png.with_suffix(".webp")
    Image.open(png).save(webp, "WEBP", quality=90, method=6, alpha_quality=100)
    print(f"{png.name}: {png.stat().st_size / 1e6:.2f} MB -> {webp.name}: {webp.stat().st_size / 1e6:.2f} MB")
