// SPDX-License-Identifier: AGPL-3.0-only

// BUILD. A build is recorded with a blob for every file and only then written to out/. So the ledger always knows what
// belongs there, and a start can finish what a crash has cut off, with the same bytes. A file is Keraia's if its content
// was built once for its path. Everything else is somebody's work and is never overwritten.

import { type Runtime, hashJson, jcs, newUlid, sha256 } from "@keraia/kernel/core";
import { type BuildDraft, DocumentView, builtEvent, documentIr, documentState, draftBuild, labelClaims, labelsOf, recheckClaims, recordFacts } from "@keraia/kernel/document";
import type { BlobRef, ClaimRef, EventData, Sha256, Slug, Ulid } from "@keraia/schema";
import { refuse } from "../codes.ts";
import type { Document, ProjectPath } from "../contract/index.ts";
import { factsOf } from "../fault.ts";
import { type BuildOrder, type Core, type Outputs, Refusal, type State, type Transaction } from "../ports/index.ts";
import { type Built, PDF, REPORT, buildsOf, contentsOf, findBuild, lastBuilds, mergedSince, placeholder } from "./builds.ts";
import { type Found, OutputFolder } from "./folder.ts";

type Stored = Pick<EventData<"document.built">, "files" | "ir" | "report">;

/** Makes a PDF of `main` in an empty folder that has nothing but these files, in a sandbox and without a network. Rejects if TeX fails. */
export type Typesetter = (files: readonly { path: string; content: string }[], main: string, signal: AbortSignal) => Promise<Uint8Array>;

export interface OutputDeps extends Pick<Core, "clock" | "random" | "steps" | "log" | "site" | "blobs" | "journal"> {
  readonly sync: Runtime["sync"];
  /** Nothing in `packages/workers` can run TeX yet, so app.ts gives none and the answer is `no_tex`. */
  readonly typesetter?: Typesetter;
}

/** What a build writes for any document, whatever its sections are. */
const FIXED = ["build-report.json", "keraia-review.sty", "keraia-unicode.sty", "refs.bib", "review-redacted.tex", "review.bib", "review.tex", PDF];

