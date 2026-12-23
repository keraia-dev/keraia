// SPDX-License-Identifier: AGPL-3.0-only

export { type BibEntry, type BibProblem, parseBibtex } from "./bibtex.ts";
export { latexToText } from "./latex.ts";
export { bibtexToCsl, parseNames } from "./bib-csl.ts";
export { RegistryClient, type RegistryClientOptions, settle } from "./client.ts";
export { type TexFile, parseTex } from "./tex.ts";
export { BIBLIOGRAPHY_PARSER, type BibliographyFile, type ParsedBibliography, type ParsedEntry, bibliographyRecord, readBibliography } from "./bibliography.ts";
export { type BibliographyReport, type CheckedEntry, type Correction, type Difference, type FoundWork, checkBibliography, describeEntry } from "./check-bib.ts";
export { recordCheck } from "./record-check.ts";
export { type Candidate, mergeRecords } from "./merge.ts";
export { SEARCH_REGISTRIES, SEMANTIC_SCHOLAR, type SearchRequest, type SearchResult, searchWorks } from "./search.ts";
export { type License, spdxOf } from "./license.ts";
export { type ReadText, type ReadingOptions, readingChain } from "./reading.ts";
export { FragmentIndex, type Hit, type IndexedFragment } from "./find.ts";
export { type Disclosure, type LibraryItem, type LibraryProblem, type LibraryScan, disclosures, findInLibrary, scanFolder, withText, zoteroItems } from "./library.ts";
