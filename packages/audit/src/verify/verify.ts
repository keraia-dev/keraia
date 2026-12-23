// SPDX-License-Identifier: AGPL-3.0-only

// The check of a bundle (docs/bundle-format.md, section 9). It believes nothing that the bundle says about itself: what a
// file or a record states is made again with the code of the kernel that made it, and compared.

import { BUNDLE_FORMATS, BundleHead, type LedgerEvent, type Sha256, VERIFY_STEPS, type VerifyRefusal, type VerifyReport, type VerifyStep, check } from "@keraia/schema";
import { namedBlobs, readBlobs } from "../bundle/blobs.ts";
import { EVENTS_PATH, EXCLUDED_PATH, HEAD_PATH, blobPath } from "../bundle/files.ts";
import { headOf } from "../bundle/head.ts";
import { LIMITS, Pace } from "../bundle/limits.ts";
import { type ChainItem, fullEvents } from "../bundle/refs.ts";
import { KERNEL_VERSION, jcs } from "@keraia/kernel/core";
import { assuranceOf } from "./assurance.ts";
import { checkDraft } from "./builds.ts";
import { checkRecords, countsOf, readEvents } from "./chain.ts";
import { checkHistory, withOneTarget } from "./claims.ts";
import { Container, hashOfPath, isTooDeep } from "./container.ts";
import { checkDerived } from "./derived.ts";
import { Findings } from "./findings.ts";
import { checkBlobs, checkEnd, checkRedaction } from "./hiding.ts";
import { type CheckedFile, type OwnCopies, type RegistryPort, checkInput, checkOnline, takeCopies } from "./more.ts";
import { checkRegistries, entriesOf } from "./registries.ts";
import { checkRelease } from "./signature.ts";
import { checkStatistics } from "./statistics.ts";
import { checkLabel, checkTags } from "./tags.ts";
import { Texts } from "./texts.ts";

export interface VerifyOptions {
  /** 11.1: the file that a bibliography check was about. */
  readonly input?: CheckedFile;
  /** 11.2. Its presence is the consent to send identifiers and titles. */
  readonly online?: RegistryPort;
  /** 11.3: paths of files that the reader has. */
  readonly copies?: OwnCopies;
  readonly onProgress?: (step: VerifyStep, done: number, total: number) => void;
  readonly signal?: AbortSignal;
}

export const VERIFIER = { name: "keraia-kernel", version: KERNEL_VERSION };
export const refusal = (code: VerifyRefusal["error"]["code"], detail: string): VerifyRefusal => ({ format: "keraia/verify@1", verifier: VERIFIER, exit: 3, error: { code, detail } });

/**
 * Checks an archive or an unpacked folder. Never throws for what is in it, and writes nothing. Rejects only with the
 * reason of `signal`. A defect of its own is a refusal with `internal` and never a verdict.
 */
export async function verifyBundle(path: string, options: VerifyOptions = {}): Promise<VerifyReport | VerifyRefusal> {
  options.signal?.throwIfAborted();
  const findings = new Findings();
  let container: Container | undefined;
  try {
    container = new Container(path, findings);
    return await new Verification(container, findings, options).run();
  } catch (error) {
    options.signal?.throwIfAborted();
    const { message } = error as Error;
    // The system says what it could not do. Anything else is a mistake in this program.
    return container === undefined || "syscall" in (error as Error) ? refusal("unreadable", message) : refusal("internal", message);
  } finally {
    container?.close();
  }
}

const KNOWN = new Set(Object.values(BUNDLE_FORMATS));
const inData = (name: string): string => `data/${name}`;

class Verification {
  readonly #container: Container;
  readonly #findings: Findings;
  readonly #options: VerifyOptions;
  readonly #pace: Pace;
  readonly #texts: Texts;
  #report: Pick<VerifyReport, "head" | "hidden" | "recorded" | "ignoredCopies"> = { hidden: [] };

  constructor(container: Container, findings: Findings, options: VerifyOptions) {
    this.#container = container;
    this.#findings = findings;
    this.#options = options;
    this.#pace = new Pace(options.signal);
    this.#texts = new Texts(container);
  }

