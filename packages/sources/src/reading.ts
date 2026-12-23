// SPDX-License-Identifier: AGPL-3.0-only

// The open access chain: where a text of the work can be read, best version first. It yields one
// text after the other, so whoever fails to extract one simply takes the next. Paywalls, landing
// pages and shadow libraries are never tried.

import { sha256 } from "@keraia/kernel/core";
import type { FetchOutcome, FetchRequest } from "@keraia/kernel/net";
import { arxivDoi, decodeEntities, doiOfSource, findArxivId, findDoi, isAwkward, isCloneDoi, requestFor, sourceIdOf } from "@keraia/kernel/registry";
import type { EventData, Snapshot, SourceId } from "@keraia/schema";
import type { RegistryClient } from "./client.ts";
import { ARXIV_METADATA, type License, aclLicense, arxivLicense, familyOf, spdxOf } from "./license.ts";

export interface ReadingOptions {
  /** The ID the source is registered under. */
  id: SourceId;
  /** All its IDs. */
  ids: readonly SourceId[];
  /** SPDX identifiers of the policy whose texts may be passed on (`full_snapshot_licenses`). */
  redistributable: readonly string[];
  /** What the metadata text says when there is nothing else to read. */
  record: { title: string; authors: string[]; venue?: string; year?: number };
  /** A copy from the user's library, which comes before everything else. */
  own?: { bytes: Uint8Array; origin: "library:folder" | "library:zotero" };
  /** The hint of a search in Semantic Scholar. */
  openAccessPdf?: string;
}

type Stored = EventData<"snapshot.stored">;

/** The facts of `snapshot.stored`, except the source and the reference to the bytes. */
export interface ReadText {
  bytes: Uint8Array;
  facts: Omit<Snapshot, "sha256" | "source" | "text">;
  /** Everything tried so far, the successful request last. */
  attempts: Stored["attempts"];
  degraded?: NonNullable<Stored["degraded"]>;
}

const PDF_TYPES = ["application/pdf", "application/x-pdf", "application/octet-stream"];
const HTML_TYPES = ["text/html", "application/xhtml+xml"];
const MAX_PDF_BYTES = 50 * 1024 * 1024;
const FOREVER = 10 * 365 * 24 * 3_600_000;
const DAYS_30 = 30 * 24 * 3_600_000;
/** Repositories can hold dozens of copies of one paper. */
const MAX_COPIES = 3;

type Json = Record<string, unknown>;
const object = (value: unknown): Json => (typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Json) : {});
const array = (value: unknown): Json[] => (Array.isArray(value) ? value.map(object) : []);
const string = (value: unknown): string => (typeof value === "string" ? value : "");

interface Copy { origin: Snapshot["origin"]; url: string; readAs: SourceId | string; readVersion: Snapshot["readVersion"]; license: () => Promise<License>; html?: boolean }

