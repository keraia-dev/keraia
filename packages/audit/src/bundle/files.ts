// SPDX-License-Identifier: AGPL-3.0-only

// Every file of the payload that follows from the chain and the blobs (docs/bundle-format.md, section 4). The exporter
// writes them, and the verifier makes them again and compares, so nobody has to believe them.

import { type BlobRef, type BundleHead, DERIVED_FILES, type LedgerEvent, type Sha256 } from "@keraia/schema";
import { jcs } from "@keraia/kernel/core";
import { renderReport } from "../report/index.ts";
import { bagInfoOf } from "./bag.ts";
import { type BlobReader, blobsOf } from "./blobs.ts";
import { NOTHING_PRIVATE } from "./head.ts";
import { type ChainItem, fullEvents } from "./refs.ts";

/** A chain with what belongs to it. The chain has been checked. */
export interface BundleContent { readonly events: readonly ChainItem[]; readonly blobs: BlobReader }

export const EVENTS_PATH = "ledger/events.jsonl";
export const HEAD_PATH = "ledger/head.json";
export const REPORT_PATH = "report.html";
export const CRATE_PATH = "ro-crate-metadata.json";
export const EXCLUDED_PATH = "excluded.jsonl";
const BLOBS = "blobs/";
export const DOCUMENT_PATH = /^(?:sections\/)?[a-z0-9-]+\.(?:tex|bib|sty)$/;
export const blobPath = (hash: Sha256): string => `blobs/sha256/${hash.slice(7, 9)}/${hash.slice(9)}`;

type Made = () => Iterable<string | Uint8Array>;
const UTF8 = new TextDecoder("utf-8", { ignoreBOM: true });

function* lines(events: readonly LedgerEvent[], types: readonly string[]): Generator<string> {
  for (const { v: _v, prev: _prev, command: _command, ...line } of events) if (types.includes(line.type)) yield `${jcs(line)}\n`;
}

/** The `document.built` that a head names. */
export const buildOf = (events: readonly LedgerEvent[], head: BundleHead): LedgerEvent<"document.built"> | undefined =>
  head.profile === "check-bib" ? undefined : events.findLast((event) => event.type === "document.built" && event.data.build === head.document.build && event.data.branch === head.document.branch) as LedgerEvent<"document.built"> | undefined;

/** Every file below `data/` that is made from the chain, by its name there, sorted; the chain and the blobs left out. The parts of a file are made one after the other. */
export function madeFiles({ events: items, blobs }: BundleContent, head: BundleHead): ReadonlyMap<string, Made> {
  const events = fullEvents(items);
  const types = new Set<string>(events.map(({ type }) => type));
  const { included, excluded } = blobsOf(items, head.profile === "check-bib" ? NOTHING_PRIVATE : head.included);
  const files = new Map<string, Made>([[HEAD_PATH, () => [jcs(head)]]]);
  for (const [name, wanted] of Object.entries(DERIVED_FILES) as [string, readonly string[]][]) if (wanted.some((type) => types.has(type))) files.set(name, () => lines(events, wanted));
  if (excluded.length > 0) files.set(EXCLUDED_PATH, () => excluded.map((line) => `${jcs(line)}\n`));
  const build = buildOf(events, head)?.data;
  const copy = (path: string, { sha256 }: BlobRef) => { if (blobs.size(sha256) !== undefined) files.set(`document/${path}`, () => [blobs.read(sha256)]); };
  if (build) {
    copy("ir.json", build.ir);
    copy("build-report.json", build.report);
    for (const { path, content } of build.files) if (DOCUMENT_PATH.test(path)) copy(path, content);
  }
  const report = { head, events: items, excluded, text: (hash: Sha256) => (blobs.size(hash) === undefined ? undefined : UTF8.decode(blobs.read(hash))) };
  files.set(REPORT_PATH, () => renderReport(report));
  const title = () => (build ? (JSON.parse(UTF8.decode(blobs.read(build.ir.sha256))) as { title: string }).title : undefined);
  const parts = [...[...files.keys(), EVENTS_PATH].sort(), ...(included.some((hash) => blobs.size(hash) !== undefined) ? [BLOBS] : [])];
  files.set(CRATE_PATH, () => [jcs(crate(items, head, title(), parts))]);
  return new Map([...files].sort(([a], [b]) => (a < b ? -1 : 1)));
}

const MEDIA: Readonly<Record<string, string>> = { json: "application/json", jsonl: "application/jsonl", html: "text/html", tex: "application/x-tex", sty: "application/x-tex", bib: "application/x-bibtex" };
const RECORD = "Record of how this document was made and checked. A verifier for the format of the bundle repeats the checks without a network and without a model.";
const LICENSE = "No license is stated for the bundle as a whole. Texts of sources stand under the licenses that are recorded with them in the ledger.";
const ABOUT = {
  release: { suffix: " (audit bundle)", description: RECORD },
  draft: { suffix: " (audit bundle of a draft)", description: `${RECORD} It is a draft: nobody has signed it.` },
  "check-bib": { suffix: "Check of a bibliography (audit bundle)", description: "Record of a check of a bibliography against registries. A verifier for the format of the bundle repeats the check without a network." },
} as const;

/** The description for repositories (4.3). It decides nothing. */
function crate(items: readonly ChainItem[], head: BundleHead, title: string | undefined, parts: readonly string[]): unknown {
  const info = bagInfoOf(items, head);
  const { suffix, description } = ABOUT[head.profile];
  const place = (id: string) => ({ "@id": id });
  return {
    "@context": "https://w3id.org/ro/crate/1.3/context",
    "@graph": [
      { ...place(CRATE_PATH), "@type": "CreativeWork", about: place("./"), conformsTo: place("https://w3id.org/ro/crate/1.3") },
      {
        ...place("./"), "@type": "Dataset", conformsTo: place(`https://w3id.org/keraia/bundle/${head.format.slice("bundle@".length)}`), name: `${title ?? ""}${suffix}`, description,
        ...(info && { datePublished: info.date, identifier: info.identifier }), license: LICENSE, mainEntity: place(REPORT_PATH), hasPart: parts.map(place),
      },
      ...parts.map((part) => (part === BLOBS ? { ...place(part), "@type": "Dataset", name: "Blobs, named by their SHA-256" } : { ...place(part), "@type": "File", encodingFormat: MEDIA[part.slice(part.lastIndexOf(".") + 1)] })),
    ],
  };
}
