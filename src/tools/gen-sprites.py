"""
Generates the field's tree, rock and reed sprite sheets (editor's feedback #6: better
assets for the trees and rocks) — `public/art/tree-crowns.png`, `boulders.png` and
`reed-beds.png`. The PNGs are the masters (the game loads their WebP twins, written by
`art-webp.py`, so rerun that afterwards); rerun this only to change the art:

    python3 src/tools/gen-sprites.py

Each sheet is a 3 x 3 grid of 256 px cells, one top-down sprite per cell, drawn in the
field's graphite-on-paper style: lit from the north-west, shaded with pencil hatching on
the far side, transparent around the sprite so overlapping stands occlude each other.
Deterministic (fixed seeds). Needs Pillow and numpy.
"""

import math
import pathlib
import random

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

CELL = 256
OUT = pathlib.Path(__file__).resolve().parents[2] / "public" / "art"
LIGHT = (-0.6, -0.8)  # the light comes from the north-west


def outline(rng: random.Random, radius: float, lobes: int, depth: float, jitter: float, points: int = 180):
    """A closed, roughly circular outline: a radius bumped by `lobes` round lobes plus a little noise."""
    phase = rng.random() * math.tau
    bumps = [(rng.uniform(0.6, 1.0), rng.uniform(-0.3, 0.3)) for _ in range(lobes)]
    out = []
    for i in range(points):
        a = i / points * math.tau
        lobe = abs(math.sin((a + phase) * lobes / 2))
        k = bumps[int(((a + phase) % math.tau) / math.tau * lobes) % lobes]
        r = radius * (1 - depth + depth * lobe ** 0.6 * k[0]) + radius * jitter * (rng.random() - 0.5)
        out.append((CELL / 2 + math.cos(a) * r, CELL / 2 + math.sin(a) * r))
    return out


def mask_of(poly) -> np.ndarray:
    img = Image.new("L", (CELL, CELL), 0)
    ImageDraw.Draw(img).polygon(poly, fill=255)
    return np.asarray(img, dtype=np.float32) / 255