  async run(): Promise<VerifyReport | VerifyRefusal> {
    const container = this.#container;
    await container.list(this.#pace);
    const stated = this.#statedHead();
    const format = (stated as { format?: unknown } | undefined)?.format;
    if (typeof format === "string" && /^bundle@[1-9]\d*\.\d+$/.test(format) && !KNOWN.has(format)) return refusal("unsupported_version", `this is a bundle of the format ${format}, and this verifier knows ${[...KNOWN].join(" and ")}`);
    const last = await this.#checkFiles(stated);
    if (last) for (const step of VERIFY_STEPS.slice(VERIFY_STEPS.indexOf(last) + 1)) this.#findings.skip(step, "not_checked", "not_reached");
    this.#skipUnasked();
    return this.#answer();
  }

  /** The head as it stands there. It decides nothing but which parts there have to be, and is compared with the ledger later. */
  #statedHead(): unknown {
    const bytes = this.#container.first(inData(HEAD_PATH));
    if (!bytes) return undefined;
    if (isTooDeep(bytes)) { this.#findings.add("container", "limit_exceeded", { path: inData(HEAD_PATH), detail: "nested deeper than 100" }); return undefined; }
    try { return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); } catch { return undefined; }
  }

  #progress(step: VerifyStep) { return (done: number, total: number): void => this.#options.onProgress?.(step, done, total); }

