# SPDX-License-Identifier: AGPL-3.0-only
"""Keraia, engraved. A letter is a folded sheet, its planes are cut in strokes of one direction, and a stroke is as thick as the plane is dark there.
Everything is exact: the tone of a plane is linear, so each stroke is a polygon with straight edges. Plain Python; the pictures are made by rsvg-convert.

  python3 keraia.py          writes svg/ and png/

Grid: 80 units high, x to the right, y down. A plane: three corners and the ink at each of them, 0 is paper, 1 and more is solid."""
from math import cos, floor, pi, sin
from pathlib import Path
from subprocess import run

HERE = Path(__file__).parent

WAY = -pi / 5                                      # the strokes of the sign: 36 degrees, up to the right; those of the word: 45, as its edges
INK = {"light": "#1c1f24", "dark": "#e2e5eb"}; PAPER = {"light": "#f9f9f6", "dark": "#15191e"}
ACCENT = {"light": "#006d76", "dark": "#6cd5d7"}   # the client's cyan, on the free stroke only

K = [
    ((-2, 3), (22, -3), (9, 34), .90, .34, .06), ((-2, 3), (9, 34), (3, 82), .90, .06, .98), ((22, -3), (20, 24), (9, 34), .34, .74, .06),
    ((20, 24), (22, 52), (9, 34), .74, .16, .06), ((9, 34), (22, 52), (3, 82), .06, .16, .98), ((22, 52), (19, 78), (3, 82), 1.2, .78, 1.2),
    ((20, 24), (52, 50), (22, 52), 1.2, .80, 1.2), ((52, 50), (78, 81), (22, 52), .22, .66, .02), ((52, 50), (81, 74), (78, 81), .95, 1.2, 1.2),
]
ARM = [((30, 20), (70, -5), (52, 12), .52, .92, .05), ((30, 20), (52, 12), (41, 33), .52, .05, .30), ((70, -5), (41, 33), (52, 12), 1.2, .95, 1.2)]
# The word stands straight: upright stems, one base line, one height. Its outlines are those of "The stroke" (work/k-sign/signs.py), folded inside only.
STEM = [((0, 0), (20, 0), (9, 34), .90, .34, .06), ((0, 0), (9, 34), (0, 80), .90, .06, .98), ((20, 0), (20, 50), (9, 34), .34, .30, .06),
        ((9, 34), (20, 50), (0, 80), .06, .16, .98), ((20, 50), (20, 80), (0, 80), 1.2, .78, 1.2)]
