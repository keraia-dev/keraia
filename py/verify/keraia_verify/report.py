# SPDX-License-Identifier: Apache-2.0
"""The step `report` (section 10).

The format does not print the exact text of `report@1`, so this verifier cannot make the report again. It looks at what every report must
be and must say; what breaks that is `report_differs`, and the rest stays open as `other_renderer`.
"""

import re
from html.parser import HTMLParser

from .archive import REPORT
from .bundle import Bundle

_FORBIDDEN = frozenset(("script", "form", "iframe", "frame", "frameset", "object", "embed", "applet", "base", "input", "button", "select", "textarea",
                        "audio", "video", "source", "track", "portal", "template", "math", "foreignobject", "animate", "set"))
_LINKS = ("https://", "http://", "#")
_LOADS = ("src", "srcset", "poster", "data", "background", "action", "formaction", "ping", "manifest", "codebase", "cite", "longdesc", "srcdoc", "xlink:href")
_STYLE = re.compile(r"url\s*\(|@import|expression\s*\(|image-set|src\s*\(", re.I)
_CONTROL = re.compile("[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u200e\u200f\u202a-\u202e\u2066-\u2069\u061c]")
_NOTHING = re.compile(r"default-src\s+'none'", re.I)
_SPACES = re.compile(r"\s+")
_VOID = frozenset(("area", "br", "col", "hr", "img", "link", "meta", "wbr"))


class _Reader(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.problems, self.texts, self.policy, self.style, self.refresh = [], [], [], False, False

    def handle_starttag(self, tag, attributes):
        names = [name for name, _ in attributes]
        said = {name: value or "" for name, value in reversed(attributes)}
        if len(set(names)) != len(names):
            self.problems.append(f"an attribute twice in {tag}")
        if tag in _FORBIDDEN:
            self.problems.append(f"the element {tag}")
        self.style = tag == "style" or (self.style and tag not in _VOID)
        for name, value in said.items():
            address = _SPACES.sub("", value).lower()
            if name.startswith("on"):
                self.problems.append(f"the event handler {name}")
            elif name == "href" and (tag == "link" or not address.startswith(_LINKS)):
                self.problems.append(f"a link to {value[:60]!r}")
            elif name in _LOADS and not (tag == "img" and name == "src" and address.startswith("data:image/")):
                self.problems.append(f"the attribute {name}")
            elif name == "style" and _STYLE.search(value):
                self.problems.append("a style that loads something")
        if tag == "meta" and "http-equiv" in said:
            if said["http-equiv"].lower() == "content-security-policy" and not self.texts:
                self.policy.append(said.get("content", ""))
            elif (said["http-equiv"].lower(), said.get("content", "").lower()) != ("x-dns-prefetch-control", "off"):  # It only takes something away.
                self.problems.append(f"the header {said['http-equiv']}")

    def handle_endtag(self, tag):
        self.style = self.style and tag != "style"

    def handle_data(self, data):
        if self.style:
            if _STYLE.search(data):
                self.problems.append("a style that loads something")
        elif data.strip():
            self.texts.append(data)

    def unknown_decl(self, data):
        self.problems.append("a section that a browser reads in another way")

    def handle_pi(self, data):
        self.problems.append("a processing instruction")


def _plain(text: str) -> str:
    return _SPACES.sub("", text)


def _must_say(bundle: Bundle) -> list:
    """Texts that stand in every report of this bundle."""
    head = bundle.head
    found = [head["head"]["hash"], *(entry["text"] for entry in head["guarantees"]["entries"])]
    if bundle.profile == "check-bib":
        return [*found, head["bibliography"]["file"]]
    found.append(head["document"]["hash"])
    ir = bundle.blobs.json(head["document"]["hash"])
    if type(ir) is dict and not _CONTROL.search(str(ir.get("title"))):
        found.append(str(ir.get("title")))
    return found + (["Draft"] if bundle.profile == "draft" else [])


def problems(bundle: Bundle, data: bytes) -> list:
    """What no report of any renderer may have or lack."""
    try:
        text = data.decode("utf-8")
    except UnicodeDecodeError:
        return ["it is not UTF-8"]
    if text.startswith("\ufeff") or _CONTROL.search(text):
        return ["it has characters that nobody sees"]
    reader = _Reader()
    reader.feed(text)
    reader.close()
    found = list(dict.fromkeys(reader.problems))
    if not re.match(r"\s*<!doctype html>", text, re.I):
        found.append("it is no HTML")
    if not any(_NOTHING.search(policy) for policy in reader.policy):
        found.append("no Content-Security-Policy forbids what it might load")
    shown = _plain(" ".join(reader.texts))
    return found + [f"it does not say {said[:80]!r}" for said in _must_say(bundle) if _plain(said) not in shown]


def check(bundle: Bundle, add) -> None:
    for problem in problems(bundle, bundle.files.read(REPORT, 256 << 20)):
        add("report_differs", path=REPORT, detail=problem)
    add("other_renderer", path=REPORT, detail="report@1 is described and not printed in the format; its bytes were not compared")
