# SPDX-License-Identifier: AGPL-3.0-only
"""Text of an HTML page as a reader sees it, with the standard library only.

`html.parser` is not a browser: styles from other files and scripts have no effect here. Text that
the page itself hides is left out and counted, because hidden text is how a page talks to a model
behind the reader's back.
"""

import platform
import re
import unicodedata
from dataclasses import dataclass, field
from html.parser import HTMLParser
from typing import Any

from . import __version__
from .text import SUBSCRIPT, SUPERSCRIPT, Heading, citations, clean, extractor, reference_list, sections

VOID = frozenset("area base br col embed hr img input link meta source track wbr".split())
DROPPED = frozenset("script style noscript template svg iframe object canvas audio video datalist select textarea button nav".split())
BLOCKS = frozenset(
    "address article aside blockquote body dd details dialog div dl dt fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 "
    "header hr html li main ol p pre section summary table tbody tfoot thead tr ul".split()
)
CLOSES_ITSELF = {"p": "p", "li": "li", "dt": "dt dd", "dd": "dt dd", "tr": "tr td th", "td": "td th", "th": "td th", "option": "option"}
LATEXML_CHROME = frozenset("ltx_page_header ltx_page_footer ltx_page_navbar ltx_page_logo ltx_role_newpage ltx_ERROR".split())
METADATA = frozenset("citation_doi citation_arxiv_id citation_title dc.identifier og:title".split())

HIDING = re.compile(
    r"display:none|visibility:(hidden|collapse)|font-size:(0|0?\.0\d*|[01](\.\d+)?(?=px))(px|em|rem|pt|%)?(;|!|$)|opacity:0?(\.0\d*)?(;|!|$)|color:transparent"
    r"|(left|right|top|text-indent):-\d{3,}|clip:rect\((0|1px)|clip-path:(inset\((50|100)%|circle\(0)"
)
SIMPLE_SELECTOR = re.compile(r"[a-z][\w-]*|[.#][\w-]+", re.IGNORECASE)
CODECS = re.compile(r"(iso-8859|windows)-\d{1,4}|koi8-[ru]|gb18030|big5|euc-jp")
LABELS = {
    **dict.fromkeys(("iso-8859-1", "latin1", "us-ascii", "ascii"), "cp1252"), **dict.fromkeys(("gb2312", "gbk"), "gb18030"),
    "shift_jis": "cp932", "euc-kr": "cp949", "windows-874": "cp874",
}  # fmt: skip
"""Browsers read these as a larger set than the name says. A label that is in neither list is not worth a guess: UTF-8."""
PARAMS = {"hidden": HIDING.pattern, "mathml": 1, "normalization": 1}
MAX_LINKS = 200
MAX_DEPTH = 512
"""Browsers stop nesting here as well. What is deeper is left out: nesting must not carry text past the rules."""


@dataclass
class Frame:
    tag: str
    fate: str = "shown"
    """`shown`, `dropped` or `hidden`; what is inside shares it."""
    script: dict[str, str] | None = None
    note: bool = False
    pre: bool = False
    heading: int | None = None
    opened: int = 0
    marks: str | None = None
    href: str | None = None


@dataclass
class Node:
    tag: str
    children: list["Node | str"] = field(default_factory=list)