LETTERS = {
    "K": STEM + [
        ((20, 20), (47.5, 47.5), (20, 50), 1.2, .80, 1.2), ((47.5, 47.5), (50, 80), (20, 50), .20, .45, .02), ((47.5, 47.5), (69, 80), (50, 80), .20, .66, .45),
        ((47.5, 47.5), (75, 75), (69, 80), .95, 1.2, 1.2), ((75, 75), (75, 80), (69, 80), 1.2, 1.2, 1.2)],
    "E": STEM + [
        ((20, 0), (54, 0), (20, 18), .60, .08, .30), ((54, 0), (54, 18), (20, 18), 1.2, 1.2, .85),
        ((20, 62), (57, 62), (20, 80), .10, .05, .55), ((57, 62), (57, 80), (20, 80), 1.2, 1.2, .80),
        ((26, 33), (55, 33), (26, 46), .55, .08, .25), ((55, 33), (55, 46), (26, 46), 1.2, 1.2, .85)],
    "R": STEM + [
        ((20, 0), (50, 0), (20, 18), .60, .14, .30), ((50, 0), (44, 18), (20, 18), .14, .05, .30), ((50, 0), (65, 15), (44, 18), .14, .75, .05),
        ((65, 15), (65, 34), (44, 18), 1.2, 1.2, .90), ((65, 34), (44, 32), (44, 18), 1.2, .95, .90), ((65, 34), (50, 49), (44, 32), .60, .12, .30),
        ((50, 49), (20, 32), (44, 32), .12, .55, .30), ((50, 49), (20, 49), (20, 32), .12, .50, .55),
        ((28, 55), (48, 55), (53, 80), .05, .25, .50), ((48, 55), (61, 80), (53, 80), .25, .66, .50),
        ((48, 55), (68, 75), (61, 80), .90, 1.2, 1.2), ((68, 75), (68, 80), (61, 80), 1.2, 1.2, 1.2)],
    "A": [((32, 0), (43, 27.5), (0, 80), .45, .05, .92), ((43, 27.5), (22, 80), (0, 80), .05, .30, .92), ((32, 0), (54, 0), (43, 27.5), .45, .75, .05),
          ((54, 0), (70, 40), (43, 27.5), 1.2, .85, 1.2), ((70, 40), (64, 80), (43, 27.5), .20, .60, .04), ((70, 40), (86, 80), (64, 80), .90, 1.2, 1.2),
          ((38.86, 54), (47.14, 54), (34.06, 66), .30, .08, .60), ((47.14, 54), (51.94, 66), (34.06, 66), 1.2, 1.2, .85)],
    "I": STEM,
}
STRAIGHT_ARM = [((29, 21), (50, 0), (65, 0), .30, .45, .80), ((29, 21), (65, 0), (46, 18), .30, .80, .05), ((29, 21), (46, 18), (39, 31), .30, .05, .30),
                ((65, 0), (65, 5), (46, 18), 1.2, 1.2, .95), ((65, 5), (39, 31), (46, 18), 1.2, 1.2, .95)]
GAPS = [10, 10, 5, 9, 9]                             # after K, E, R, A, I

# One solid sheet with its folds left open, for sizes at which strokes run together.
ICON = [[(-2, 3), (22, -3), (20, 22), (22, 50), (3, 77)], [(21.4, 55), (19, 78), (5.5, 81.5)], [(23, 24.5), (52, 48), (25, 50)], [(27, 53.6), (52, 51.6), (81, 74), (78, 81)]]
ICON_ARM = [[(30, 20), (70, -5), (41, 33)]]


def cut(polygon, a, b, c):
    """What of the polygon lies where a*x + b*y + c <= 0."""
    out = []
    for (px, py), (qx, qy) in zip(polygon, polygon[1:] + polygon[:1]):
        p, q = a * px + b * py + c, a * qx + b * qy + c
        if p <= 0: out.append((px, py))
        if (p < 0 < q) or (q < 0 < p): out.append((px + (qx - px) * p / (p - q), py + (qy - py) * p / (p - q)))
    return out


def linear(plane):
    """The tone of a plane as a*x + b*y + c."""
    (x0, y0), (x1, y1), (x2, y2), t0, t1, t2 = plane
    area = (x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0)
    a = ((t1 - t0) * (y2 - y0) - (t2 - t0) * (y1 - y0)) / area
    b = ((t2 - t0) * (x1 - x0) - (t1 - t0) * (x2 - x0)) / area
    return a, b, t0 - a * x0 - b * y0


def strokes(planes, pitch, theme="light", thin=.12, way=WAY):
    """All strokes of these planes. On dark paper the light is drawn and the shadow left out."""
    for plane in planes:
        corners = list(plane[:3])
        cx, cy = sum(x for x, _ in corners) / 3, sum(y for _, y in corners) / 3
        # A hair larger than it is, so that no seam shows between two planes.
        corners = [(x + (x - cx) * .004, y + (y - cy) * .004) for x, y in corners]
        if theme == "light" and min(plane[3:]) >= 1: yield corners; continue
        a, b, c = linear(plane)
        if theme == "dark": a, b, c = -a, -b, 1 - c
        a, b, c = a * (1 - thin), b * (1 - thin), thin + c * (1 - thin)      # the width, as a share of the pitch
        if theme == "dark": least = thin
        else: least = 0
        ux, uy = -sin(way) / pitch, cos(way) / pitch
        across = [x * ux + y * uy for x, y in corners]
        for k in range(floor(min(across)), floor(max(across)) + 1):
            middle = k + .5
            whole = cut(cut(corners, ux - a / 2, uy - b / 2, -middle - c / 2), -ux - a / 2, -uy - b / 2, middle - c / 2)
            if len(whole) > 2: yield whole
            if least:   # a plane in shadow keeps its thinnest strokes
                fine = cut(cut(corners, ux, uy, -middle - least / 2), -ux, -uy, middle - least / 2)
                if len(fine) > 2: yield fine