export function createOutputs({ clock, random, steps, log, site, blobs, journal, sync, typesetter }: OutputDeps): Outputs {
  const folderOf = (document: Slug) => new OutputFolder(document, { root: site.root, random, steps, sync });
  /** The writes of each document, one after the other. */
  const queues = new Map<Slug, Promise<unknown>>();

  /** Whether somebody has made what is there: it is something else than Keraia ever built for this path. */
  function isEdited(state: State, document: Slug, path: string, found: Found): boolean {
    if (found.is !== "file") return found.is === "strange";
    const blank = placeholder(path);
    return !buildsOf(state, document)?.known.get(path)?.has(found.sha256) && !(blank !== undefined && sha256(blank) === found.sha256);
  }

  function view(state: State, document: Slug): Document["output"] {
    const { last, known } = buildsOf(state, document) ?? {};
    const nothing = { state: "none", modified: [], outdated: [] } as const;
    if (!last || !known) return nothing;
    const folder = folderOf(document);
    const wanted = new Map(contentsOf(last).map(({ path, content }) => [path, content.sha256]));
    const modified = new Set<ProjectPath>();
    let [present, complete] = [false, true];
    for (const path of new Set([...wanted.keys(), ...known.keys()])) {
      const found = folder.find(path);
      if (found.is !== "absent") present = true;
      if (found.is === "blocked") modified.add(found.at);
      else if (isEdited(state, document, path, found)) modified.add(folder.name(path));
      else if (!isDone(found, path, wanted.get(path))) complete = false;
    }
    if (!present) return nothing;
    const { outdated, same } = compare(state, last);
    return {
      state: modified.size > 0 ? "modified" : complete && same ? "current" : "stale",
      build: last.data.build, profile: last.data.profile, modified: [...modified].sort(), outdated,
    };
  }

  function check(state: State, document: Slug, { replaceModified } = { replaceModified: false }): void {
    const folder = folderOf(document);
    const { head, known } = buildsOf(state, document) ?? {};
    const sections = head === undefined ? [] : documentIr(viewOf(state, head)).sections.map(({ slug }) => `sections/${slug}.tex`);
    const looks = [...new Set([...known?.keys() ?? [], ...FIXED, ...sections])].map((path) => ({ path, found: folder.find(path) }));
    // First, because no consent of the client helps against it.
    refuseBlocked(looks.map(({ found }) => found));
    const files = replaceModified ? [] : looks.filter(({ path, found }) => isEdited(state, document, path, found)).map(({ path }) => folder.name(path));
    if (files.length > 0) throw refuse("output_modified", { files: files.sort() });
  }

  async function record({ document, profile, targets, pdf, command, signal }: BuildOrder): ReturnType<Outputs["record"]> {
    let stored: { of: string; refs: Stored; pdf?: "built" | "failed" | "no_tex" } | undefined;
    for (;;) {
      signal.throwIfAborted();
      const { value: draft, head } = await journal.record((tx) => draftAt(tx, document, targets));
      // Something had to be recorded first. The build follows from it, so it is drafted again behind it.
      if (!draft) continue;
      const of = hashJson(draft.report);
      if (stored?.of !== of) stored = { of, ...await store(draft, pdf ?? false, signal) };
      await steps.reach("build.stored");
      signal.throwIfAborted();
      const { refs } = stored;
      const { events: [event] } = await journal.record((tx) => {
        // Each build is made from the very events that stand before it.
        if (tx.head.hash === head.hash) tx.append(builtEvent(draft, refs, { build: newUlid({ now: () => clock.now(), random }), profile }));
      }, command);
      if (event) return { built: event as Built, ...(stored.pdf && { pdf: stored.pdf }) };
    }
  }

  async function store(draft: BuildDraft, wantsPdf: boolean, signal: AbortSignal): Promise<{ refs: Stored; pdf?: "built" | "failed" | "no_tex" }> {
    const files: Stored["files"] = [];
    for (const { path, text, label } of draft.files) {
      files.push({ path, content: await blobs.store(text, label) });
      await clock.turn();
    }
    const [ir, report] = [await blobs.store(jcs(draft.ir), { class: "public" }), await blobs.store(jcs(draft.report), { class: "public" })];
    const refs = { files, ir, report };
    const review = draft.files.find(({ path }) => path === "review.tex");
    if (!wantsPdf) return { refs };
    if (!typesetter) return { refs, pdf: "no_tex" };
    if (!review) return { refs, pdf: "failed" };
    try {
      const made = await typesetter(draft.files.map(({ path, text }) => ({ path, content: text })), review.path, signal);
      files.push({ path: PDF, content: await blobs.store(made, review.label) });
      return { refs, pdf: "built" };
    } catch (error) {
      log.write("warn", "pdf_failed", factsOf(error));
      return { refs, pdf: "failed" };
    }
  }

  function write(build: Ulid, { replaceModified } = { replaceModified: false }): ReturnType<Outputs["write"]> {
    const event = journal.read((state) => findBuild(state, build));
    if (!event) throw new Error(`there is no build ${build}`);
    const { document } = event.data;
    const before = queues.get(document) ?? Promise.resolve();
    const done = before.then(() => put(event, replaceModified));
    const settled = done.catch(() => {}).then(() => { if (queues.get(document) === settled) queues.delete(document); });
    queues.set(document, settled);
    return done;
  }

  async function put(event: Built, replaceModified: boolean): Promise<{ notWritten: ProjectPath[] }> {
    const { build, document } = event.data;
    const folder = folderOf(document);
    const { last, paths } = journal.read((state) => {
      const { last, known } = buildsOf(state, document)!;
      return { last, paths: [...known.keys()] };
    });
    // A later build has the place now, and older files must not come after its own.
    if (last?.data.build !== build) return { notWritten: [] };
    // Everything is looked at before anything is changed. What a person has signed is there already: its files are written as far as they can be.
    const isSigned = event.data.profile === "release";
    if (!isSigned) refuseBlocked(paths.map((path) => folder.find(path)));
    const wanted = new Map(contentsOf(event).map(({ path, content }) => [path, content]));
    if (paths.every((path) => isDone(folder.find(path), path, wanted.get(path)?.sha256))) return { notWritten: [] };
    folder.clearTemporary();

    const notWritten = new Set<ProjectPath>();
    /** Without `content` the file goes, or an empty section takes its place. */
    async function settle(path: string, content: BlobRef | undefined): Promise<void> {
      const blank = content ? undefined : placeholder(path);
      const bytes = content ? await blobs.read(content) : blank === undefined ? undefined : Buffer.from(blank);
      for (;;) {
        const found = folder.find(path);
        if (isDone(found, path, content?.sha256)) return;
        if (found.is === "blocked") throw refuse("output_blocked", { files: [found.at] });
        const edited = journal.read((state) => isEdited(state, document, path, found));
        if (edited && !replaceModified) return void notWritten.add(folder.name(path));
        if (edited) folder.moveAside(path, found);
        else if (!bytes) return folder.remove(path);
        else if (folder.replace(path, bytes, found)) return;
      }
    }
    /** A link in the way of a signed file is named and keeps nobody from the others, nor from the bundle. */
    const place = (path: string, content: BlobRef | undefined): Promise<void> => settle(path, content).catch((error: unknown) => {
      if (!isSigned || !(error instanceof Refusal) || error.code !== "output_blocked") throw error;
      for (const name of error.details!["files"] as ProjectPath[]) notWritten.add(name);
    });
    // Without a report nobody takes what lies here for a finished build.
    await steps.reach("output.begin");
    await place(REPORT, undefined);
    for (const path of paths.filter((path) => path !== REPORT).sort()) {
      await clock.turn();
      await steps.reach("output.file");
      await place(path, wanted.get(path));
    }
    await steps.reach("output.report");
    await place(REPORT, event.data.report);
    await steps.reach("output.done");
    return { notWritten: [...notWritten].sort() };
  }

  /** The report comes last, so where it is, the server was done, and what is missing since was taken away by a person. */
  async function finish(state: State): Promise<void> {
    const cut = lastBuilds(state).filter(({ data }) => !isDone(folderOf(data.document).find(REPORT), REPORT, data.report.sha256));
    for (const { data } of cut) {
      try {
        const { notWritten } = await write(data.build);
        log.write("info", "output_finished", { build: data.build, notWritten: notWritten.length });
      } catch (error) {
        // `getDocument` says that the files are not those of the build.
        log.write("warn", "output_unfinished", { build: data.build, ...factsOf(error) });
      }
    }
  }

  return { view, check, record, write, finish, typesets: typesetter !== undefined };
}

