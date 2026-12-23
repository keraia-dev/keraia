# SPDX-License-Identifier: Apache-2.0
"""XML of registries, read without a DTD and with narrow limits (section 12)."""

from xml.parsers import expat

MOST_UNITS, MOST_DEPTH = 20_000_000, 100


class Unreadable(ValueError):
    """No XML that a verifier reads."""


class Element:
    def __init__(self, name: str, attributes: dict):
        self.name, self.attributes, self.children, self._texts = name, attributes, [], []

    @property
    def text(self) -> str:
        return "".join(part if isinstance(part, str) else part.text for part in self._texts)

    def all(self, *path: str) -> list:
        """The elements at a path of names, as they are written, with their prefixes."""
        found = [self]
        for name in path:
            found = [child for element in found for child in element.children if child.name == name]
        return found

    def first(self, *path: str):
        return next(iter(self.all(*path)), None)

    def words(self, *path: str) -> str:
        """The text of the first element at a path, with single spaces."""
        found = self.first(*path)
        return " ".join(found.text.split()) if found else ""


def read(text: str) -> Element:
    """The root of a document."""
    if len(text) + sum(char > "\uFFFF" for char in text) > MOST_UNITS:
        raise Unreadable("too long")
    root, stack = [], []

    def start(name, attributes):
        if len(stack) >= MOST_DEPTH:
            raise Unreadable("nested too deep")
        element = Element(name, attributes)
        if stack:
            stack[-1].children.append(element)
            stack[-1]._texts.append(element)
        else:
            root.append(element)
        stack.append(element)

    def refuse(*_):
        raise Unreadable("an entity")
    parser = expat.ParserCreate("utf-8")
    parser.StartElementHandler, parser.EndElementHandler = start, lambda name: stack.pop()
    parser.CharacterDataHandler = lambda data: stack[-1]._texts.append(data)
    parser.EntityDeclHandler = parser.SkippedEntityHandler = parser.ExternalEntityRefHandler = refuse
    try:
        parser.Parse(text.encode("utf-8"), True)
    except (expat.ExpatError, UnicodeEncodeError) as error:
        raise Unreadable(str(error)) from None
    return root[0]
