# SPDX-License-Identifier: Apache-2.0
"""The files of a build: `builder@1` (Annex C), and the IR (A.11)."""

from functools import cached_property

from . import jcs, lint
from .biblio import doi_of, persons, plain, string, year_of
from .data import constant, raw
from .history import Fragment, History, Version
from .labels import BINDING, Labels
from .latex import quoted, tex, texb
from .pattern import pattern
from .uni import is_class, tidy

_MARKED = "% Written by Keraia (builder@1). Every citation, quotation and mark comes from recorded data."
_WRAPS = {"authorial": "keraiaauthorial", "unverified": "keraiaunverified", "accepted_unverified": "keraiaaccepted", "pending": "keraiapending"}
_COUNTED = ("verified", "authorial", "accepted_unverified", "unverified", "pending")
_CLEAN = ("verified", "authorial", "accepted_unverified")
_VERSIONS = {"published": "the published version", "accepted": "the accepted manuscript", "preprint": "a preprint", "unknown": "a version of unknown status"}
_ACCESS = {"full_text": "full text", "abstract": "abstract only", "metadata": "registry record only"}
_RELATIONS = {"quotes": "quotation", "value": "number", "supportedBy": "support"}
_SPACES = pattern(r"\s+", "g")
_DASHES = pattern(r"\s*[-\u2010-\u2015]+\s*", "g")
_JOINS = pattern(r",|\band\b", "i")
_VERBATIM = frozenset("!$%&'()*+,-./0123456789:;<=>?@ABCDEFGHIJKLMNOPQRSTUVWXYZ[]_abcdefghijklmnopqrstuvwxyz")
_HEX = frozenset("0123456789abcdefABCDEF")


class TextMissing(Exception):
    """A file needs a text that the bundle does not have."""


def make_ir(history: History) -> dict:
    """The document of a history."""
    sections = {}
    for claim in history.claims.values():
        if claim.state != "retracted":
            sections.setdefault(claim.place["section"], []).append(claim)
    outline = [entry["section"] for entry in history.plan["outline"]] if history.plan else []
    order = [slug for slug in dict.fromkeys(outline) if slug in sections] + [slug for slug in sections if slug not in outline]
    found = []
    for slug in order:
        heading = next((claim for claim in reversed(sections[slug]) if claim.heading), None)
        paragraphs = {}
        for claim in sorted((claim for claim in sections[slug] if not claim.heading), key=lambda claim: (claim.place["paragraph"], claim.place["ord"])):
            paragraphs.setdefault(claim.place["paragraph"], []).append(claim.current.ref)
        entry = {"slug": slug, "paragraphs": [{"claims": claims} for claims in paragraphs.values()]}
        if heading:
            entry |= {"title": "".join(node.get("s", "") for node in heading.current.data["ir"]), "heading": heading.current.ref}
        found.append(entry)
    return {"slug": history.document, "title": history.title, "language": history.language, "branch": history.session, "sections": found}


def in_order(ir: dict) -> list:
    """The claims of a document: the heading and then the body, section by section."""
    return [ref for section in ir["sections"]
            for ref in ([section["heading"]] if "heading" in section else []) + [ref for paragraph in section["paragraphs"] for ref in paragraph["claims"]]]


def _listed(names: list) -> str:
    return " and ".join([", ".join(names[:-1]), names[-1]] if len(names) > 1 else names)


def verbatim(text: str) -> str:
    out = []
    for at, char in enumerate(text):
        if char not in _VERBATIM or (char == "%" and not (len(text) > at + 2 and set(text[at + 1:at + 3]) <= _HEX)):
            out += [f"%{byte:02X}" for byte in char.encode("utf-8")]
        else:
            out.append(char)
    return "".join(out)


