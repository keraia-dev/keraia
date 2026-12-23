// SPDX-License-Identifier: AGPL-3.0-only

// importLibrary: the person's own PDFs become sources. Everything stays on this machine until the person has seen the
// list of what identification would send, and has sent back the hash of exactly that list.

import { lstatSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
import { type Finding, type Registries, type TextPorts, fileId, identifyFile, isTurnedAway, knownFile, openFile, recordOrigin, takeFile, withGuess } from "@keraia/host/sources";
import { createOriginCheck } from "@keraia/host/work";
import { hashJson } from "@keraia/kernel/core";
import { WorkError, readOffered } from "@keraia/kernel/workspace";
import type { RegistryName, Sha256, SourceId } from "@keraia/schema";
import { type LibraryItem, type LibraryScan, disclosures, zoteroItems } from "@keraia/sources";
import { refuse } from "../codes.ts";
import type { JobResult } from "../contract/index.ts";
import type { CommandHandler, Core, JobContext, JobRequest } from "../ports/index.ts";
import { displayText } from "../text.ts";
import type { Scan } from "./scan.ts";

type Report = NonNullable<JobResult["import"]>;
type Outbound = Report["outbound"]["items"][number];
type Refused = Report["refused"][number];

const FILE_BYTES = 50 * 1024 * 1024;
const ARXIV_DOI = "10.48550/arxiv.";

/** What was found on the disk, by the names a client may show. */
interface Library { readonly items: readonly { readonly item: LibraryItem; readonly path: string }[]; readonly refused: readonly Refused[] }
interface Prepared { readonly outbound?: Report["outbound"]; readonly folders: readonly string[] }

export type ImportPorts = Pick<Core, "site" | "journal" | "jobs" | "net" | "shell" | "clock" | "limits" | "life"> & TextPorts;

export function importLibrary(ports: ImportPorts, registries: Registries, scan: Scan): CommandHandler<"importLibrary", Prepared> {
  const { site: { root, config }, journal, jobs, net } = ports;
  const originOf = createOriginCheck(ports);

  /** The configured folders, or the one of them that the request names. */
  function foldersFor(path: string | undefined): string[] {
    const libraries = config.sources.library.map((folder) => (isAbsolute(folder) ? folder : join(root, folder)));
    if (path === undefined) return libraries.filter((folder) => statSync(folder, { throwIfNoEntry: false })?.isDirectory());
    if (isAbsolute(path) || path.replace(/\/$/, "").split("/").some((part) => part === "" || part === "." || part === "..") || path.includes("\0")) throw refuse("path_refused");
    const folder = join(root, path);
    if (!lstatSync(folder, { throwIfNoEntry: false })?.isDirectory()) throw refuse("path_refused");
    const real = realpathSync.native(folder);
    const isInside = libraries.some((library) => statSync(library, { throwIfNoEntry: false }) && isWithin(realpathSync.native(library), real));
    if (!isInside || isClosed(root, real)) throw refuse("path_refused");
    return [folder];
  }

  /** Relative to the project. A library that lies elsewhere is not named, as in `config.recorded`. */
  const nameOf = (path: string): string => {
    const name = relative(root, path);
    return name.startsWith(`..${sep}`) || isAbsolute(name) ? `external/${basename(path)}` : name;
  };

  async function look(from: "folder" | "zotero", folders: readonly string[], signal: AbortSignal): Promise<Library> {
    const scans: LibraryScan[] = [];
    if (from === "zotero") {
      const { collection } = config.sources.zotero;
      scans.push(await zoteroItems(net, collection === "" ? {} : { collection }));
    } else {
      for (const folder of folders) scans.push(await scan(folder, signal));
    }
    signal.throwIfAborted();
    const seen = new Set<Sha256>();
    return {
      items: scans.flatMap(({ items }) => items).filter(({ sha256 }) => !seen.has(sha256) && seen.add(sha256)).map((item) => ({ item, path: nameOf(item.path) })),
      refused: scans.flatMap(({ problems }) => problems).flatMap(({ path, code }): Refused[] => (code === "not_a_pdf" ? [{ path: nameOf(path), reason: "not_pdf" }] : code === "unreadable" ? [{ path: nameOf(path), reason: "unreadable" }] : [])),
    };
  }

  /** What asking the registries about these files would send. A file whose work is known, or known to be unknown, is not asked about, nor is one that is not imported. */
  async function outboundOf({ items }: Library): Promise<{ report: Report["outbound"]; asked: Map<Sha256, LibraryItem> }> {
    const list: Outbound[] = [];
    const asked = new Map<Sha256, LibraryItem>();
    for (const { item, path } of items) {
      const isDone = journal.read((state) => {
        const known = knownFile(state, item.sha256);
        return known ? known.isIdentified : item.bytes > FILE_BYTES || isTurnedAway(state, item.sha256);
      });
      if (isDone) continue;
      const guess = await withGuess(ports, item);
      const [disclosure] = disclosures([guess]);
      if (!disclosure) continue;
      asked.set(item.sha256, guess);
      for (const { kind, value } of valuesOf(disclosure.sends)) for (const service of disclosure.to) list.push({ path, service, kind, value: displayText(value) });
    }
    return { report: { consent: hashJson(list), items: list }, asked };
  }

  async function run({ signal, progress }: JobContext, from: "folder" | "zotero", folders: readonly string[], agreed: Sha256 | undefined): Promise<JobResult> {
    progress("scanning", 0);
    const library = await look(from, folders, signal);
    const refused = [...library.refused];
    const sources = new Set<SourceId>();
    let imported = 0;
    for (const [i, { item, path }] of library.items.entries()) {
      signal.throwIfAborted();
      progress("importing", i, library.items.length);
      const known = journal.read((state) => knownFile(state, item.sha256));
      if (known?.isReadable) {
        // Its text is there. If it was read without a sandbox and there is one now, it is read again.
        await openFile(ports, ports.limits, known.source, item, signal);
        continue;
      }
      if (!known) {
        const reason = await take(item);
        if (reason) { refused.push({ path, reason }); continue; }
      }
      const source = known?.source ?? fileId(item.sha256);
      const problem = await openFile(ports, ports.limits, source, item, signal);
      if (problem) { refused.push({ path, reason: problem === "too_large" ? "too_large" : "extraction_failed" }); continue; }
      imported++;
      sources.add(source);
    }

    // The list is made again: it was agreed to as a whole, so if a file has come or gone meanwhile nothing is sent.
    const { report, asked } = await outboundOf(library);
    if (agreed === undefined || report.consent !== agreed) return { import: { imported, sources: [...sources], refused, outbound: report } };
    let done = 0;
    for (const item of asked.values()) {
      signal.throwIfAborted();
      progress("identifying", done++, asked.size);
      await identifyFile(ports, registries, item, signal);
      const known = journal.read((state) => knownFile(state, item.sha256));
      if (known) { sources.delete(fileId(item.sha256)); sources.add(known.source); }
    }
    return { import: { imported, sources: [...sources], refused, outbound: (await outboundOf(library)).report } };
  }

  /** One file in memory at a time. D-ORIGIN comes last before the record, so that nothing can happen in between. */
  async function take(item: LibraryItem): Promise<Refused["reason"] | undefined> {
    let file: ReturnType<typeof readOffered>;
    try {
      file = readOffered(root, item.path, FILE_BYTES);
    } catch (error) {
      if (error instanceof WorkError) return error.code === "too_large" ? "too_large" : "unreadable";
      if ((error as NodeJS.ErrnoException).code !== undefined) return "unreadable";
      throw error;
    }
    const [finding] = await originOf([file]) as [Finding];
    if (finding.verdict !== "pass") {
      await journal.record((tx) => { recordOrigin(tx, file.sha256, finding); });
      return finding.verdict === "fail" ? "agent_file" : "origin_unknown";
    }
    // The file may have changed since the scan. What counts is what was read and judged now.
    await takeFile(ports, { item: { ...item, sha256: file.sha256 }, bytes: file.bytes }, (tx) => { recordOrigin(tx, file.sha256, finding); });
    return file.sha256 === item.sha256 ? undefined : "unreadable";
  }

  /** From `decide` to `committed` of the same command. */
  let agreed: JobRequest | undefined;

  return {
    async prepare({ body: { from, path, consent } }) {
      if (from === "zotero" && !config.sources.zotero.enabled) throw refuse("not_configured", { setting: "sources.zotero" });
      if (from === "zotero" && path !== undefined) throw refuse("path_refused");
      const folders = from === "zotero" ? [] : foldersFor(path);
      if (consent === undefined) return { folders };
      const library = await look(from, folders, new AbortController().signal);
      return { folders, outbound: (await outboundOf(library)).report };
    },
    decide(tx, { body: { from, consent }, actor }, { folders, outbound }) {
      const equal = hashJson([from, ...folders, consent ?? null]);
      const running = jobs.admit("library_import", equal);
      if (running !== undefined) return { changed: false, body: { job: jobs.view(running)! } };
      if (outbound && outbound.consent !== consent) throw refuse("consent_changed", { consent: outbound.consent });
      const request: JobRequest = { kind: "library_import", equal, run: (context) => run(context, from, folders, consent) };
      if (!outbound || outbound.items.length === 0) return { changed: true, body: { job: jobs.view(jobs.start(request))! } };
      agreed = request;
      const services = [...new Set(outbound.items.map(({ service }) => service))] as [RegistryName];
      return tx.append({ type: "human.decided", actor, doc: null, data: { decision: "consent_online", files: new Set(outbound.items.map(({ path }) => path)).size, services } });
    },
    committed([decision]) { jobs.start({ ...agreed!, id: decision!.id }); },
    // The ledger has the consent and not the job. If this process does not know it, it ended with another one.
    answer: ([decision]) => ({ job: jobs.view(decision!.id) ?? { job: decision!.id, kind: "library_import", revision: 1, state: "interrupted", createdAt: decision!.ts, cancelRequested: false } }),
  };
}

/** The identifiers and titles of a disclosure, with the names the contract has for them. A surname goes out only with its title. */
function valuesOf(sends: readonly string[]): { kind: Outbound["kind"]; value: string }[] {
  const ids = sends.filter((value) => /^10\.\d{4,9}\//.test(value));
  const words = sends.filter((value) => !ids.includes(value));
  return [
    ...ids.map((id) => (id.startsWith(ARXIV_DOI) ? { kind: "arxiv" as const, value: id.slice(ARXIV_DOI.length) } : { kind: "doi" as const, value: id })),
    ...(words.length > 0 ? [{ kind: "title" as const, value: words.join(", ") }] : []),
  ];
}

const isWithin = (folder: string, path: string): boolean => path === folder || path.startsWith(`${folder}${sep}`);

/** Whether a folder is, or lies in, one that belongs to the kernel or to the agent, by whatever name. */
function isClosed(root: string, path: string): boolean {
  const identity = (dir: string) => { const stat = statSync(dir, { bigint: true, throwIfNoEntry: false }); return stat && `${stat.dev}:${stat.ino}`; };
  const closed = new Set([".keraia", "work", "out", "bundles"].map((name) => identity(join(root, name))));
  for (let dir = path; ; dir = dirname(dir)) {
    if (closed.has(identity(dir))) return true;
    if (dir === dirname(dir)) return false;
  }
}