class Reader(HTMLParser):
    def __init__(self, latexml: bool, hidden_selectors: frozenset[str]):
        super().__init__(convert_charrefs=True)
        self.latexml = latexml
        self.selectors = hidden_selectors
        self.stack: list[Frame] = []
        self.out: list[str] = []
        self.notes: list[str] = []
        self.pending = ""
        self.headings: list[Heading] = []
        self.references: list[int] | None = None
        self.cites: list[list[int]] = []
        self.hidden = {"elements": 0, "chars": 0}
        self.inside = not latexml
        self.math: list[Node] = []
        self.alttext = ""
        self.title: list[str] | None = None
        self.too_deep = 0
        self.page: dict[str, Any] = {"links": [], "metadata": {}}

    # ---- output ----

    @property
    def fate(self) -> str:
        return self.stack[-1].fate if self.stack else "shown"

    def sink(self) -> list[str]:
        return self.notes if self.stack and self.stack[-1].note else self.out

    def separate(self, mark: str) -> None:
        if len(mark) > len(self.pending) or mark == "\n\n":
            self.pending = mark

    def write(self, text: str) -> None:
        text = clean(text)
        if self.stack and self.stack[-1].pre:
            pieces = [text]
        else:
            if text[:1].isspace() or not text:
                self.separate(" ")
            pieces = [re.sub(r"[ \n\u00a0]+", " ", text).strip(" ")]
        for piece in filter(None, pieces):
            sink = self.sink()
            if sink:
                sink.extend(self.pending)
            self.pending = ""
            if sink:
                # A mark can compose with the letter before it, across the border of two elements.
                piece = unicodedata.normalize("NFC", sink.pop() + piece)
            sink.extend(piece)
        if pieces[0] and text[-1:].isspace():
            self.separate(" ")

    def paragraph(self) -> None:
        self.separate("\n\n")
        if self.notes and not (self.stack and self.stack[-1].note):
            notes, self.notes = "".join(self.notes), []
            self.write(notes)
            self.separate("\n\n")

    # ---- parser events ----

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        attributes = {name: value or "" for name, value in attrs}
        classes = frozenset(attributes.get("class", "").split())
        if self.math:
            node = Node(tag)
            self.math[-1].children.append(node)
            if tag not in VOID:
                self.math.append(node)
            return
        if tag in ("meta", "base"):
            self.metadata(tag, attributes)
        if tag == "br":
            self.separate("\n")
        if tag in VOID:
            return
        for index in range(len(self.stack) - 1, -1, -1):
            if self.stack[index].tag in CLOSES_ITSELF.get(tag, "").split():
                self.end(index)
                break
            if self.stack[index].tag in ("table", "ul", "ol", "dl", "div", "section"):
                break
        if len(self.stack) >= MAX_DEPTH:
            self.too_deep += 1
            return
        above = self.stack[-1] if self.stack else Frame("")
        frame = Frame(tag, above.fate, above.script, above.note, above.pre or tag == "pre")
        self.stack.append(frame)
        if self.latexml and tag == "article":
            self.inside = True
        if frame.fate == "shown":
            if tag in DROPPED or tag == "head" or (self.latexml and classes & LATEXML_CHROME):
                frame.fate = "dropped"
            elif self.hides(tag, attributes, classes):
                frame.fate = "hidden"
                self.hidden["elements"] += 1
        if tag == "title" and self.title is None:
            self.title = []
        if frame.fate != "shown" or not self.inside:
            return
        if tag == "math":
            self.math = [Node("math")]
            self.alttext = attributes.get("alttext", "")
        elif tag in BLOCKS:
            self.paragraph()
        elif tag in ("td", "th"):
            self.separate(" ")
        if tag == "sup":
            frame.script = SUPERSCRIPT
        elif tag == "sub":
            frame.script = SUBSCRIPT
        elif re.fullmatch("h[1-6]", tag):
            frame.heading = int(tag[1])
        elif tag == "a":
            frame.href = attributes.get("href")
        if self.latexml and "ltx_note_outer" in classes:
            frame.note = True
        if self.latexml and classes & {"ltx_cite", "ltx_bibliography"}:
            frame.marks = "cite" if "ltx_cite" in classes else "references"
        frame.opened = len(self.out)

    def handle_startendtag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        self.handle_starttag(tag, attrs)
        if tag not in VOID:
            self.handle_endtag(tag)

    def handle_endtag(self, tag: str) -> None:
        if self.math:
            names = [node.tag for node in self.math]
            if tag in names:
                del self.math[len(names) - 1 - names[::-1].index(tag) or 1 :]
                if tag == "math":
                    root, self.math = self.math[0], []
                    self.write(linear(root) or self.alttext)
                    self.end(len(self.stack) - 1)
            return
        if self.too_deep:
            self.too_deep -= 1
            return
        for index in range(len(self.stack) - 1, -1, -1):
            if self.stack[index].tag == tag:
                self.end(index)
                return

    def end(self, index: int) -> None:
        for frame in reversed(self.stack[index:]):
            self.stack.pop()
            if frame.fate != "shown" or not self.inside:
                continue
            start, end = self.span(frame.opened)
            if frame.heading and end > start:
                self.headings.append(Heading(start, re.sub(r"\s+", " ", "".join(self.out[start:end])), frame.heading))
            elif frame.marks == "cite" and end > start:
                self.cites.append([start, end])
            elif frame.marks == "references" and end > start:
                self.references = [start, end]
            elif frame.href is not None and end > start and len(self.page["links"]) < MAX_LINKS:
                self.page["links"].append({"href": frame.href, "text": "".join(self.out[start:end])})
            if frame.tag in BLOCKS:
                self.paragraph()
            if self.latexml and frame.tag == "article":
                self.inside = False

    def close_all(self) -> None:
        self.close()
        self.end(0)

    def span(self, start: int) -> tuple[int, int]:
        while start < len(self.out) and self.out[start].isspace():
            start += 1
        return start, len(self.out)

    def handle_data(self, data: str) -> None:
        if self.math:
            self.math[-1].children.append(data)
        elif self.stack and self.stack[-1].tag == "title" and self.title is not None:
            self.title.append(data)
        elif self.fate == "hidden" or self.too_deep:
            self.hidden["chars"] += sum(not c.isspace() for c in data)
        elif self.fate == "shown" and self.inside:
            self.hidden["chars"] += sum("\U000e0000" <= c <= "\U000e007f" for c in data)
            script = self.stack[-1].script if self.stack else None
            self.write("".join(script.get(c, c) for c in data) if script else data)

    def hides(self, tag: str, attributes: dict[str, str], classes: frozenset[str]) -> bool:
        style = re.sub(r"\s+", "", attributes.get("style", "")).lower()
        return (
            "hidden" in attributes
            or attributes.get("aria-hidden", "").strip().lower() == "true"
            or (tag == "dialog" and "open" not in attributes)
            or bool(HIDING.search(style))
            or bool(self.selectors & ({tag} | {f".{name}" for name in classes} | {f"#{attributes.get('id', '')}"}))
        )

    def metadata(self, tag: str, attributes: dict[str, str]) -> None:
        name = (attributes.get("name") or attributes.get("property") or "").strip().lower()
        if tag == "base" and attributes.get("href"):
            self.page.setdefault("base", attributes["href"])
        elif name in METADATA and (value := clean(attributes.get("content", "")).strip()):
            self.page["metadata"].setdefault(name, value)