export async function* readingChain(client: RegistryClient, options: ReadingOptions): AsyncGenerator<ReadText> {
  const { ids, redistributable } = options;
  const id = options.id.startsWith("s2:") ? ids.find((one) => !one.startsWith("s2:")) ?? options.id : options.id;
  const label: FetchRequest["store"] = { class: "source_text", sources: [options.id] };
  const attempts: Stored["attempts"] = [];
  let yielded = false;

  const factsOf = (from: Pick<Copy, "origin" | "readAs" | "readVersion">, access: Snapshot["access"], bytes: Uint8Array, contentType: string, license: License, record?: FetchOutcome["record"]): ReadText["facts"] => ({
    readAs: from.readAs, readVersion: from.readVersion, origin: from.origin, access, bytes: bytes.length, contentType, license, redistributable: license.spdx !== null && redistributable.includes(license.spdx),
    ...(record && { url: record.url, finalUrl: record.redirects.at(-1)?.url ?? record.url }), fetchedAt: record?.at ?? new Date(client.now()).toISOString(),
  });
  const ask = async (origin: Snapshot["origin"], registry: string, url: string, request: Partial<FetchRequest> = {}): Promise<Json> => {
    const outcome = await client.fetch(registry, url, { accept: "application/json", store: { class: "public" }, contentTypes: ["application/json"], maxAgeMs: DAYS_30, ...request });
    attempts.push({ origin, fetch: outcome.record });
    try {
      return outcome.outcome === "ok" ? object(JSON.parse(new TextDecoder().decode(outcome.bytes))) : {};
    } catch {
      return {};
    }
  };
  const download = async (copy: Copy): Promise<ReadText | undefined> => {
    const outcome = await client.download(copy.url, { accept: copy.html ? "text/html" : "application/pdf", store: label, contentTypes: copy.html ? HTML_TYPES : PDF_TYPES, maxBytes: MAX_PDF_BYTES, maxAgeMs: FOREVER, timeoutMs: 120_000, retries: 1 });
    const isText = outcome.outcome === "ok" && (copy.html || new TextDecoder("latin1").decode(outcome.bytes.subarray(0, 1024)).includes("%PDF-"));
    if (!isText) { attempts.push({ origin: copy.origin, fetch: outcome.record }); return undefined; }
    const license = await copy.license();
    attempts.push({ origin: copy.origin, fetch: outcome.record });
    yielded = true;
    return { bytes: outcome.bytes, facts: factsOf(copy, "full_text", outcome.bytes, copy.html ? "text/html" : "application/pdf", license, outcome.record), attempts: [...attempts] };
  };

  if (options.own) {
    const { bytes, origin } = options.own;
    yielded = true;
    // Nobody knows which version the user's file is, or under which license.
    yield { bytes, facts: factsOf({ origin, readAs: `file:${sha256(bytes)}`, readVersion: "unknown" }, "full_text", bytes, "application/pdf", { spdx: null, via: "user" }), attempts: [] };
  }

  for (const paper of aclPapers(ids)) {
    const text = await download({ origin: "oa:acl", url: `https://aclanthology.org/${paper.id}.pdf`, readAs: paper.readAs, readVersion: "published", license: async () => aclLicense(paper.year) });
    if (text) yield text;
  }

  const dois = [...new Set([id, ...ids].map(doiOfSource).filter((doi) => doi !== undefined))];
  const own = ids.filter((one) => one.startsWith("openalex:")).map((one) => one.slice(9));
  /** Records of this work, with one more field: a lookup for each DOI that the ones before did not cover, because lookups are free. */
  const askOpenalex = async (origin: Snapshot["origin"], field: string, request?: Partial<FetchRequest>): Promise<Json[]> => {
    const works: Json[] = [];
    const covered = new Set<string>();
    for (const name of dois.length > 0 ? dois : own) {
      if (covered.has(name)) continue;
      const work = await ask(origin, "openalex", `https://api.openalex.org/works/${dois.length > 0 ? `doi:${encodeURIComponent(name)}` : name}?select=${[...new Set(["id", "doi", "ids", "locations", field])].join(",")}`, request);
      const names = [work["doi"], object(work["ids"])["arxiv"], ...array(work["locations"]).map((place) => place["landing_page_url"])].map(string).flatMap((url) => { const arxiv = findArxivId(url); return findDoi(url) ?? (arxiv ? arxivDoi(arxiv.id) : []); });
      // Whatever made the registry send a record that has none of the DOIs, it is not of this work.
      if (!names.some((doi) => dois.includes(doi)) && string(work["id"]).split("/").at(-1) !== name) continue;
      works.push(work);
      for (const doi of names) covered.add(doi);
    }
    return works;
  };
  const published = dois.find((doi) => !doi.startsWith(arxivDoi("")));

  const copies = (await askOpenalex("oa:openalex", "locations")).flatMap((work) => array(work["locations"])).flatMap((place): (Copy & { rank: number })[] => {
    const [url, landing, version, stated] = [string(place["pdf_url"]), findDoi(string(place["landing_page_url"])), string(place["version"]), string(place["license"])];
    const isElsewhere = /^https:\/\/(?:\w+\.)?arxiv\.org\//.test(url) || (landing !== undefined && isCloneDoi(landing));
    if (place["is_oa"] !== true || !url.startsWith("https://") || isElsewhere) return [];
    const readVersion = version === "publishedVersion" ? "published" : version === "acceptedVersion" ? "accepted" : version === "submittedVersion" ? "preprint" : "unknown";
    const doi = landing ?? published;
    return [{ origin: "oa:openalex", url, readAs: doi === undefined ? id : sourceIdOf(doi), readVersion, rank: ["published", "accepted", "preprint", "unknown"].indexOf(readVersion), license: () => confirmed(stated, readVersion === "published" ? doi : undefined) }];
  }).sort((a, b) => a.rank - b.rank);

  /** OpenAlex names a license without its version; the publisher's deposit in Crossref has the URL. */
  const confirmed = async (family: string, doi: string | undefined): Promise<License> => {
    const unknown: License = { spdx: null, via: family === "" ? "openalex" : `openalex:${family}` };
    if (family === "" || doi === undefined || isAwkward(doi)) return unknown;
    const answer = await ask("oa:openalex", "crossref", `https://api.crossref.org/works?filter=${encodeURIComponent(`doi:${doi}`)}&select=DOI,license`);
    const urls = array(object(answer["message"])["items"]).flatMap((item) => array(item["license"])).filter((one) => ["vor", "unspecified"].includes(string(one["content-version"]))).map((one) => string(one["URL"]));
    const url = urls.find((one) => { const spdx = spdxOf(one); return spdx !== undefined && familyOf(spdx) === family; });
    return url === undefined ? unknown : { spdx: spdxOf(url)!, url, via: "crossref" };
  };
  const isFinal = ({ readVersion }: Copy) => readVersion === "published" || readVersion === "accepted";
  for (const copy of copies.filter(isFinal).slice(0, MAX_COPIES)) { const text = await download(copy); if (text) yield text; }

  /** Of each preprint the latest version that has a text. */
  const versions = new Map<string, number>();
  for (const arxiv of ids.filter((one) => one.startsWith("arxiv:")).map((one) => one.slice(6))) {
    const question = { ask: "arxiv-history", id: arxiv } as const;
    await client.ask([question]);
    const answer = client.answers.get(question);
    if (answer) attempts.push({ origin: "oa:arxiv-html", fetch: answer.response.fetch });
    const history = answer?.works[0] ?? client.answers.get({ ask: "dois", registry: "datacite", dois: [arxivDoi(arxiv)] })?.works[0];
    // Without its number nobody could say later what was read.
    const version = (history?.latest ?? 0) - (history?.notices.some(({ effect }) => effect === "withdrawn") ? 1 : 0);
    if (version < 1) continue;
    versions.set(arxiv, version);
    const common = { readAs: `arxiv:${arxiv}v${version}`, readVersion: "preprint", license: async () => arxivLicense(history?.license) } as const;
    for (const copy of [{ ...common, origin: "oa:arxiv-html", url: `https://export.arxiv.org/html/${arxiv}v${version}`, html: true }, { ...common, origin: "oa:arxiv-pdf", url: `https://export.arxiv.org/pdf/${arxiv}v${version}` }] as const) {
      const text = await download(copy);
      if (text) yield text;
    }
  }

  const hint: Copy[] = options.openAccessPdf?.startsWith("https://") ? [{ origin: "oa:s2", url: options.openAccessPdf, readAs: id, readVersion: "unknown", license: async () => ({ spdx: null, via: "semantic_scholar" }) }] : [];
  for (const copy of [...copies.filter((copy) => !isFinal(copy)).slice(0, MAX_COPIES), ...hint]) { const text = await download(copy); if (text) yield text; }

  const degraded = () => (yielded ? "extraction_failed" : attempts.some((attempt) => attempt.fetch.outcome === "undetermined") ? "unreachable" : "no_open_access");
  const readAs = published === undefined ? id : sourceIdOf(published);
  const abstracts: (() => Promise<{ text: string; license: License } & Pick<Copy, "readAs" | "readVersion">>)[] = [];
  if (dois.length + own.length > 0) abstracts.push(async () => {
    const works = (await askOpenalex("registry:abstract", "type,abstract_inverted_index", { store: label })).map((work) => ({ work, text: fromIndex(object(work["abstract_inverted_index"])) }));
    const { work = {}, text } = works.find((one) => one.text !== "") ?? { text: "" };
    // One record stands for the article and its preprint, and does not say whose abstract it has.
    const isShared = object(work["ids"])["arxiv"] !== undefined || array(work["locations"]).some((place) => place["version"] === "submittedVersion");
    return { text, license: { spdx: null, via: "openalex" }, readAs, readVersion: work["type"] === "preprint" ? "preprint" : isShared ? "unknown" : "published" };
  });
  if (published !== undefined && !isAwkward(published)) abstracts.push(async () => {
    const answer = await ask("registry:abstract", "crossref", `https://api.crossref.org/works?filter=${encodeURIComponent(`doi:${published}`)}&select=DOI,abstract,type`, { store: label });
    const [work = {}] = array(object(answer["message"])["items"]);
    return { text: withoutTags(string(work["abstract"]).replace(/<jats:title>[^<]*<\/jats:title>/g, " ")), license: { spdx: null, via: "crossref" }, readAs, readVersion: work["type"] === "posted-content" ? "preprint" : "published" };
  });
  for (const [arxiv, version] of versions) abstracts.push(async () => {
    const { registry, url, accept } = requestFor({ ask: "arxiv", id: arxiv, version });
    const outcome = await client.fetch(registry, url, { accept, store: { class: "public" }, contentTypes: ["application/atom+xml"], maxAgeMs: DAYS_30 });
    attempts.push({ origin: "registry:abstract", fetch: outcome.record });
    const summary = outcome.outcome === "ok" ? /<summary[^>]*>([\s\S]*?)<\/summary>/.exec(new TextDecoder().decode(outcome.bytes))?.[1] ?? "" : "";
    return { text: withoutTags(summary), license: ARXIV_METADATA, readAs: `arxiv:${arxiv}v${version}`, readVersion: "preprint" };
  });
  for (const abstract of abstracts) {
    const { text, license, ...form } = await abstract();
    if (text === "") continue;
    const bytes = new TextEncoder().encode(text.normalize("NFC"));
    yield { bytes, facts: factsOf({ origin: "registry:abstract", ...form }, "abstract", bytes, "text/plain", license, attempts.at(-1)!.fetch), attempts: [...attempts], degraded: degraded() };
    break;
  }

  const { title, authors, venue, year } = options.record;
  const bytes = new TextEncoder().encode([title, authors.join(", "), [venue, year].filter((part) => part !== undefined).join(", ")].filter((line) => line !== "").join("\n").normalize("NFC"));
  // These facts belong to nobody. But no license says so, and a verifier takes nobody's word for it. A bundle has them in the record of the work.
  yield { bytes, facts: factsOf({ origin: "registry:metadata", readAs: id, readVersion: "unknown" }, "metadata", bytes, "text/plain", { spdx: null, via: "registry" }), attempts: [...attempts], degraded: degraded() };
}

