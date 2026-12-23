# SPDX-License-Identifier: AGPL-3.0-only
"""Text of a PDF through PDFium: what a reader sees, in reading order, with its structure."""

import ctypes
import re
import unicodedata
from collections import Counter
from collections.abc import Iterator
from dataclasses import dataclass, field
from itertools import pairwise
from statistics import median
from typing import Any

from . import __version__
from .rpc import UNSUPPORTED, Failure
from .text import SUBSCRIPT, SUPERSCRIPT, Heading, citations, clean, extractor, reference_list, section_kind, sections, without_number

# PDFium is imported inside the functions: only the process that reads one document ever loads it.

LINE_HYPHENS = (0x02, 0xFFFE)
"""PDFium's sign for a hyphen at the end of a line, in place of both the hyphen and the line break."""
VISIBLE_CONTRAST = 32
"""Of 255. Text that differs from its background by less leaves no mark a reader would notice."""
MAX_PIXELS = 8_000_000
PARAMS = {"contrast": VISIBLE_CONTRAST, "scale": 2, "scripts": True, "furniture": True, "normalization": 1}


@dataclass
class Char:
    text: str
    left: float
    bottom: float
    right: float
    top: float
    baseline: float
    size: float
    index: int


@dataclass
class Line:
    page: int
    chars: list[Char] = field(default_factory=list)
    hyphen: bool = False
    text: str = ""
    left: float = 0
    right: float = 0
    baseline: float = 0
    size: float = 0
    bold: bool = False


def extract(data: bytes) -> dict[str, Any]:
    import pypdfium2 as pdfium

    try:
        document = pdfium.PdfDocument(data)
        count = len(document)
    except pdfium.PdfiumError as error:
        raise Failure(UNSUPPORTED, f"not a readable PDF: {error}") from None
    pages: list[list[Line]] = []
    hidden = {"elements": 0, "chars": 0}
    for number in range(count):
        try:
            page = document[number]
            pages.append(list(_lines(page, number, hidden)))
            page.close()
        except pdfium.PdfiumError as error:
            # Not left out: a text with a gap would pass for the whole document.
            raise Failure(UNSUPPORTED, f"page {number + 1} of {count} cannot be read: {error}") from None
    _drop_furniture(pages)
    text, ranges, starts = _join(pages)
    parts = sections(_headings(document, pages, starts), len(text))
    version = f"{__version__}+pdfium.{pdfium.version.PDFIUM_INFO.build}"
    return {
        "text": text,
        "pages": ranges,
        "sections": parts,
        "references": reference_list(parts, text),
        "citations": citations(text),
        "extractor": extractor("pdfium", version, PARAMS),
        "hidden": hidden,
    }


def _chars(page: Any, textpage: Any) -> Iterator[Char | str]:
    """The characters in reading order; a string stands for the end of a line."""
    import pypdfium2.raw as c

    loose = c.FS_RECTF()
    left, right, bottom, top, x, y = (ctypes.c_double() for _ in range(6))
    indices = iter(range(c.FPDFText_CountChars(textpage)))
    for index in indices:
        code = c.FPDFText_GetUnicode(textpage, index)
        # Formula fonts have signs with the same codes.
        if code in LINE_HYPHENS and c.FPDFText_IsHyphen(textpage, index) == 1:
            yield "-"
            continue
        if code in (0x0A, 0x0D):
            if code == 0x0D:
                yield ""
            continue
        c.FPDFText_GetCharBox(textpage, index, left, right, bottom, top)
        c.FPDFText_GetLooseCharBox(textpage, index, loose)
        c.FPDFText_GetCharOrigin(textpage, index, x, y)
        if 0xD800 <= code < 0xDC00 and 0xDC00 <= (low := c.FPDFText_GetUnicode(textpage, index + 1)) < 0xE000:
            # Letters and digits of formulas lie outside the first plane, and PDFium gives them in two halves.
            code = 0x10000 + ((code - 0xD800) << 10) + low - 0xDC00
            next(indices)
        # A glyph without a meaning is shown as unknown, not dropped: "p < 0.05" must not become "p 0.05".
        known = code == 0x09 or unicodedata.category(chr(code)) not in ("Cc", "Cs", "Cn")
        yield Char(chr(code) if known else "\ufffd", left.value, bottom.value, right.value, top.value, y.value, loose.top - loose.bottom, index)


