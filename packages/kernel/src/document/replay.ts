// SPDX-License-Identifier: AGPL-3.0-only

// What `verify` runs over a ledger without a network (spec 11.3, step 6): every result about a claim, every table of
// fragments and every build is computed again from what stood before it, and compared with what was recorded.

import type { CheckCode, ClaimRef, LedgerEvent, Sha256, TextStructure } from "@keraia/schema";
import { hashJson, jcs, sha256 } from "../core/index.ts";
import { ALGORITHMS, labelsOf, render } from "./build.ts";
import { type CheckResult, checkAlgorithm, checkClaim } from "./checks.ts";
import { premiseOutcome } from "./label.ts";
import { documentModel } from "./model.ts";
import { SEGMENTER, segment } from "./segment.ts";
import { documentState } from "./state.ts";
import { labelClaims } from "./status.ts";
import { DocumentView, type ReadText } from "./view.ts";

export interface Replayed {
  /** Position of the event that recorded the result. */
  seq: number;
  what: "check" | "fragments" | "build";
  /** `open`: a text is not at hand; what can be compared without it agrees. `other_algorithm`: not compared. */
  result: "same" | "open" | "different" | "other_algorithm";
  claim?: ClaimRef;
  code?: CheckCode;
  snapshot?: Sha256;
  detail?: string;
}

type Outcome = Pick<CheckResult, "verdict" | "reason" | "flags" | "runs" | "numbers">;

/** `events` are the full events of a verified chain in order; a reader without a text returns `undefined` for it. */
export function* replay(events: Iterable<LedgerEvent>, read: ReadText): Generator<Replayed> {
  const state = documentState.init();
  const access = new Map<Sha256, "full_text" | "abstract" | "metadata">();
  /** Which text was taken from which snapshot. */
  const extracted = new Set<string>();
  /** Results of the claim version whose checks are being read; they were computed together. */
  let current: { key: string; results: Map<CheckCode, Outcome>; complete: boolean } = { key: "", results: new Map(), complete: true };

  for (const event of events) {
    if (event.type === "snapshot.stored") access.set(event.data.content.sha256, event.data.access);
    if (event.type === "snapshot.extracted" && event.data.outcome === "ok") extracted.add(`${event.data.snapshot} ${event.data.text.sha256}`);
    if (event.type === "fragments.segmented") yield { seq: event.seq, what: "fragments", snapshot: event.data.snapshot, ...attempt(() => compareFragments(event), broken) };
    if (event.type === "document.built") yield { seq: event.seq, what: "build", ...attempt(() => compareBuild(new DocumentView(state, event.data.branch, read), event, read(event.data.report)), broken) };
    if (event.type === "check.recorded" && event.actor.kind === "kernel" && event.session && "claim" in event.data.target && event.data.code.startsWith("D-")) {
      const { code, target: claim, algorithm } = event.data;
      if (algorithm !== checkAlgorithm(code)) yield { seq: event.seq, what: "check", code, claim, result: "other_algorithm", detail: algorithm };
      else {
        // D-PREMISES is computed on its own, at a build that may follow right behind the other checks of the claim.
        const key = `${event.session} ${claim.claim} ${claim.version} ${code === "D-PREMISES"}`;
        if (current.key !== key) current = { key, ...attempt(() => recompute(new DocumentView(state, event.session!, read), claim, code), () => ({ results: new Map<CheckCode, Outcome>(), complete: true })) };
        yield { seq: event.seq, what: "check", code, claim, ...compareCheck(event, current.results.get(code), current.complete) };
      }
    } else current.key = "";
    (documentState.on[event.type] as ((state: object, event: LedgerEvent) => void) | undefined)?.(state, event);
  }

  function compareFragments({ data }: LedgerEvent<"fragments.segmented">): Pick<Replayed, "result" | "detail"> {
    if (data.segmenter !== SEGMENTER) return { result: "other_algorithm", detail: data.segmenter };
    const level = access.get(data.snapshot);
    if (!level || !extracted.has(`${data.snapshot} ${data.text}`)) return { result: "different", detail: "the snapshot was never recorded, or the text was not taken from it" };
    const refs = state.texts.get(data.text)!;
    const [text, structure] = [read(refs.text), read(refs.structure)];
    if (text === undefined || structure === undefined) return { result: "open" };
    const again = segment(text, JSON.parse(structure) as TextStructure, level);
    return jcs(again.map(({ ...piece }) => piece)) === jcs(data.fragments.map(({ id: _, ...record }) => record)) ? { result: "same" } : { result: "different", detail: "the text gives other fragments" };
  }
}