def hidden_selectors(source: str) -> frozenset[str]:
    """Classes, IDs and elements that the page's own style sheets hide. Rules inside @media and the like do not count."""
    found: set[str] = set()
    for sheet in re.findall(r"<style\b[^>]*>(.*?)</style", source, re.IGNORECASE | re.DOTALL):
        depth, rule, selector = 0, "", ""
        for piece in re.split(r"([{}])", re.sub(r"/\*.*?\*/", "", sheet, flags=re.DOTALL)):
            if piece == "{":
                depth, selector = depth + 1, rule.rpartition(";")[2].strip() if depth == 0 else selector
            elif piece == "}":
                depth = max(depth - 1, 0)
            elif depth == 1 and not selector.startswith("@") and HIDING.search(re.sub(r"\s+", "", piece).lower()):
                found.update(name.strip() for name in selector.split(",") if SIMPLE_SELECTOR.fullmatch(name.strip()))
            rule = piece
    return frozenset(name if name[0] in ".#" else name.lower() for name in found)


def linear(node: "Node | str", depth: int = 0) -> str:
    """MathML in one line. What stands above or below the line stays marked, so 10⁻³ never becomes 10-3."""
    if isinstance(node, str):
        return re.sub(r"\s+", "", node)
    if node.tag.startswith("annotation") or depth > 60:
        return ""
    if node.tag in ("mtext", "ms"):
        return re.sub(r"\s+", " ", "".join(child for child in node.children if isinstance(child, str)))
    if node.tag == "mspace":
        return " "
    children = [child for child in node.children if isinstance(child, Node) or child.strip()]
    parts = [linear(child, depth + 1) for child in children]

    def moved(text: str, table: dict[str, str], sign: str) -> str:
        if text and all(c in table for c in text):
            return "".join(table[c] for c in text)
        return f"{sign}{text}" if len(text) <= 1 or not text else f"{sign}({text})"

    match node.tag, parts:
        case "msup", [base, top]:
            return base + moved(top, SUPERSCRIPT, "^")
        case ("msub" | "munder"), [base, low]:
            return base + moved(low, SUBSCRIPT, "_")
        case ("msubsup" | "munderover"), [base, low, top]:
            return base + moved(low, SUBSCRIPT, "_") + moved(top, SUPERSCRIPT, "^")
        case "mfrac", [over, under]:
            return "/".join(part if part.isalnum() else f"({part})" for part in (over, under))
        case "msqrt", _:
            return f"√({''.join(parts)})"
        case ("mtr" | "mlabeledtr"), _:
            return " ".join(parts) + "; "
    return "".join(parts)


def decode(data: bytes) -> str:
    for mark, name in ((b"\xef\xbb\xbf", "utf-8-sig"), (b"\xff\xfe", "utf-16"), (b"\xfe\xff", "utf-16")):
        if data.startswith(mark):
            return data.decode(name, errors="replace")
    declared = re.search(rb"<meta[^>]{0,200}?charset\s*=\s*[\"']?\s*([\w-]{1,40})|<\?xml[^>]{0,100}?encoding=[\"']([\w-]{1,40})", data[:2048], re.IGNORECASE)
    name = (declared[1] or declared[2]).decode().lower() if declared else "utf-8"
    try:
        return data.decode(LABELS.get(name) or (name if CODECS.fullmatch(name) else "utf-8"), errors="replace")
    except LookupError:
        return data.decode("utf-8", errors="replace")


def extract(data: bytes, latexml: bool) -> dict[str, Any]:
    source = decode(data)
    latexml = latexml and "ltx_document" in source
    reader = Reader(latexml, frozenset() if latexml else hidden_selectors(source))
    reader.feed(source)
    reader.close_all()
    text = "".join(reader.out)
    parts = sections(reader.headings, len(text))
    title = re.sub(r"\s+", " ", clean("".join(reader.title or []))).strip()
    return {
        "text": text,
        "pages": [],
        "sections": parts,
        "references": reader.references if latexml else reference_list(parts, text),
        "citations": reader.cites if latexml else citations(text),
        "extractor": extractor("html.parser", f"{__version__}+python.{platform.python_version()}", PARAMS | {"latexml": latexml}),
        "hidden": reader.hidden,
        "page": reader.page | ({"title": title} if title else {}),
    }


def arxiv_html(data: bytes) -> dict[str, Any]:
    return extract(data, latexml=True)


def html(data: bytes) -> dict[str, Any]:
    return extract(data, latexml=False)