def _lines(page: Any, number: int, hidden: dict[str, int]) -> Iterator[Line]:
    textpage = page.get_textpage()
    lines: list[Line] = [Line(number)]
    end: str | None = None
    for char in _chars(page, textpage):
        if isinstance(char, str):
            end = end or char or "."
            continue
        line = lines[-1]
        if end is not None and line.chars and not _same_line(line.chars[-1], char):
            line.hyphen = end == "-"
            lines.append(Line(number))
        elif end is not None and line.chars and char.left - line.chars[-1].right > 0.15 * char.size:
            line.chars.append(Char(" ", char.left, char.bottom, char.left, char.top, char.baseline, char.size, char.index))
        lines[-1].chars.append(char)
        end = None
    unseen = _unseen(page, textpage, lines)
    for line in lines:
        gone = [char for char in line.chars if char.index in unseen]
        if gone:
            hidden["elements"] += 1
            hidden["chars"] += sum(not char.text.isspace() for char in gone)
            line.chars = [char for char in line.chars if char.index not in unseen]
            line.hyphen = False
        inked = [char for char in line.chars if not char.text.isspace()]
        if not inked:
            continue
        line.size = Counter(round(char.size, 1) for char in inked).most_common(1)[0][0]
        line.baseline = median(char.baseline for char in inked if round(char.size, 1) == line.size)
        line.left, line.right = min(char.left for char in inked), max(char.right for char in inked)
        line.bold = _is_bold(textpage, inked[len(inked) // 2].index)
        line.text = clean("".join(_script(char, line) for char in line.chars)).strip()
        line.chars = []
        if line.text:
            yield line
    textpage.close()


def _same_line(before: Char, char: Char) -> bool:
    """PDFium also breaks a line after a raised or lowered character."""
    size = max(before.size, char.size)
    return abs(before.baseline - char.baseline) < 0.5 * size and -0.1 * size < char.left - before.right < 3 * size


def _script(char: Char, line: Line) -> str:
    if char.size < 0.85 * line.size:
        if char.baseline > line.baseline + 0.15 * line.size:
            return SUPERSCRIPT.get(char.text, char.text)
        if char.baseline < line.baseline - 0.05 * line.size:
            return SUBSCRIPT.get(char.text, char.text)
    return char.text


def _is_bold(textpage: Any, index: int) -> bool:
    import pypdfium2.raw as c

    name = ctypes.create_string_buffer(128)
    c.FPDFText_GetFontInfo(textpage, index, name, len(name), ctypes.c_int())
    return bool(re.search(rb"bold|black|heavy|cmbx|medi\b|-b\b", name.value.lower()))


# ---- hidden text ----


def _words(lines: list[Line]) -> Iterator[list[Char]]:
    for line in lines:
        word: list[Char] = []
        for char in line.chars:
            if not char.text.isspace():
                word.append(char)
            elif word:
                yield word
                word = []
        if word:
            yield word


def _unseen(page: Any, textpage: Any, lines: list[Line]) -> set[int]:
    """Indices of characters that a reader of the page does not see.

    One rule covers white text, transparent text, text under a figure or outside the page and
    microscopic fonts: the place of the word on the rendered page shows no contrast. Text drawn in
    the invisible mode is hidden as well, unless it is most of the page: then it is the text layer
    of a scan, and the reader sees the same words in the image.
    """
    import pypdfium2.raw as c

    words = list(_words(lines))
    if not words:
        return set()
    width, height = page.get_size()
    scale = min(2.0, (MAX_PIXELS / max(width * height, 1)) ** 0.5)
    bitmap = page.render(scale=scale, grayscale=True)
    pixels, stride = bytes(bitmap.buffer), bitmap.stride
    columns, rows = bitmap.width, bitmap.height
    px, py = ctypes.c_int(), ctypes.c_int()

    def device(x: float, y: float) -> tuple[int, int]:
        c.FPDF_PageToDevice(page, 0, 0, columns, rows, 0, x, y, px, py)
        return px.value, py.value

    def has_contrast(word: list[Char]) -> bool:
        x0, y0 = device(min(char.left for char in word), max(char.top for char in word))
        x1, y1 = device(max(char.right for char in word), min(char.bottom for char in word))
        x0, x1, y0, y1 = min(x0, x1), max(x0, x1), min(y0, y1), max(y0, y1)
        # The box of a dash or a bar is all ink; its contrast is with what lies next to it.
        x_pad, y_pad = 2 * (x1 - x0 < 4), 2 * (y1 - y0 < 4)
        low, high = 255, 0
        for row in range(max(y0 - y_pad, 0), min(y1 + y_pad + 1, rows)):
            part = pixels[row * stride + max(x0 - x_pad, 0) : row * stride + min(x1 + x_pad + 1, columns)]
            if part:
                low, high = min(low, min(part)), max(high, max(part))
                if high - low >= VISIBLE_CONTRAST:
                    return True
        return False

    def is_invisible(word: list[Char]) -> bool:
        return c.FPDFTextObj_GetTextRenderMode(c.FPDFText_GetTextObject(textpage, word[0].index)) == c.FPDF_TEXTRENDERMODE_INVISIBLE

    invisible = [word for word in words if is_invisible(word)]
    if len(invisible) * 2 > len(words):
        invisible = []
    # A lone sign is never dropped: a missing minus would be worse than a hidden one.
    chosen = invisible + [word for word in words if any(char.text.isalnum() for char in word) and not has_contrast(word)]
    bitmap.close()
    return {char.index for word in chosen for char in word}


# ---- text and structure ----


def _drop_furniture(pages: list[list[Line]]) -> None:
    """Running heads and page numbers, which would cut a sentence that goes on across the page."""

    def edge(lines: list[Line]) -> list[Line]:
        by_height = sorted(lines, key=lambda line: line.baseline)
        return by_height[:2] + by_height[-2:] if len(lines) > 4 else []

    def shape(line: Line) -> str:
        return re.sub(r"\d+", "#", line.text)

    seen = Counter(value for lines in pages for value in {shape(line) for line in edge(lines)})
    for lines in pages:
        gone = {id(line) for line in edge(lines) if seen[shape(line)] >= 3 or re.fullmatch(r"\d{1,4}(/\d{1,4})?", line.text)}
        lines[:] = [line for line in lines if id(line) not in gone]


def _starts_paragraph(before: Line, line: Line, right: float, leading: float) -> bool:
    if before.page != line.page:
        return before.text[-1:] in ".!?:" and line.text[:1].isupper()
    gap = before.baseline - line.baseline
    if gap <= 0 or abs(before.size - line.size) > 0.12 * line.size or before.bold != line.bold:
        return gap > 0 or before.left < line.left - line.size * 3
    return (
        gap > 1.3 * leading
        or before.left + 0.7 * line.size < line.left < before.left + 4 * line.size
        or (before.right < right - 3 * line.size and before.text[-1:] in ".!?:")
    )


def _join(pages: list[list[Line]]) -> tuple[str, list[list[int]], dict[int, int]]:
    lines = [line for page in pages for line in page]
    known: set[str] = set()
    for index, line in enumerate(lines):
        words = re.findall(r"[^\W\d_]+", line.text.casefold())
        # The halves of a divided word are not words.
        known.update(words[1 if index and lines[index - 1].hyphen else 0 : -1 if line.hyphen else None])
    parts: list[str] = []
    size = 0
    starts: dict[int, int] = {}
    ranges: list[list[int]] = []
    before: Line | None = None

    def write(text: str) -> None:
        nonlocal size
        parts.append(text)
        size += len(text)

    for page in pages:
        gaps: dict[float, list[float]] = {}
        for a, b in pairwise(page):
            if a.size == b.size and 0 < a.baseline - b.baseline < 3 * a.size:
                gaps.setdefault(a.size, []).append(a.baseline - b.baseline)
        right = max((line.right for line in page), default=0)
        middle = (min((line.left for line in page), default=0) + right) / 2
        # In two columns the edge of a line's own column counts.
        edge = max((line.right for line in page if line.right < middle), default=right)
        for line in page:
            if before is not None:
                if before.hyphen:
                    word = re.search(r"([^\W\d_]+)$", before.text)
                    rest = re.match(r"[^\W\d_]+", line.text)
                    joined = word and rest and (word[1] + rest[0]).casefold() in known
                    write("" if joined else "-")
                else:
                    write("\n\n" if _starts_paragraph(before, line, edge if before.right <= middle else right, median(gaps.get(line.size, [line.size * 1.2]))) else "\n")
            while len(ranges) <= line.page:
                ranges.append([size, size])
            starts[id(line)] = size
            write(line.text)
            before = line
    while len(ranges) < len(pages):
        ranges.append([size, size])
    for index, span in enumerate(ranges):
        span[1] = ranges[index + 1][0] if index + 1 < len(ranges) else size
    # Joined lines can meet in a combining mark; composing it here would move every offset after it.
    return "".join(parts), ranges, starts


def _headings(document: Any, pages: list[list[Line]], starts: dict[int, int]) -> list[Heading]:
    lines = [line for page in pages for line in page]
    if not lines:
        return []
    weight: Counter[float] = Counter()
    for line in lines:
        weight[line.size] += len(line.text)
    body = weight.most_common(1)[0][0]
    outline = _outline(document)
    numbered = re.compile(r"(\d{1,2}|[A-Z])((?:\.\d{1,2}){0,3})\.?\s+(?=[^\W\d_])")
    has_numbers = any(numbered.match(line.text) and _stands_out(line, body) for line in lines)
    found: list[Heading] = []
    for index, line in enumerate(lines):
        title = line.text
        if len(title) > 160 or not re.search(r"[^\W\d_]{2}", title):
            continue
        after = lines[index + 1] if index + 1 < len(lines) else None
        if after and _continues(line, after, body):
            title = f"{title} {after.text}"
        stands_out = _stands_out(line, body)
        kind = section_kind(line.text)
        key = _key(title)
        if (line.page, key) in outline or (line.page, _key(line.text)) in outline:
            level = outline.get((line.page, key), outline.get((line.page, _key(line.text)), 0))
        elif line.page < 2 and (match := re.match(r"(Abstract|ABSTRACT|Index Terms|Keywords)\s?[—–:.]", title)):
            # The title and the text share a line.
            title, level = match[1], 0
        elif stands_out and (match := numbered.match(title)):
            level = match[2].count(".")
        elif title.isupper() and re.match(r"[IVX]{1,5}\.\s", title):
            level = 0
        elif title[:1].isupper() and title[-1] not in ".,;:" and kind != "other" and (stands_out or title.isupper() or kind == "references"):
            title, level = line.text, 0
        elif not has_numbers and line.size > 1.1 * body and title[:1].isupper() and title[-1] not in ".,;:":
            level = 1
        else:
            continue
        found.append(Heading(starts[id(line)], title, level))
    return found


def _stands_out(line: Line, body: float) -> bool:
    return line.size > 1.05 * body or (line.bold and line.size > 0.95 * body)


def _continues(line: Line, after: Line, body: float) -> bool:
    """A long title goes on in the next line, in the same type."""
    return (
        after.page == line.page
        and after.size == line.size
        and after.bold == line.bold
        and _stands_out(line, body)
        and 0 < line.baseline - after.baseline < 1.6 * line.size
        and not re.match(r"(\d{1,2}|[A-Z])(\.\d{1,2}){0,3}\.?\s", after.text)
        and section_kind(line.text) == "other"
    )


def _key(title: str) -> str:
    return re.sub(r"\W+", "", without_number(clean(title))).casefold()


def _outline(document: Any) -> dict[tuple[int, str], int]:
    """Titles from the bookmarks of the file, by page. A bookmark only confirms a line that is on the page."""
    import pypdfium2 as pdfium

    result: dict[tuple[int, str], int] = {}
    try:
        for bookmark in document.get_toc(max_depth=4):
            target = bookmark.get_dest()
            page = target.get_index() if target else None
            if page is not None and _key(bookmark.get_title()):
                result.setdefault((page, _key(bookmark.get_title())), bookmark.level)
    except pdfium.PdfiumError:
        return {}
    return result