def path(polygons, colour, by=1.0, dx=0.0, dy=0.0):
    d = "".join("M" + "L".join(f"{x * by + dx:.3f} {y * by + dy:.3f}" for x, y in p) + "Z" for p in polygons)
    return f'<path fill="{colour}" d="{d}"/>'


def engraved(theme, pitch, by, dx, dy, accent=False, way=-pi / 4):
    """The whole word, 80 units high from 0. How far it reaches is the second value."""
    x, out = 0, ""
    for n, name in enumerate("KERAIA"):
        moved = lambda planes: [tuple((a + x, b) for a, b in plane[:3]) + plane[3:] for plane in planes]
        out += path(strokes(moved(LETTERS[name]), pitch, theme, way=way), INK[theme], by, dx, dy)
        if n == 0: out += path(strokes(moved(STRAIGHT_ARM), pitch, theme, way=way), (ACCENT if accent else INK)[theme], by, dx, dy)
        x += max(cx for plane in LETTERS[name] for cx, _ in plane[:3]) + (GAPS[n] if n < 5 else 0)
    return out, x


def svg(name, width, height, body, theme=None):
    paper = f'<rect width="{width}" height="{height}" fill="{PAPER[theme]}"/>' if theme else ""
    (HERE / "svg").mkdir(exist_ok=True)
    (HERE / "svg" / f"{name}.svg").write_text(f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {width} {height}"><title>Keraia</title>{paper}{body}</svg>\n')


def sign(theme, pitch, by, dx, dy, accent=False):
    return path(strokes(K, pitch, theme), INK[theme], by, dx, dy) + path(strokes(ARM, pitch, theme), (ACCENT if accent else INK)[theme], by, dx, dy)


def centred(side, share):
    """The letter reaches from -2 to 81 and from -5 to 82."""
    by = side * share / 87
    return by, side / 2 - 39.5 * by, side / 2 - 38.5 * by


def png(name, width, out=None):
    (HERE / "png").mkdir(exist_ok=True)
    run(["rsvg-convert", "-w", str(width), HERE / "svg" / f"{name}.svg", "-o", HERE / "png" / f"{out or name}.png"], check=True)


if __name__ == "__main__":
    _, wide = engraved("light", 1.9, 1, 0, 0)          # from 0 to `wide` and from 0 to 80
    for theme in ("light", "dark"):
        for accent in (False, True):
            mark = f"{theme}{'-accent' if accent else ''}"
            svg(f"avatar-{mark}", 750, 750, sign(theme, 1.7, *centred(750, .74), accent), theme); png(f"avatar-{mark}", 750)
            by = 1344 * .84 / wide
            svg(f"wide-{mark}", 1344, 544, engraved(theme, 1.9, by, 1344 * .08, 272 - 40 * by, accent)[0], theme); png(f"wide-{mark}", 1344)
            # For a page that has a colour of its own: no paper and no margin.
            by = 1200 / wide
            svg(f"word-{mark}", 1200, round(80 * by), engraved(theme, 1.9, by, 0, 0, accent)[0])
            by, dx, dy = centred(32, .96)
            svg(f"icon-{mark}", 32, 32, path(ICON, INK[theme], by, dx, dy) + path(ICON_ARM, (ACCENT if accent else INK)[theme], by, dx, dy))
            for size in (48, 32, 16): png(f"icon-{mark}", size, f"icon-{mark}-{size}")
