# Rebuild with `uv run scripts/scribble-font.py`. No build-time dependency.
# /// script
# requires-python = "==3.14.*"
# dependencies = ["fonttools[woff]"]
# ///
import unicodedata
from pathlib import Path

from fontTools.fontBuilder import FontBuilder
from fontTools.pens.ttGlyphPen import TTGlyphPen
from fontTools.ttLib.tables._c_m_a_p import CmapSubtable


def stroke(rise):
    pen = TTGlyphPen(None)
    pen.moveTo((-35, 60))
    pen.qCurveTo((215, 410 + rise), (178, 154))
    pen.qCurveTo((405, 435 - rise), (346, 103))
    pen.qCurveTo((525, 302), (648, 136))
    pen.lineTo((602, 50))
    pen.qCurveTo((520, 177), (337, 5))
    pen.qCurveTo((220, -57), (263, 180 - rise // 2))
    pen.qCurveTo((31, -133), (94, 132 + rise // 2))
    pen.lineTo((5, 0))
    pen.closePath()
    return pen.glyph()


# Chromium rejects format 13 (many characters to one glyph). Repeat the pen
# strokes in runs so format 12 can encode each run as one contiguous range.
ink = [f"ink{i}" for i in range(512)]
font = FontBuilder(1000, isTTF=True)
font.setupGlyphOrder([".notdef", *ink])
font.setupGlyf(
    {
        ".notdef": TTGlyphPen(None).glyph(),
        **{name: stroke((i % 3 - 1) * 64) for i, name in enumerate(ink)},
    }
)
font.setupHorizontalMetrics({".notdef": (600, 0), **dict.fromkeys(ink, (612, -35))})
font.setupHorizontalHeader(ascent=800, descent=-200)
font.setupNameTable(
    {
        "familyName": "Dotflowy Scribble",
        "styleName": "Regular",
        "psName": "DotflowyScribble-Regular",
        "fullName": "Dotflowy Scribble Regular",
    }
)
font.setupCharacterMap({})
cmap = CmapSubtable.newSubtable(12)
cmap.platformID, cmap.platEncID, cmap.language = 3, 10, 0
# Leave whitespace, controls and variation selectors to the text engine.
cmap.cmap = {
    n: ink[n % len(ink)]
    for n in range(0x40000)
    if unicodedata.category(chr(n))[0] in "LMNPS" and not 0xFE00 <= n <= 0xFE0F
}
font.font["cmap"].tables = [cmap]
font.setupOS2(sTypoAscender=800, sTypoDescender=-200, usWinAscent=800, usWinDescent=200)
font.setupPost()
font.font["head"].created = font.font["head"].modified = 2082844800
font.font.recalcTimestamp = False
font.font.flavor = "woff2"
font.save(Path(__file__).resolve().parents[1] / "src/assets/fonts/scribble.woff2")
