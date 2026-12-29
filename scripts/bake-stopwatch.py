"""Copy the stopwatch kit's SVGs into the page, cleaned.

The kit (art/stopwatch-kit/assets/, kept as delivered) repeats the same five gradient
definitions in every file whether it uses them or not. This drops the unused ones and
writes public/art/stopwatch/<name>.svg. The tall screen frame becomes two pieces, a top
and a bottom bracket, so the page can place them without stretching the corners.

    python scripts/bake-stopwatch.py           write the files
    python scripts/bake-stopwatch.py --check   exit 1 if any file is missing or stale
"""
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / "art" / "stopwatch-kit" / "assets"
OUT = ROOT / "public" / "art" / "stopwatch"

# Pieces cut from one source file by changing its viewBox: name -> (source, x, y, w, h).
CROPS = {
    "chassis_top": ("chassis/screen_chassis.svg", 0, 0, 300, 140),
    "chassis_bottom": ("chassis/screen_chassis.svg", 0, 460, 300, 140),
}
# Used whole. screen_chassis is only used through CROPS.
WHOLE = [
    "buttons/button_neutral", "buttons/button_primary_green", "buttons/button_primary_red",
    "chassis/header_panel", "chassis/telemetry_panel",
    "chronometer/chronometer_ring", "chronometer/dial_ticks",
    "chronometer/energy_ring_cyan", "chronometer/energy_ring_violet",
    "chronometer/holographic_grid", "chronometer/holographic_planet",
    "effects/energy_glow", "effects/energy_waveform", "effects/hologram_emitter",
    "icons/flag", "icons/pause", "icons/play", "icons/reset",
]


def clean(svg):
    """Keep only the gradients the drawing refers to; drop <defs> if none are left."""
    match = re.search(r"<defs>(.*?)</defs>", svg, re.S)
    if not match:
        return svg
    body = svg[:match.start()] + svg[match.end():]
    used = set(re.findall(r"url\(#([\w-]+)\)", body))
    kept = [g.group(0) for g in re.finditer(r"<(linearGradient|radialGradient)\b[^>]*\bid=\"([\w-]+)\".*?</\1>", match.group(1), re.S)
            if g.group(2) in used]
    defs = f"<defs>{''.join(kept)}</defs>" if kept else ""
    return svg[:match.start()] + defs + svg[match.end():]


def crop(svg, x, y, w, h):
    svg = re.sub(r'viewBox="[^"]*"', f'viewBox="{x} {y} {w} {h}"', svg, count=1)
    svg = re.sub(r'\bwidth="[^"]*"', f'width="{w}"', svg, count=1)
    return re.sub(r'\bheight="[^"]*"', f'height="{h}"', svg, count=1)


def outputs():
    files = {}
    for name in WHOLE:
        files[f"{Path(name).name}.svg"] = clean((SRC / f"{name}.svg").read_text(encoding="utf-8")).strip() + "\n"
    for name, (source, *box) in CROPS.items():
        files[f"{name}.svg"] = crop(clean((SRC / source).read_text(encoding="utf-8")), *box).strip() + "\n"
    return files


def main():
    check = "--check" in sys.argv[1:]
    stale = []
    for name, text in outputs().items():
        path = OUT / name
        if check:
            if not path.exists() or path.read_text(encoding="utf-8") != text:
                stale.append(name)
            continue
        OUT.mkdir(parents=True, exist_ok=True)
        path.write_text(text, encoding="utf-8", newline="\n")
    if check and stale:
        print("stale or missing:", ", ".join(stale))
        sys.exit(1)
    if not check:
        total = sum(p.stat().st_size for p in OUT.glob("*.svg"))
        print(f"wrote {len(list(OUT.glob('*.svg')))} files, {total} bytes, to {OUT.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