/** A history from somebody else can lack anything, or hold nonsense. That is a finding and must not stop the reader; a disk that cannot be read is none. */
function attempt<T>(compute: () => T, otherwise: (detail: string) => T): T {
  try {
    return compute();
  } catch (error) {
    if ("syscall" in (error as Error)) throw error;
    return otherwise((error as Error).message);
  }
}
const broken = (detail: string): Pick<Replayed, "result" | "detail"> => ({ result: "different", detail });

function recompute(view: DocumentView, { claim, version }: ClaimRef, first: CheckCode) {
  const found = view.claims.get(claim)?.versions.find((known) => known.version === version);
  const results = new Map<CheckCode, Outcome>();
  if (!found) return { results, complete: true };
  if (first === "D-PREMISES") results.set(first, { ...premiseOutcome(labelClaims(view).get(claim)!.premises), flags: [] });
  else for (const result of checkClaim(view, found)) results.set(result.code, result);
  return { results, complete: found.content.evidence.every(({ fragment }) => view.fragment(fragment)?.chars !== undefined) };
}

/** `complete`: all texts are at hand. Without them D-NUM rests on the recorded numbers of the fragments. */
function compareCheck({ data }: LedgerEvent<"check.recorded">, again: Outcome | undefined, complete: boolean): Pick<Replayed, "result" | "detail"> {
  if (!again) return { result: "different", detail: "this claim has no such check" };
  if (again.reason === "text_unavailable") return { result: "open" };
  const reason = "reason" in data ? data.reason : undefined;
  if (again.verdict !== data.verdict || again.reason !== reason || jcs(again.flags) !== jcs(data.flags) || jcs([again.runs ?? [], again.numbers ?? []]) !== jcs([data.runs ?? [], data.numbers ?? []])) return { result: "different", detail: `now ${again.verdict}${again.reason ? ` (${again.reason})` : ""}` };
  return { result: complete || data.code !== "D-NUM" ? "same" : "open" };
}

function compareBuild(view: DocumentView, { session, data }: LedgerEvent<"document.built">, recorded: string | undefined): Pick<Replayed, "result" | "detail"> {
  if (jcs(data.algorithms) !== jcs(ALGORITHMS)) return { result: "other_algorithm", detail: data.algorithms["builder"] ?? "" };
  const model = documentModel(view);
  if (data.document !== view.document || session !== data.branch) return { result: "different", detail: "the build is not of this document and session" };
  if (data.policy !== view.policyHash || hashJson(view.policy) !== view.policyHash) return { result: "different", detail: "the policy is not the one that its hash names" };
  if (hashJson(model.ir) !== data.ir.sha256) return { result: "different", detail: "the document is not that of the ledger" };
  if (jcs(labelsOf(model.ir, model.statuses)) !== jcs(data.labels)) return { result: "different", detail: "labels" };
  const { files, report } = render(model);
  const again = new Map(files.map(({ path, text }) => [path, sha256(text)]));
  const wrong = data.files.filter(({ path, content }) => again.has(path) && again.get(path) !== content.sha256).map(({ path }) => path);
  if (wrong.length > 0) return { result: "different", detail: wrong.join(", ") };
  if (recorded === undefined) return { result: "open", detail: "the build report is not at hand" };
  const { files: listed, ...rest } = JSON.parse(recorded) as { files: { path: string; sha256: Sha256 }[] };
  if (jcs({ ...rest, files: [] }) !== jcs({ ...report, files: [] }) || jcs(listed.map(({ path, sha256 }) => [path, sha256])) !== jcs(data.files.map(({ path, content }) => [path, content.sha256]))) return { result: "different", detail: "build report" };
  const absent = data.files.filter(({ path }) => !again.has(path)).map(({ path }) => path);
  if (absent.length > 0) return { result: absent.every((path) => path === "review.tex" || path === "review-redacted.tex") ? "open" : "different", detail: absent.join(", ") };
  return files.length === data.files.length ? { result: "same" } : { result: "different", detail: "files are missing from the record" };
}
