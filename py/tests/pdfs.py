# SPDX-License-Identifier: AGPL-3.0-only
"""Writes small PDF files by hand, so that a test says exactly what is on the page."""

import hashlib


def pdf(*pages: str, outline: list[tuple[str, int]] | None = None, meaning: dict[str, str] | None = None, missing: int = 0, password: bytes | None = None) -> bytes:
    """Each page is a content stream; /F1 is Helvetica, /F2 its bold face, both in WinAnsi.

    `meaning` says what a letter of the fonts stands for, as fonts for formulas do. `missing` pages are
    announced and not there. With a `password`, also an empty one, the content is encrypted.
    """
    objects: list[bytes] = []

    def add(body: str | bytes) -> int:
        objects.append(body if isinstance(body, bytes) else body.encode("cp1252"))
        return len(objects)

    key = _key(password) if password is not None else b""

    def stream(data: bytes) -> int:
        number = (len(objects) + 1).to_bytes(3, "little")
        return add(b"<</Length %d>>stream\n%s\nendstream" % (len(data), _rc4(hashlib.md5(key + number + b"\0\0").digest()[:10], data) if key else data))

    table = "".join(f"<{ord(letter):02x}><{value.encode('utf-16-be', 'surrogatepass').hex()}>" for letter, value in (meaning or {}).items())
    cmap = stream(f"begincmap 1 begincodespacerange <00><ff> endcodespacerange {len(meaning)} beginbfchar {table} endbfchar endcmap".encode()) if meaning else 0
    unicode = f"/ToUnicode {cmap} 0 R" if meaning else ""
    fonts = [add(f"<</Type/Font/Subtype/Type1/BaseFont/{name}/Encoding/WinAnsiEncoding{unicode}>>") for name in ("Helvetica", "Helvetica-Bold")]
    parent = len(objects) + 2 * len(pages) + 1
    kids = []
    for page in pages:
        content = stream(page.encode("cp1252"))
        kids.append(add(f"<</Type/Page/Parent {parent} 0 R/MediaBox[0 0 600 800]/Contents {content} 0 R/Resources<</Font<</F1 {fonts[0]} 0 R/F2 {fonts[1]} 0 R>>>>>>"))
    add(f"<</Type/Pages/Count {len(kids) + missing}/Kids[{' '.join(f'{kid} 0 R' for kid in kids + [9999] * missing)}]>>")
    catalog = f"<</Type/Catalog/Pages {parent} 0 R"
    if outline:
        root = len(objects) + 1
        add(f"<</Type/Outlines/First {root + 1} 0 R/Last {root + len(outline)} 0 R/Count {len(outline)}>>")
        for index, (title, page) in enumerate(outline):
            links = (f"/Prev {root + index} 0 R" if index else "") + (f"/Next {root + index + 2} 0 R" if index + 1 < len(outline) else "")
            add(f"<</Title({title})/Parent {root} 0 R{links}/Dest[{kids[page]} 0 R/Fit]>>")
        catalog += f"/Outlines {root} 0 R"
    top = add(catalog + ">>")
    trailer = b""
    if password is not None:
        entries = b"<%s>/U<%s>" % (_owner(password).hex().encode(), _rc4(key, PADDING).hex().encode())
        trailer = b"/Encrypt %d 0 R/ID[<%s><%s>]" % (add(b"<</Filter/Standard/V 1/R 2/P -4/O%s>>" % entries), IDENTITY.hex().encode(), IDENTITY.hex().encode())
    out, offsets = b"%PDF-1.7\n", []
    for number, body in enumerate(objects, 1):
        offsets.append(len(out))
        out += b"%d 0 obj%s\nendobj\n" % (number, body)
    places = b"".join(b"%010d 00000 n \n" % offset for offset in offsets)
    return out + b"xref\n0 %d\n0000000000 65535 f \n%strailer<</Size %d/Root %d 0 R%s>>\nstartxref\n%d\n%%%%EOF" % (len(objects) + 1, places, len(objects) + 1, top, trailer, len(out))


# The oldest encryption of PDF (revision 2, 40 bits): short enough to write down, and readers treat a password alike in all of them.
PADDING = bytes.fromhex("28bf4e5e4e758a4164004e56fffa01082e2e00b6d0683e802f0ca9fe6453697a")
IDENTITY = b"0123456789abcdef"


def _rc4(key: bytes, data: bytes) -> bytes:
    state, j, out = list(range(256)), 0, bytearray()
    for i in range(256):
        j = (j + state[i] + key[i % len(key)]) % 256
        state[i], state[j] = state[j], state[i]
    i = j = 0
    for byte in data:
        i = (i + 1) % 256
        j = (j + state[i]) % 256
        state[i], state[j] = state[j], state[i]
        out.append(byte ^ state[(state[i] + state[j]) % 256])
    return bytes(out)


def _owner(password: bytes) -> bytes:
    return _rc4(hashlib.md5((b"owner" + PADDING)[:32]).digest()[:5], (password + PADDING)[:32])


def _key(password: bytes) -> bytes:
    return hashlib.md5((password + PADDING)[:32] + _owner(password) + (-4).to_bytes(4, "little", signed=True) + IDENTITY).digest()[:5]


def text(x: float, y: float, words: str, size: float = 10, font: int = 1, before: str = "") -> str:
    escaped = words.replace("\\", r"\\").replace("(", r"\(").replace(")", r"\)")
    return f"q {before} BT /F{font} {size} Tf {x} {y} Td ({escaped}) Tj ET Q\n"


def lines(words: str, top: float = 740, x: float = 60, leading: float = 12, size: float = 10) -> str:
    return "".join(text(x, top - index * leading, line, size) for index, line in enumerate(words.split("\n")))
