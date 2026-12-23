# SPDX-License-Identifier: Apache-2.0
"""Questions to registries, and which one a recorded answer is about (B.7)."""

import re
from functools import cache
from typing import NamedTuple
from urllib.parse import quote, unquote

from .data import constant


class Question(NamedTuple):
    """`ask` is agency, alias, csl, dois, openalex, title, journals, arxiv or arxiv-history."""

    ask: str
    registry: str
    dois: tuple = ()
    id: str | None = None
    version: int | None = None
    words: str | None = None
    author: str | None = None

    @property
    def accept(self) -> str:
        name = "CSL_TYPE" if self.ask == "csl" else "ATOM_TYPE" if self.registry == "arxiv" and self.ask != "arxiv-history" else "JSON_TYPE"
        return "text/xml" if self.ask == "arxiv-history" else constant(f"registry.questions.{name}")


def _enc(text: str) -> str:
    return quote(text, safe="-_.!~*()")


@cache
def _fields(name: str) -> str:
    return constant(f"registry.questions.{name}_FIELDS")


def address(question: Question) -> str:
    ask, registry, dois = question.ask, question.registry, question.dois
    if ask == "agency":
        return "https://doi.org/doiRA/" + ",".join(map(_enc, dois))
    if ask == "alias":
        return f"https://doi.org/api/handles/{_enc(dois[0])}?type=HS_ALIAS"
    if ask == "csl":
        return "https://doi.org/" + _enc(dois[0])
    if ask == "dois":
        if registry == "openalex":
            return f"https://api.openalex.org/works/doi:{_enc(dois[0])}?select={_enc(_fields('OPENALEX') + ',locations')}"
        if len(dois) == 1 and "," in dois[0]:
            return ("https://api.crossref.org/works/" if registry == "crossref" else "https://api.datacite.org/dois/") + _enc(dois[0])
        if registry == "crossref":
            return f"https://api.crossref.org/works?filter={_enc(','.join('doi:' + name for name in dois))}&select={_enc(_fields('CROSSREF'))}&rows={len(dois)}"
        return f"https://api.datacite.org/dois?ids={_enc(','.join(dois))}&page%5Bsize%5D={len(dois)}"
    if ask == "openalex":
        return f"https://api.openalex.org/works/{_enc(question.id)}?select={_enc(_fields('OPENALEX') + ',authorships')}"
    if ask == "arxiv":
        return f"https://export.arxiv.org/api/query?id_list={_enc(f'{question.id}v{question.version}')}&max_results=1"
    if ask == "arxiv-history":
        return f"https://oaipmh.arxiv.org/oai?verb=GetRecord&identifier={_enc(f'oai:arXiv.org:{question.id}')}&metadataPrefix=arXivRaw"
    words = question.words
    if ask == "journals":
        return f"https://api.openalex.org/autocomplete/sources?q={_enc(words)}"
    if registry == "crossref":
        author = f"&query.author={_enc(question.author)}" if question.author else ""
        return f"https://api.crossref.org/works?query.title={_enc(words)}{author}&select={_enc(_fields('CROSSREF'))}&rows=10"
    if registry == "arxiv":
        return f"https://export.arxiv.org/api/query?search_query={_enc(f'ti:\"{words}\"')}&max_results=50"
    if registry == "openalex":
        author = f"&filter={_enc(f'raw_author_name.search:{question.author}')}" if question.author else ""
        return f"https://api.openalex.org/autocomplete/works?q={_enc(words)}{author}&corpus=all&include_pulled=true"
    text = " ".join([*(word + "$" for word in words.split(" ")), *([question.author] if question.author else [])])
    return f"https://api.dblp.org/v1/search/publ/api?q={_enc(text)}&format=json&h=100&app={constant('registry.questions.DBLP_APP')}"


def _dois(text: str, prefix: str = "") -> tuple:
    parts = text.split(",")
    return tuple(part[len(prefix):] for part in parts) if all(part.startswith(prefix) for part in parts) else ()


def _dblp(text: str) -> tuple:
    words = text.split(" ")
    author = words.pop() if len(words) > 1 and not words[-1].endswith("$") else None
    return " ".join(word[:-1] for word in words), author


# The address of a question with holes for its values. Whatever these find is written again and compared.
_SHAPES = [(re.compile(source), make) for source, make in (
    (r"https://doi\.org/doiRA/(.+)", lambda g: Question("agency", "doi.org", tuple(unquote(part) for part in g[0].split(",")))),
    (r"https://doi\.org/api/handles/([^?]+)\?.*", lambda g: Question("alias", "doi.org", (unquote(g[0]),))),
    (r"https://doi\.org/(.+)", lambda g: Question("csl", "doi.org", (unquote(g[0]),))),
    (r"https://api\.openalex\.org/works/doi:([^?]+)\?.*", lambda g: Question("dois", "openalex", (unquote(g[0]),))),
    (r"https://api\.openalex\.org/works/([^?]+)\?.*", lambda g: Question("openalex", "openalex", id=unquote(g[0]))),
    (r"https://api\.openalex\.org/autocomplete/works\?q=([^&]*)(?:&filter=raw_author_name\.search%3A([^&]*))?&.*",
     lambda g: Question("title", "openalex", words=unquote(g[0]), author=unquote(g[1]) if g[1] else None)),
    (r"https://api\.openalex\.org/autocomplete/sources\?q=([^&]*)", lambda g: Question("journals", "openalex", words=unquote(g[0]))),
    (r"https://api\.crossref\.org/works/(.+)", lambda g: Question("dois", "crossref", (unquote(g[0]),))),
    (r"https://api\.crossref\.org/works\?filter=([^&]+)&.*", lambda g: Question("dois", "crossref", _dois(unquote(g[0]), "doi:"))),
    (r"https://api\.crossref\.org/works\?query\.title=([^&]*)(?:&query\.author=([^&]*))?&select.*",
     lambda g: Question("title", "crossref", words=unquote(g[0]), author=unquote(g[1]) if g[1] else None)),
    (r"https://api\.datacite\.org/dois/(.+)", lambda g: Question("dois", "datacite", (unquote(g[0]),))),
    (r"https://api\.datacite\.org/dois\?ids=([^&]+)&.*", lambda g: Question("dois", "datacite", _dois(unquote(g[0])))),
    (r"https://api\.dblp\.org/v1/search/publ/api\?q=([^&]*)&.*", lambda g: Question("title", "dblp", **dict(zip(("words", "author"), _dblp(unquote(g[0])))))),
    (r"https://export\.arxiv\.org/api/query\?search_query=ti%3A%22([^&]*)%22&.*", lambda g: Question("title", "arxiv", words=unquote(g[0]))),
    (r"https://export\.arxiv\.org/api/query\?id_list=([^&]+)v(\d{1,9})&.*", lambda g: Question("arxiv", "arxiv", id=unquote(g[0]), version=int(g[1]))),
    (r"https://oaipmh\.arxiv\.org/oai\?verb=GetRecord&identifier=oai%3AarXiv\.org%3A([^&]+)&.*", lambda g: Question("arxiv-history", "arxiv", id=unquote(g[0]))),
)]


def answered(response: dict) -> Question | None:
    """The question that a recorded answer is about. None if it answers none."""
    url = response["fetch"]["url"]
    for shape, make in _SHAPES:
        found = shape.fullmatch(url)
        if found:
            question = make(found.groups())
            if question.registry == response["registry"] and question.accept == response["fetch"].get("accept") and address(question) == url:
                return question
    return None