class Build:
    """Everything `builder@1` makes of a history."""

    def __init__(self, history: History, labels: Labels, built: dict):
        self.history, self.labels, self.built = history, labels, built
        self.ir = make_ir(history)
        self.refs = in_order(self.ir)
        self.versions = [history.claims[ref["claim"]].current for ref in self.refs]
        self.shown = [version for version in self.versions if self.label(version).label != "rejected"]
        self.missing = {}  # character -> [handles, sources]
        self.numbers = {}  # fragment -> its number in the evidence
        self.uses = {}
        for version in self.shown:
            for entry in version.data["evidence"]:
                self.numbers.setdefault(entry["fragment"], len(self.numbers) + 1)
                self.uses.setdefault(entry["fragment"], []).append((version, entry))

    def label(self, version: Version):
        return self.labels.of[version.claim.id]

    def fragment(self, name: str) -> Fragment:
        return self.history.fragments[name]

    def source(self, fragment: Fragment) -> str:
        return self.history.canonical(fragment.facts["source"])

    @cached_property
    def cited(self) -> list:
        """The cited works in the order of the evidence."""
        return list(dict.fromkeys(self.source(self.fragment(name)) for name in self.numbers))

    @cached_property
    def filed(self) -> list:
        """What the quoted texts are filed under. A merge gives the work another ID and leaves its texts where they are."""
        return sorted({self.fragment(name).facts["source"] for name in self.numbers}, key=lambda name: name.encode("utf-16-be"))

    @cached_property
    def keys(self) -> dict:
        return {event["data"]["source"]: event["data"]["key"] for event in self.history.anywhere("bibkey.assigned")}

    def key(self, source: str) -> str:
        return self.keys.get(source, "")

    @cached_property
    def _handles(self) -> dict:
        return {event["data"]["target"]["claim"]: event["data"]["handle"] for event in self.history.anywhere("handle.issued") if event["data"]["target"]["kind"] == "claim"}

    def handle(self, claim: str) -> str:
        return self._handles.get(claim, "c:00000")

    # ---- runs (C.3)

    def runs(self, version: Version) -> list:
        """(kind, text or citation): `typed`, `kernel`, `quote`, and `cite` with the fragments."""
        found, by_id, nodes = [], {entry["id"]: entry for entry in version.data["evidence"]}, version.data["ir"]

        def cite(name: str) -> None:
            if len(found) > 1 and found[-1][0] == "typed" and not _SPACES.replace(found[-1][1]) and found[-2][0] == "cite":
                found.pop()
            if not found or found[-1][0] != "cite":
                found.append(("cite", []))
            found[-1][1].append(name)
        for at, node in enumerate(nodes):
            kind = node["t"]
            if kind == "text":
                found.append(("typed", node["s"]))
            elif kind == "absence":
                found += self._absence(node)
            else:
                entry = by_id[node["evidence"]]
                name = entry["fragment"]
                if kind == "cite":
                    cite(name)
                    continue
                found.append(("quote" if kind == "quote" else "kernel", entry.get("quote", "")))
                source = self.source(self.fragment(name))
                later = [self.source(self.fragment(by_id[other["evidence"]]["fragment"])) for other in nodes[at + 1:] if "evidence" in other]
                if kind == "quote" or source not in later:
                    cite(name)
        return found

    def _absence(self, node: dict) -> list:
        """The sentences of C.4: one for all searches with the same query and filters, and one about the topic."""
        names, groups, out = constant("document.model.REGISTRY_NAMES"), {}, []
        for trace in node["traces"]:
            search = self.history.searches[trace]
            groups.setdefault(jcs.dumps([tidy(search["data"]["query"]), search["data"]["filters"]]), []).append(search)

        def named(registries) -> str:
            return _listed([names.get(name, name) for name in registries])
        for searches in groups.values():
            answers = {}
            for result in (result for search in searches for result in search["data"]["results"]):
                if result["registry"] not in answers or len(result["ids"]) >= len(answers[result["registry"]]["ids"]):
                    answers[result["registry"]] = result
            silent = dict.fromkeys(name for search in searches for name in search["data"]["registries"] if name not in answers)
            days = sorted({search["ts"][:10] for search in searches})
            when = f"on {days[0]}" if len(days) == 1 else f"between {days[0]} and {days[-1]}"
            query, filters = searches[0]["data"]["query"], sorted(searches[0]["data"]["filters"].items())
            count, returned = sum(result["count"] for result in answers.values()), len({name for result in answers.values() for name in result["ids"]})
            out += [("kernel", f"A search of {named(answers)} {when} with the query \u201C"), ("typed", query), ("kernel", "\u201D")]
            if filters:
                out += [("kernel", " (limited to "), ("typed", ", ".join(f"{name}: {value}" for name, value in filters)), ("kernel", ")")]
            quiet = f"; {named(silent)} did not answer" if silent else ""
            out.append(("kernel", f" reported {count} {'record' if count == 1 else 'records'} and returned {returned} of them{quiet}. "))
        return [*out, ("kernel", "None of the returned records was judged by the agent to match: "), ("typed", node["topic"]), ("kernel", ".")]

    def text(self, version: Version, review: bool, references: bool = True) -> str:
        """The TeX of a claim, without its mark."""
        out, missing, absence = "", set(), version.data["kind"] == "absence"
        for kind, content in self.runs(version):
            if kind == "cite":
                out = out.removesuffix(" ")
                out += f"~\\cite{{{','.join(dict.fromkeys(self.key(self.source(self.fragment(name))) for name in content))}}}"
                if review and references:
                    out += "".join(f"\\keraiaref{{{number}}}" for number in dict.fromkeys(self.numbers[name] for name in content))
            elif kind == "quote":
                out += quoted(content, missing)
            else:
                part = tex(content, missing)
                out += f"\\keraiaauthorial{{{part}}}" if review and absence and kind == "typed" else part
        self._note(missing, version)
        return out.strip(" ")

    def _note(self, missing: set, version: Version | None = None, source: str | None = None) -> None:
        for char in missing:
            handles, sources = self.missing.setdefault(char, ([], []))
            if version and self.handle(version.claim.id) not in handles:
                handles.append(self.handle(version.claim.id))
            if source and source not in sources:
                sources.append(source)

    # ---- the review (C.5, C.6)

    @cached_property
    def title(self) -> dict:
        title, english = self.ir["title"], self.history.english
        found = lint.citations(title, ()) or lint.quotations(title, english) or lint.glyphs(title, english)
        return {"text": self.ir["slug"], "reason": found[0][0]} if found else {"text": title}

    def mark(self, version: Version) -> str:
        label, flags = self.label(version), self.labels.flags(version)
        out = ""
        if version.data["kind"] == "inference":
            out = "\\ from " + ", ".join(f"\\keraiaclaim{{{self.handle(name)}}}" for name in version.data.get("premises", ()))
        by = f"[{label.by}]" if label.by else ""
        out += f"\\keraiamark{by}{{{label.label.replace('_', '-')}}}{{{self.handle(version.claim.id)}}}"
        return out + (f"\\keraiaflags{{{', '.join(flag.replace('_', '-') for flag in flags)}}}" if flags else "")

    def statement(self, version: Version) -> str:
        text, wrap = self.text(version, True), _WRAPS.get(self.label(version).label)
        return (f"\\{wrap}{{{text}}}" if wrap else text) + self.mark(version) + "\n"

    def _version(self, ref: dict) -> Version:
        return self.history.claims[ref["claim"]].current

    def review(self, redacted: bool) -> str:
        counts = [(name, sum(self.label(version).label == name for version in self.versions)) for name in _COUNTED]
        shown = ", ".join(f"{count} {name.replace('_', '-')}" for name, count in counts if count) or "none"
        removed = len(self.versions) - len(self.shown)
        auditor = ("a model audited it; this session has no auditing model, so no statement is of this class" if self.history.auditor["method"] == "none"
                   else "the auditing model of this session judged that the evidence supports it")
        sections = "".join(self._section(at, section) for at, section in enumerate(self.ir["sections"], 1))
        entries = "\n".join(self._entry(name, redacted) for name in self.numbers) or "No statement of this document points at a source.\n"
        return (f"{_MARKED}\n\\documentclass{{article}}\n\\usepackage{{keraia-review}}\n\\usepackage{{keraia-unicode}}\n\\title{{{tex(self.title['text'])}}}\n"
                "\\author{}\n\\date{}\n\\begin{document}\n\\maketitle\n\\begin{keraiasummary}\n"
                f"Statements in this document: {shown}. {'One statement was' if removed == 1 else f'{removed} statements were'} removed after a failed check or by a person{self._withdrawn()}; "
                f"the build report lists them with the reasons.{self._doubts()}\n\n"
                "A verified statement has a class. D: the kernel compared a quotation with the stored text, or the statement describes a recorded search. "
                f"M: {auditor}. H: a person signed it. Authorial statements make no claim about a source. Everything else is not verified. "
                "The numbers E1, E2 lead to the evidence at the end.\n\\end{keraiasummary}\n"
                f"{sections}\n\\bibliographystyle{{plain}}\n\\bibliography{{review}}\n\n\\section*{{Evidence}}\n{entries}\\end{{document}}\n")

    def _withdrawn(self) -> str:
        count = len(self.withdrawn)
        return f", and {count} more had failed a check before {'it was' if count == 1 else 'they were'} withdrawn or reworded" if count else ""

    def _doubts(self) -> str:
        numbers = sum(not {"number_typed", "own_data"}.isdisjoint(self.labels.flags(version)) for version in self.shown)
        told = (("Quotations that the auditor sees taken out of their context", len(self.context["disputed"])),
                ("Quotations whose context nobody has judged", len(self.context["unjudged"])),
                ("Statements with numbers that the agent had typed, or computed from data of its own", numbers))
        return "".join(f" {text}: {count}." for text, count in told if count)

    def _section(self, number: int, section: dict) -> str:
        heading = self._version(section["heading"]) if "heading" in section else None
        if heading in self.shown:
            head = f"\n\\section{{{self.text(heading, True, references=False)}}}\n\\noindent{self.mark(heading)}\n\n"
        else:
            head = f"\n\\section{{Section {number}}}\n\n"
        paragraphs = ["".join(self.statement(version) for ref in paragraph["claims"] if (version := self._version(ref)) in self.shown) for paragraph in section["paragraphs"]]
        return head + "\n".join(paragraph for paragraph in paragraphs if paragraph)

    def _entry(self, name: str, redacted: bool) -> str:
        fragment = self.fragment(name)
        facts, part = fragment.facts, fragment.part
        place = f", section {quoted(part['section']['label'])}" if "section" in part else ""
        place += f", page {part['page']}" if "page" in part else ""
        web = facts["origin"] == "web"
        address = f"{tex(facts.get('finalUrl') or facts.get('url', ''))}, " if web else ""
        when = facts["fetchedAt"][:19].replace("T", " at ") if web else facts["fetchedAt"][:10]
        read = f"Read: {_VERSIONS[facts['readVersion']]} ({_ACCESS[facts['access']]}), {tex(facts['readAs'])}, {address}from {tex(facts['origin'])} on {when}."
        if redacted and not facts["redistributable"]:
            body = (f"This text may not be passed on. Characters {fragment.start} to {fragment.end} of the extracted text, "
                    f"SHA-256 \\texttt{{{fragment.hash.removeprefix('sha256:')}}}.")
        else:
            whole = self.history.index.store.text(fragment.text)
            if whole is None:
                raise TextMissing(fragment.text)
            body = tex(whole[fragment.start:fragment.end])
        uses = ", ".join(self._use(version, entry) for version, entry in self.uses[name])
        return (f"\\keraiaevidence{{{self.numbers[name]}}}\\cite{{{self.key(self.source(fragment))}}}{place}. {read}\n"
                f"\\begin{{keraiafragment}}\n{body}\n\\end{{keraiafragment}}\n\\noindent Used by {uses}.\n")

    def _use(self, version: Version, entry: dict) -> str:
        words = entry.get("within", {}).get("exact") or entry.get("quote")
        shown = f" {quoted(words)}" if words else ""
        return f"\\keraiaclaim{{{self.handle(version.claim.id)}}} ({_RELATIONS[entry['relation']]}{shown})"

    # ---- the manuscript (C.7)

    def manuscript(self, number: int, section: dict) -> str:
        """Without a heading of its own the text would stand under the title of another section."""
        blocks = ["".join(self._block(self._version(ref)) for ref in paragraph["claims"]) for paragraph in section["paragraphs"]]
        if "heading" in section:
            heading = self._version(section["heading"])
            blocks.insert(0, self._block(heading) + ("" if self.label(heading).label in _CLEAN else f"\\section{{Section {number}}}\n"))
        body = "\n".join(blocks)
        needs = "% Needs \\usepackage{keraia-unicode} in the preamble.\n" if "\\keraiaU{" in body else ""
        return f"% Section {section['slug']}, written by Keraia (builder@1). Edits here are not checked.\n{needs}{body}"

    def _block(self, version: Version) -> str:
        label = self.label(version).label
        if label not in _CLEAN:
            return f"% keraia omitted c={version.claim.id} label={label}\n"
        text = self.text(version, False)
        if version.claim.heading:
            text = f"\\section{{{text}}}"
        digest = jcs.sha256(_SPACES.replace(text, " ").strip(" ").encode("utf-8"))
        return f"% keraia c={version.claim.id} v={version.number} label={label} h={digest}\n{text}\n"

    # ---- the bibliography (C.8)

    def bibliography(self, sources: list) -> str:
        return "\n".join(self._bib(source) for source in sources)

    @cached_property
    def named(self) -> list:
        """The cited works that a citation in the manuscript names."""
        clean = {self.source(self.fragment(name)) for version in self.shown if self.label(version).label in _CLEAN
                 for kind, content in self.runs(version) if kind == "cite" for name in content}
        return [source for source in self.cited if source in clean]

    def _bib(self, source: str) -> str:
        item, missing = self.history.csl(source), set()
        if item is None:
            raise TextMissing(source)

        def text(name: str) -> str:
            return texb(tidy(plain(string(item.get(name)))), missing)

        def literal(name: str) -> str:
            return texb(tidy(string(item.get(name))), missing)
        name = doi_of(source) or ""
        preprint = name[len("10.48550/arxiv."):] if name.startswith("10.48550/arxiv.") else None
        web = source.startswith("url:")
        kind = "misc" if preprint or web else constant("document.bibtex.TYPES").get(string(item.get("type")), "misc")
        address = f"https://arxiv.org/abs/{preprint}" if preprint else f"https://doi.org/{name}" if name else source[4:] if web else string(item.get("URL")).strip()
        address = verbatim(address.split("#")[0]) if address.startswith(("http://", "https://")) else ""
        year = year_of(item.get("issued"))
        days = [self.fragment(name).facts["fetchedAt"][:10] for name in self.numbers if self.source(self.fragment(name)) == source]
        pages = "--".join(texb(part, missing) for part in _DASHES.split(tidy(string(item.get("page")))))
        publisher = {"phdthesis": "school", "techreport": "institution"}.get(kind, "publisher")
        number = (literal("issue") or literal("number")) if kind == "article" else (literal("number") or literal("issue")) if kind == "techreport" else ""
        fields = [
            ("author", self._people(item.get("author"), missing)),
            ("title", " ".join(self._title_word(word, missing) for word in tidy(plain(string(item.get("title")))).split(" "))),
            ("editor", self._people(item.get("editor"), missing) if kind in ("book", "incollection") else ""),
            ("journal", text("container-title") if kind == "article" else ""),
            ("booktitle", text("container-title") or text("event-title") if kind in ("inproceedings", "incollection") else ""),
            ("series", text("collection-title") if kind != "misc" else ""),
            ("volume", literal("volume") if kind != "misc" else ""),
            ("number", number),
            ("pages", pages if kind != "misc" else ""),
            ("edition", literal("edition") if kind == "book" else ""),
            (publisher, text("publisher") if not preprint else ""),
            ("address", text("publisher-place") if kind != "misc" else ""),
            ("year", str(year) if year is not None and 1000 <= year <= 2999 else ""),
            ("eprint", verbatim(preprint) if preprint else ""),
            ("archivePrefix", "arXiv" if preprint else ""),
            ("doi", verbatim(name) if source.startswith("doi:") else ""),
            ("howpublished", f"\\url{{{address}}}" if web and address else ""),
            ("url", "" if web else address),
            ("note", f"Accessed {max(days)}" if web and days else ""),
        ]
        self._note(missing, source=source)
        return f"@{kind}{{{self.key(source)},\n" + "".join(f"  {name} = {{{value}}},\n" for name, value in fields if value) + "}\n"

    @staticmethod
    def _title_word(word: str, missing: set) -> str:
        made = texb(word, missing)
        upper, lower = [is_class(char, "Lu") for char in word], any(is_class(char, "Ll") for char in word)
        return f"{{{made}}}" if "\\ensuremath{" in made or "\\keraiaU{" in made or any(upper[1:]) or (any(upper) and not lower) else made

    @staticmethod
    def _people(names, missing: set) -> str:
        found = []
        for name in persons(names):
            if name.literal is not None or not name.given:
                found.append(f"{{{texb(tidy(plain(name.literal or name.family)), missing)}}}")
            else:
                parts = [(part, texb(part, missing)) for part in (tidy(plain(name.family)), tidy(plain(name.given)))]
                found.append(", ".join(f"{{{made}}}" if _JOINS.test(part) else made for part, made in parts))
        return " and ".join(found)

    # ---- all files

    def files(self) -> dict:
        """The content of each file by its path. One that cannot be made here is None."""
        targets, found = self.built["targets"], {}

        def make(path: str, maker) -> None:
            try:
                found[path] = maker()
            except TextMissing:
                found[path] = None
        found["keraia-unicode.sty"] = raw("conformance/tables/keraia-unicode.sty").decode("utf-8")
        if "review" in targets:
            found["keraia-review.sty"] = raw("conformance/tables/keraia-review.sty").decode("utf-8")
            make("review.bib", lambda: self.bibliography(self.cited))
            make("review-redacted.tex", lambda: self.review(True))
            make("review.tex", lambda: self.review(False))
        if "clean" in targets:
            make("refs.bib", lambda: self.bibliography(self.named))
            for number, section in enumerate(self.ir["sections"], 1):
                make(f"sections/{section['slug']}.tex", lambda number=number, section=section: self.manuscript(number, section))
        return found

    # ---- the build report (C.9)

    def _short(self, version: Version) -> dict:
        return version.ref | {"handle": self.handle(version.claim.id)} | self.label(version).shown()

    def _checks(self, version: Version) -> list:
        last = {}
        for event in self.history.results(version.key):
            last[event["data"]["code"]] = event["data"]
        return [{name: result[name] for name in ("code", "verdict", "reason", "algorithm", "flags") if result.get(name)} for result in last.values()]

    def report(self, sizes: list) -> dict:
        """`sizes` are the path, hash and length of the files. The files have to be made first, because they tell which characters are missing."""
        sections = {ref["claim"]: section["slug"] for section in self.ir["sections"] for ref in in_order({"sections": [section]})}
        clean = [version for version in self.versions if self.label(version).label in _CLEAN]
        claims = [self._short(version) | {
            "section": sections[version.claim.id], "kind": version.data["kind"], "flags": self.labels.flags(version), "review": version in self.shown,
            "clean": version in clean, "missing": list(self.label(version).missing), "checks": self._checks(version)} for version in self.versions]
        return {
            "format": "keraia/build-report@1", "builder": "builder@1", "ir": jcs.digest(self.ir), "title": self.title, "claims": claims, "files": sizes,
            **{name: self.built[name] for name in ("algorithms", "policy", "branch", "document")},
            "removed": [self._short(version) | {"text": version.data["cm"]} for version in self.versions if version not in self.shown],
            "omitted": [self._short(version) for version in self.shown if version not in clean],
            "glyphs": [{"code": f"{ord(char):04X}"} | ({"handles": handles} if handles else {}) | ({"sources": sources} if sources else {})
                       for char, (handles, sources) in sorted(self.missing.items())],
            "withdrawn": self.withdrawn, "context": self.context, "obligations": obligations(self.history, self.labels, self.versions), "search": self._search(),
        }

    def _failed(self, version: Version) -> list:
        """The binding checks and the checks of support whose last result about a version is a failure."""
        last = {}
        for event in self.history.results(version.key):
            last[event["data"]["code"]] = event["data"]
        return [{name: result[name] for name in ("code", "reason") if name in result} for code, result in last.items()
                if result["verdict"] == "fail" and code in (*BINDING, "M-SUPPORT-CHECK", "M-SUPPORT-AUDIT")]

    @cached_property
    def withdrawn(self) -> list:
        """What had failed a check before it was withdrawn or reworded."""
        return [version.ref | {"handle": self._handles.get(claim.id), "text": version.data["cm"], "failed": failed}
                for claim in self.history.claims.values() for version in claim.versions
                if (claim.state == "retracted" or version is not claim.current) and (failed := self._failed(version))]

    @cached_property
    def context(self) -> dict:
        """The quotations whose context is in doubt."""
        found = {"disputed": [], "unjudged": []}
        for version in self.shown:
            if version.data["kind"] == "quote":
                verdict = self.history.audited(version)
                if not verdict or verdict["data"]["verdict"] != "pass":
                    found["disputed" if verdict and verdict["data"]["verdict"] == "fail" else "unjudged"].append(self._short(version))
        return found

    def _search(self) -> dict:
        history, registries, unanswered = self.history, {}, set()
        for event in history.with_asked("search.performed"):
            about, answered = event["data"], {}
            for result in event["data"]["results"]:
                answered.setdefault(result["registry"], []).append(result)
            for name, results in answered.items():
                entry = registries.setdefault(name, [0, 0, set()])
                entry[0] += 1
                entry[1] += sum(result["count"] for result in results)
                entry[2].update(found for result in results for found in result["ids"])
            unanswered |= set(about["registries"]) - set(answered)
        candidates, read = set(), {}
        for event in history.with_asked("handle.issued"):
            target = event["data"]["target"]
            if target["kind"] == "work":
                candidates.add(history.canonical(target["id"]))
            elif target["kind"] == "fragment" and target["fragment"] in history.fragments:
                part = history.fragments[target["fragment"]]
                source, level = self.source(part), ("full_text", "abstract", "metadata").index(part.facts["access"])
                read[source] = min(level, read.get(source, 3))
        opposed = self._opposed() - set(self.cited)
        return {
            "registries": [{"registry": name, "searches": entry[0], "reported": entry[1], "returned": len(entry[2])} for name, entry in sorted(registries.items())],
            "unanswered": sorted(unanswered), "candidates": len(candidates),
            "read": {name: sum(level == at for level in read.values()) for at, name in enumerate(("full_text", "abstract", "metadata"))}, "cited": len(self.cited),
            "uncited": [{"source": name, "opposes": True} for name in _sorted(opposed)]
            + [{"source": name} for name in _sorted(name for name, level in read.items() if level == 0 and name not in opposed and name not in self.cited)]}

    def _opposed(self) -> set:
        """The works of which a verdict says that they show the opposite of a statement."""
        found = set()
        for claim in self.history.claims.values():
            for version in claim.versions:
                if any(event["data"]["code"] in ("M-SUPPORT-CHECK", "M-SUPPORT-AUDIT") and event["data"]["verdict"] == "fail" and event["data"].get("issue") == "direction"
                       for event in self.history.results(version.key)):
                    found |= {self.source(part) for entry in version.data["evidence"] if (part := self.history.fragments.get(entry["fragment"]))}
        return found