  /** Returns the step that has failed and ends everything. */
  async #checkFiles(stated: unknown): Promise<VerifyStep | undefined> {
    const [container, findings] = [this.#container, this.#findings];
    // An archive that lies about its sizes is still read, but only to say its hash.
    const ledger = findings.hasFailed("container") ? undefined : container.first(inData(EVENTS_PATH));
    const early = new Findings();
    const items = ledger ? await readEvents(ledger, early, this.#pace, this.#progress("chain")) : [];
    // Which blobs a check will need, so that their bytes stay in memory while everything is read once.
    await container.readAll(new Set(["bag-info.txt", "bagit.txt", "manifest-sha256.txt", "tagmanifest-sha256.txt", ...[...readBlobs(items).keys()].map((hash) => inData(blobPath(hash)))]), this.#pace, this.#progress("container"));
    findings.take(early, "container");
    this.#checkSizes(items);
    if (findings.hasFailed("container")) return "container";

    checkTags(container, findings);
    if (findings.hasFailed("manifest")) return "manifest";

    findings.take(early, "chain");
    const head = this.#checkHead(items, stated);
    if (!head) return "chain";
    checkLabel(container, items, head, findings);
    if (findings.hasFailed("manifest")) return "manifest";
    this.#report = { ...this.#report, head };
    await this.#checkContent(items, head);
    return undefined;
  }

  /** A parser must not see more than a reader can bear. Blobs that nobody parses may be as large as they like. */
  #checkSizes(items: readonly ChainItem[]): void {
    for (const [hash, kind] of readBlobs(items)) {
      const path = inData(blobPath(hash));
      const found = this.#container.read.get(path);
      if (!found) continue;
      const limit = (detail: string) => this.#findings.add("container", "limit_exceeded", { path, detail });
      if (found.bytes > LIMITS.parsed) limit(`${found.bytes} bytes`);
      else if (kind !== "text" && isTooDeep(this.#container.content(path), kind === "answer")) limit("nested deeper than 100");
    }
  }

  /** 5.5. The list of promises is a constant and not part of the chain, so a difference there is one of a file. */
  #checkHead(items: readonly ChainItem[], stated: unknown): BundleHead | undefined {
    const findings = this.#findings;
    const path = inData(HEAD_PATH);
    const wrong = (detail: string) => { findings.add("chain", "wrong_head", { path, detail }); return undefined; };
    if (!check(BundleHead, stated).ok) return wrong("no head of a bundle");
    const claimed = stated as BundleHead;
    if (items.length > 0 && !findings.hasFailed("chain")) checkRecords(items, claimed.profile, findings);
    if (findings.hasFailed("chain")) return undefined;
    if (jcs(claimed) !== Buffer.from(this.#container.content(path)).toString()) return wrong("not the canonical form");
    const head = headOf(items, claimed.profile === "check-bib" ? claimed : { profile: claimed.profile, branch: claimed.document.branch, included: claimed.included, ...(claimed.profile === "release" && { release: claimed.release.id }) });
    if (!head) return wrong("the ledger has no such build, signature or bibliography");
    const { guarantees, ...rest } = head;
    const { guarantees: list, ...said } = claimed;
    if (jcs(rest) !== jcs(said)) return wrong(`not what the ledger gives: ${Object.keys(rest).filter((key) => jcs((rest as Record<string, unknown>)[key]) !== jcs((said as Record<string, unknown>)[key])).join(", ")}`);
    if (jcs(guarantees) !== jcs(list)) findings.add("derived", "file_differs", { path, detail: "not the list of promises and limits that belongs to this format" });
    return head;
  }

  async #checkContent(items: readonly ChainItem[], head: BundleHead): Promise<void> {
    const [findings, texts, pace, { input, online, copies, signal }] = [this.#findings, this.#texts, this.#pace, this.#options];
    const events = fullEvents(items);
    this.#report.recorded = countsOf(events);

    const counts = new Map(events.flatMap((event) => (event.type === "bibliography.recorded" ? [[event.data.bibliography as string, entriesOf(event, texts)?.length] as const] : [])));
    this.#report.hidden = await checkRedaction(items, head, (bibliography) => counts.get(bibliography), findings, pace);
    checkEnd(items, head, findings);
    const present = new Map([...this.#container.read].flatMap(([path, found]) => { const hash = hashOfPath(path); return hash ? [[hash, found] as const] : []; }));
    const absent = checkBlobs(items, head, present, this.#container.read.get(inData(EXCLUDED_PATH))?.sha256, findings);
    if (copies) this.#report.ignoredCopies = await takeCopies(events, new Set(namedBlobs(items).keys()), copies, texts, pace);
    await pace.step();

    await checkRegistries(events, texts, head.profile !== "check-bib" && head.included.work, findings, pace, this.#progress("registries"));
    if (head.profile !== "check-bib") await this.#checkDocument(withOneTarget(events, findings), head);
    // Last, because what keeps a file from being made is the finding of another step.
    await checkDerived(this.#container, items, head, texts, findings, pace, (step, done, total) => this.#options.onProgress?.(step, done, total));
    // A copy of the reader, or a file that could be made again from such copies, stands for the text that is not here.
    for (const { sha256, ...blob } of absent) {
      if (texts.own.has(sha256) || (copies && texts.repeated.has(sha256))) continue;
      const [source] = "sources" in blob ? blob.sources : [];
      findings.add("blobs", "text_not_included", { path: inData(blobPath(sha256)), ...(source && { source }), detail: "this text may not be passed on, so only its hash is here" });
    }
    if (input && head.profile === "check-bib") checkInput(events, head, input, texts, findings);
    if (online) await checkOnline(events, texts, online, findings, { signal, onProgress: this.#progress("online") });
  }

  async #checkDocument(events: readonly LedgerEvent[], head: Exclude<BundleHead, { profile: "check-bib" }>): Promise<void> {
    const [findings, texts, pace] = [this.#findings, this.#texts, this.#pace];
    const state = await checkHistory(events, texts, findings, pace, this.#progress("claims"));
    if (head.profile === "draft") checkDraft(state, events, head, texts, findings);
    checkStatistics(events, findings);
    if (head.profile === "release") await checkRelease(events, head, texts, findings, pace);
  }

  /** Steps that have nothing to do with this bundle, or that nobody has asked for. */
  #skipUnasked(): void {
    const profile = this.#report.head?.profile;
    const skip = (...steps: VerifyStep[]) => { for (const step of steps) this.#findings.skip(step, "not_applicable"); };
    if (profile === "check-bib") skip("claims", "labels", "document", "release", "statistics");
    if (profile === "draft") skip("release");
    if (!this.#options.input || (profile && profile !== "check-bib")) skip("input");
    if (!this.#options.online) skip("online");
  }

  #answer(): VerifyReport {
    const { head, hidden, recorded, ignoredCopies } = this.#report;
    const { steps, findings, omitted } = this.#findings.report;
    const { archive, read } = this.#container;
    const digest: Sha256 | undefined = read.get("tagmanifest-sha256.txt")?.sha256;
    const outcomes = steps.map(({ outcome }) => outcome);
    return {
      format: "keraia/verify@1", verifier: VERIFIER, exit: outcomes.includes("failed") ? 1 : outcomes.includes("consistency_only") || outcomes.includes("not_checked") ? 2 : 0,
      ...(digest && { digest }), ...(archive && { archive }), ...(head && { head }), steps, findings, omitted, hidden, ...(recorded && { recorded }), ...(ignoredCopies && { ignoredCopies }),
      assurance: head ? assuranceOf(head, steps) : [], limits: head ? head.guarantees.entries.flatMap(({ id, kind }) => (kind === "non_claim" ? [id] : [])) : [],
    };
  }
}