/** Formulas stay as they are written: a quote must find what the registry sent. */
const withoutTags = (markup: string): string => decodeEntities(markup.replace(/<\/?[A-Za-z][^<>]*>/g, " ")).replace(/\s+/g, " ").trim();

/** `N19-1423` and `2020.acl-main.1`, from the DOIs that ACL registers; they carry the ID and the year. */
function aclPapers(ids: readonly SourceId[]): { id: string; year: number; readAs: SourceId }[] {
  return ids.flatMap((readAs) => {
    const id = /^(?:doi:10\.(?:18653|3115)\/v1\/|acl:)([a-z]\d{2}-\d{4}|\d{4}\.[a-z0-9_]+-[a-z0-9]+\.\d+)$/i.exec(readAs)?.[1];
    if (id === undefined) return [];
    const [, letter, short] = /^([a-z])(\d{2})-/i.exec(id) ?? [];
    const year = short === undefined ? Number(id.slice(0, 4)) : Number(short) + (Number(short) > 50 ? 1900 : 2000);
    return [{ id: letter === undefined ? id : id.toUpperCase(), year, readAs }];
  });
}

/** OpenAlex sends abstracts as a word index: each word with its places. */
function fromIndex(index: Json): string {
  const words: string[] = [];
  for (const [word, places] of Object.entries(index)) for (const place of Array.isArray(places) ? places : []) if (Number.isSafeInteger(place) && (place as number) < 100_000) words[place as number] = word;
  return words.filter((word) => word !== undefined).join(" ");
}