def _sorted(names) -> list:
    return sorted(names, key=lambda name: name.encode("utf-16-be"))


def has_title(history: History, plan: dict) -> bool:
    """Whether the title of the document stands word for word in a plan of it."""
    return plan["document"] == history.document and history.title in (plan["question"], *(entry["title"] for entry in plan["outline"]))


def unread_plan(history: History) -> str | None:
    """The plan of the document, if no person has read its title (8.3)."""
    plans = {event["data"]["plan"]: event["data"] for event in history.anywhere("plan.recorded") if event["data"]["document"] == history.document}
    read = [event["data"]["plan"] for event in history.of("plan.confirmed") if event["actor"]["kind"] == "human"]
    read += [event["data"]["plan"] for event in history.of("human.decided") if event["actor"]["kind"] == "human" and event["data"]["decision"] == "sign_plan"]
    if any(has_title(history, plans[name]) for name in read if name in plans):
        return None
    return history.created_with


def obligations(history: History, labels: Labels, versions: list) -> list:
    """What a person still has to settle in a document (C.9): first its plan, then at most one for each claim."""
    order, wanted = {}, {version.claim.id for version in versions}

    def take(claim) -> None:
        if claim.id in order:
            return
        for name in claim.current.data.get("premises", ()):
            if labels.premise(claim.current, name) not in ("retracted", "revised"):
                take(history.claims[name])
        order[claim.id] = claim
    for claim in history.claims.values():
        take(claim)
    plan = unread_plan(history)
    found = [{"code": "unsigned_plan", "plan": plan}] if plan else []
    for claim in order.values():
        if claim.id in wanted:
            version = claim.current
            flags, label = labels.flags(version), labels.of[claim.id].label
            code = _obligation(history, version, label, flags)
            if code:
                origins = [flag for flag in ("number_typed", "own_data") if flag in flags]
                found.append({"code": code, "claim": version.ref} | ({"origins": origins} if origins else {}))
    return found


def _obligation(history: History, version: Version, label: str, flags: list) -> str | None:
    kind, signed = version.data["kind"], history.signature(version, flags) is not None
    if label == "pending":
        return "pending_check"
    if label == "unverified":
        return "unsigned_inference" if kind == "inference" and not signed else "unverified_claim"
    if signed:
        return None
    if label == "verified" and kind == "quote" and "out_of_context" in flags:
        return "disputed_quote"
    if label == "verified" and kind == "absence":
        return "unsigned_absence"
    if label == "authorial":
        return "unsigned_digits" if "digits" in flags else "unsigned_authorial"
    return None