function refuseBlocked(looks: readonly Found[]): void {
  const files = looks.flatMap((found) => (found.is === "blocked" ? found.at : []));
  if (files.length > 0) throw refuse("output_blocked", { files: [...new Set(files)].sort() });
}

/** What a build may find where it is finished: its own file, or nothing of an earlier one. */
function isDone(found: Found, path: string, wanted: Sha256 | undefined): boolean {
  if (wanted !== undefined) return found.is === "file" && found.sha256 === wanted;
  const blank = placeholder(path);
  return found.is === "absent" || (found.is === "file" && blank !== undefined && found.sha256 === sha256(blank));
}

/** A state shows no text of a source. Labels do not need it. */
const viewOf = (state: State, session: Ulid): DocumentView => new DocumentView(state.of(documentState), session, () => undefined);

/** Records the facts that a build rests on, or, if all of them are there, says what a build would be. */
function draftAt(tx: Transaction, document: Slug, targets: BuildOrder["targets"]): BuildDraft | undefined {
  const session = buildsOf(tx, document)?.head;
  if (session === undefined) throw refuse("not_found");
  // What holds now decides, not what held when a line was written: the glossary may be shorter, and a source may have been merged into another.
  if (recheckClaims(tx.kernel, { session }).length > 0 || recordFacts(tx.kernel, session)) return undefined;
  return draftBuild(tx.kernel, session, targets);
}

/** Whether the document is still the one that was built, and the claims that are not. */
function compare(state: State, { seq, data }: Built): { same: boolean; outdated: ClaimRef[] } {
  const now = viewOf(state, buildsOf(state, data.document)!.head);
  const ir = documentIr(now);
  const present = new Map(labelsOf(ir, labelClaims(now)).map((label) => [label.claim, label]));
  const built = new Map(data.labels.map((label) => [label.claim, label]));
  const moved = new Set(mergedSince(state, seq).map((source) => now.canonical(source)));
  /** The same words under the same label, but they cite another work now. */
  const citesOther = (claim: Ulid): boolean => (now.claims.get(claim)?.current.content.evidence ?? []).some(({ fragment }) => {
    const source = now.state.fragments.get(fragment)?.facts.source;
    return source !== undefined && now.canonical(source) !== source && moved.has(now.canonical(source));
  });
  const differs = (claim: Ulid): boolean => jcs(present.get(claim) ?? null) !== jcs(built.get(claim) ?? null) || citesOther(claim);
  const outdated = [...new Set([...present.keys(), ...built.keys()])].filter(differs).map((claim): ClaimRef => ({ claim, version: (present.get(claim) ?? built.get(claim))!.version }));
  return { same: outdated.length === 0 && hashJson(ir) === data.ir.sha256, outdated };
}