def shade_field(mask: np.ndarray, dome: float) -> np.ndarray:
    """0 (lit) .. 1 (shadow) over the mask: a dome lit from the north-west, darker toward the rim's far side."""
    ys, xs = np.mgrid[0:CELL, 0:CELL].astype(np.float32)
    dx = (xs - CELL / 2) / (CELL / 2)
    dy = (ys - CELL / 2) / (CELL / 2)
    facing = -(dx * LIGHT[0] + dy * LIGHT[1])  # +1 on the shadow side
    blur = np.asarray(Image.fromarray((mask * 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(10)), dtype=np.float32) / 255
    rim = 1 - blur
    return np.clip(0.5 + 0.45 * facing + dome * rim, 0, 1) * mask


def hatch(draw: ImageDraw.ImageDraw, rng: random.Random, mask: np.ndarray, shade: np.ndarray, angle: float, spacing: int, darkness: int, curl: float = 0.0):
    """Short parallel pencil strokes, denser and darker where the shade is deeper."""
    ca, sa = math.cos(angle), math.sin(angle)
    for _ in range(int(CELL * CELL / spacing / 6)):
        x, y = rng.uniform(0, CELL - 1), rng.uniform(0, CELL - 1)
        s = shade[int(y), int(x)]
        if mask[int(y), int(x)] < 0.5 or rng.random() > s ** 1.4:
            continue
        length = rng.uniform(5, 12)
        bend = curl * rng.uniform(-1, 1)
        x2, y2 = x + ca * length, y + sa * length
        mx, my = (x + x2) / 2 - sa * bend, (y + y2) / 2 + ca * bend
        tone = int(255 - darkness * (0.35 + 0.65 * s) * rng.uniform(0.7, 1.0))
        draw.line([(x, y), (mx, my), (x2, y2)], fill=(tone, tone, tone), width=1)


def grain(img: Image.Image, rng: random.Random, mask: np.ndarray, amount: float) -> Image.Image:
    a = np.asarray(img, dtype=np.float32)
    noise = np.random.default_rng(rng.randrange(1 << 30)).normal(0, amount, (CELL, CELL, 1))
    a = np.clip(a + noise * mask[..., None], 0, 255)
    return Image.fromarray(a.astype(np.uint8))


def wash(mask: np.ndarray, shade: np.ndarray, tint: tuple[int, int, int], strength: float) -> Image.Image:
    """A pale tinted wash, a touch darker on the shadow side."""
    a = np.ones((CELL, CELL, 3), dtype=np.float32) * 255
    for c in range(3):
        a[..., c] -= mask * (255 - tint[c]) * strength * (0.55 + 0.45 * shade)
    return Image.fromarray(np.clip(a, 0, 255).astype(np.uint8))


def clip_layer(layer: Image.Image, mask: np.ndarray) -> Image.Image:
    """Keep a pencil layer (white = no mark) only inside the mask."""
    a = np.asarray(layer, dtype=np.float32)
    a = 255 - (255 - a) * mask[..., None]
    return Image.fromarray(np.clip(a, 0, 255).astype(np.uint8))


def multiply(base: Image.Image, layer: Image.Image) -> Image.Image:
    return Image.fromarray((np.asarray(base, dtype=np.float32) * np.asarray(layer, dtype=np.float32) / 255).astype(np.uint8))


def tree(rng: random.Random) -> Image.Image:
    """A canopy of leaf clusters: each lit on its north-west and shaded in a crescent to the south-east."""
    crowns = rng.choice([1, 1, 1, 2, 3])
    centres = [(CELL / 2, CELL / 2, CELL * 0.4)] if crowns == 1 else []
    for i in range(crowns if crowns > 1 else 0):
        a = i / crowns * math.tau + rng.random()
        centres.append((CELL / 2 + math.cos(a) * CELL * 0.11, CELL / 2 + math.sin(a) * CELL * 0.11, CELL * rng.uniform(0.27, 0.31)))
    clusters = []
    for cx, cy, cr in centres:
        for _ in range(int(cr * 0.9)):
            ang = rng.uniform(0, math.tau)
            d = cr * math.sqrt(rng.random()) * 0.8
            clusters.append((cx + math.cos(ang) * d, cy + math.sin(ang) * d, rng.uniform(cr * 0.16, cr * 0.3)))
    clusters.sort(key=lambda c: c[1] + c[0] * 0.3)  # north-west first, so the south-east ones overlap them
    tone = np.full((CELL, CELL), 255.0, dtype=np.float32)
    total = np.zeros((CELL, CELL), dtype=np.float32)
    ys, xs = np.mgrid[0:CELL, 0:CELL].astype(np.float32)
    for x, y, r in clusters:
        d = np.hypot(xs - x, ys - y)
        inside = d <= r
        # Shadow side: distance along the light direction from the cluster's centre.
        along = ((xs - x) * -LIGHT[0] + (ys - y) * -LIGHT[1]) / r
        t = np.clip(0.5 + 0.55 * along, 0, 1) ** 1.6
        rim = np.clip((d - r * 0.82) / (r * 0.18), 0, 1)
        value = 232 - 120 * t - 50 * rim * t
        tone = np.where(inside, value, tone)
        total = np.maximum(total, inside.astype(np.float32))
    soft = np.asarray(Image.fromarray(tone.astype(np.uint8)).filter(ImageFilter.GaussianBlur(0.8)), dtype=np.float32)
    rgb = np.stack([soft * 0.93 + 8, soft * 0.97 + 6, soft * 0.9 + 6], axis=-1)
    rgb = np.where(total[..., None] > 0, rgb, 255)
    img = Image.fromarray(np.clip(rgb, 0, 255).astype(np.uint8))
    # Pencil texture: short curled strokes, denser in the shade, kept inside the canopy.
    shade = np.clip((255 - soft) / 160, 0, 1) * total
    marks = Image.new("RGB", (CELL, CELL), (255, 255, 255))
    hatch(ImageDraw.Draw(marks), rng, total, shade, math.radians(rng.uniform(30, 60)), 2, 120, curl=2.0)
    img = multiply(img, clip_layer(marks, total))
    # The canopy's outer edge, firmer on the shadow side.
    edge = np.asarray(Image.fromarray((total * 255).astype(np.uint8)).filter(ImageFilter.FIND_EDGES), dtype=np.float32) / 255
    ys2, xs2 = ys - CELL / 2, xs - CELL / 2
    side = np.clip(0.5 + 0.5 * (xs2 * -LIGHT[0] + ys2 * -LIGHT[1]) / (CELL / 2), 0, 1)
    line = 1 - edge * (0.45 + 0.5 * side)
    img = multiply(img, Image.fromarray(np.repeat((line * 255)[..., None], 3, axis=2).astype(np.uint8)))
    return grain(img, rng, total, 5)


def boulder(rng: random.Random) -> Image.Image:
    """Irregular stones broken into facets (Voronoi cells round scattered seeds): each facet a flat
    tone, darker the further it lies toward the shadow side, its borders drawn as cracks."""
    stones = [(CELL * 0.4, 0.0, 0.0)]
    if rng.random() < 0.55:
        a = rng.random() * math.tau
        stones.append((CELL * rng.uniform(0.11, 0.17), math.cos(a) * CELL * 0.33, math.sin(a) * CELL * 0.33))
    ys, xs = np.mgrid[0:CELL, 0:CELL].astype(np.float32)
    tone = np.full((CELL, CELL), 255.0, dtype=np.float32)
    cracks = np.zeros((CELL, CELL), dtype=bool)
    total = np.zeros((CELL, CELL), dtype=np.float32)
    for r, ox, oy in stones:
        cx, cy = CELL / 2 + ox, CELL / 2 + oy
        poly = [(x + ox, y + oy) for x, y in outline(rng, r, rng.randint(3, 5), 0.1, 0.05, points=90)]
        m = mask_of(poly)
        seeds = []
        while len(seeds) < rng.randint(8, 13):
            a, d = rng.uniform(0, math.tau), r * math.sqrt(rng.random()) * 0.9
            seeds.append((cx + math.cos(a) * d, cy + math.sin(a) * d))
        dist = np.stack([np.hypot(xs - sx, ys - sy) for sx, sy in seeds])
        cell = np.argmin(dist, axis=0)
        values = []
        for sx, sy in seeds:
            facing = ((sx - cx) * -LIGHT[0] + (sy - cy) * -LIGHT[1]) / r  # +1 toward the shadow side
            values.append(214 - 70 * max(0.0, facing) + 22 * min(0.0, facing) - 22 * rng.random())
        stone = np.array(values, dtype=np.float32)[cell]
        # A dome on top of the facets: the rim falls away into shade.
        rim = np.clip(np.hypot(xs - cx, ys - cy) / r, 0, 1) ** 3
        side = np.clip(0.5 + 0.5 * ((xs - cx) * -LIGHT[0] + (ys - cy) * -LIGHT[1]) / r, 0, 1)
        stone = stone - 55 * rim * side
        tone = np.where(m > 0.5, stone, tone)
        edge = np.zeros_like(cracks)
        edge[:, 1:] |= cell[:, 1:] != cell[:, :-1]
        edge[1:, :] |= cell[1:, :] != cell[:-1, :]
        cracks |= edge & (m > 0.5)
        total = np.maximum(total, m)
    tone = np.where(cracks, tone - 70, tone)
    rgb = np.stack([tone, tone - 2, tone - 7], axis=-1)
    rgb = np.where(total[..., None] > 0.5, rgb, 255)
    img = Image.fromarray(np.clip(rgb, 0, 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(0.5))
    shade = np.clip((255 - np.asarray(img.convert("L"), dtype=np.float32)) / 150, 0, 1) * total
    marks = Image.new("RGB", (CELL, CELL), (255, 255, 255))
    hatch(ImageDraw.Draw(marks), rng, total, shade, math.radians(rng.uniform(35, 55)), 2, 140)
    img = multiply(img, clip_layer(marks, total))
    edge = np.asarray(Image.fromarray((total * 255).astype(np.uint8)).filter(ImageFilter.FIND_EDGES), dtype=np.float32) / 255
    img = multiply(img, Image.fromarray(np.repeat(((1 - 0.8 * edge) * 255)[..., None], 3, axis=2).astype(np.uint8)))
    draw = ImageDraw.Draw(img)
    for _ in range(110):
        x, y = rng.uniform(0, CELL - 1), rng.uniform(0, CELL - 1)
        if total[int(y), int(x)] > 0.5 and shade[int(y), int(x)] < 0.4:
            s = rng.uniform(0.8, 2.0)
            draw.ellipse([x - s, y - s, x + s, y + s], fill=(160, 162, 142))
    return grain(img, rng, total, 6)


def reeds(rng: random.Random) -> Image.Image:
    """A reed bed: many small tussocks, each a tight fan of blades leaning the same way, a few with seed heads."""
    poly = outline(rng, CELL * 0.4, rng.randint(5, 8), 0.2, 0.08)
    m = mask_of(poly)
    shade = shade_field(m, 0.2)
    img = wash(m, shade, (182, 180, 136), 0.45)
    marks = Image.new("RGB", (CELL, CELL), (255, 255, 255))
    draw = ImageDraw.Draw(marks)
    lean = rng.uniform(-0.5, 0.5) - math.pi / 2  # blades lean roughly north, as if wind-bent
    tussocks = []
    while len(tussocks) < 60:
        x, y = rng.uniform(0, CELL - 1), rng.uniform(0, CELL - 1)
        if m[int(y), int(x)] > 0.5:
            tussocks.append((x, y))
    tussocks.sort(key=lambda t: t[1])
    for x, y in tussocks:
        for _ in range(rng.randint(9, 15)):
            a = lean + rng.uniform(-0.9, 0.9)
            length = rng.uniform(8, 20)
            bend = rng.uniform(-3, 3)
            ex, ey = x + math.cos(a) * length, y + math.sin(a) * length
            mx, my = (x + ex) / 2 - math.sin(a) * bend, (y + ey) / 2 + math.cos(a) * bend
            tone = rng.randint(80, 140)
            draw.line([(x, y), (mx, my), (ex, ey)], fill=(tone, tone - 2, tone - 18), width=1)
            if rng.random() < 0.08:
                draw.ellipse([ex - 1.5, ey - 3, ex + 1.5, ey + 3], fill=(112, 100, 78))
        draw.ellipse([x - 2, y - 1.5, x + 2, y + 1.5], fill=(120, 116, 92))
    img = multiply(img, clip_layer(marks, m))
    return grain(img, rng, m, 4)


def with_alpha(img: Image.Image) -> Image.Image:
    """Transparent wherever the sprite left plain white paper, with a slightly softened edge."""
    a = np.asarray(img, dtype=np.uint8)
    alpha = Image.fromarray(np.where(a.min(axis=2) >= 250, 0, 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(0.7))
    out = img.convert("RGBA")
    out.putalpha(alpha)
    return out


def sheet(name: str, draw_one, seed: int) -> None:
    rng = random.Random(seed)
    out = Image.new("RGBA", (CELL * 3, CELL * 3), (255, 255, 255, 0))
    for i in range(9):
        out.paste(with_alpha(draw_one(rng)), ((i % 3) * CELL, (i // 3) * CELL))
    out.save(OUT / f"{name}.png", optimize=True)
    print(f"wrote {OUT / name}.png")


if __name__ == "__main__":
    sheet("tree-crowns", tree, 11)
    sheet("boulders", boulder, 23)
    sheet("reed-beds", reeds, 37)
