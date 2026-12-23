// SPDX-License-Identifier: AGPL-3.0-only

// What a client sees of each event: named fields and nothing else, so what a new version of packages/schema adds stays
// inside until somebody shows it here. Texts and lists have a limit, and a cut is visible. Never cut are verdicts,
// reasons, outcomes and references; a view that is too large because of them is withheld.

import type { Actor, BlobRef, CheckTarget, EventType, LedgerEvent, RoleBinding } from "@keraia/schema";
import type { Affected, DisplayText, EventViews, LedgerFrame, WorkText } from "../contract/index.ts";
import { cursorOf } from "../ports/index.ts";
import type { FeedFacts } from "./facts.ts";
import { summaryOf } from "./summary.ts";
import { brief, briefList, shown, workText } from "./texts.ts";

/** Room of the one long text of a view. The rest of a frame needs less than the other 16 KiB. */
const TEXT_BYTES = 48 * 1024;
const LIST_BYTES = 24 * 1024;
const LINE_BYTES = 1024;
/** The contract allows this many characters in a path. */
const PATH_LENGTH = 1024;

type View<T extends keyof EventViews> = (event: LedgerEvent<T>, facts: Readonly<FeedFacts>) => EventViews[T];
/** A view that shows one text from a blob. `text` is missing if the blob is lost or damaged; the event is shown all the same. */
interface TextView<T extends keyof EventViews> {
  blob(event: LedgerEvent<T>): BlobRef;
  view(event: LedgerEvent<T>, text: string | undefined, facts: Readonly<FeedFacts>): EventViews[T];
}

/** `private`: the client learns that there was an event of this type, and nothing else. A type without an entry does not compile. */
type Entry<T extends EventType> = "private" | (T extends keyof EventViews ? View<T> | TextView<T> : never);

/** Stands where a text should be that cannot be read, so that nobody takes it for an empty one. */
const UNREADABLE = "\ufffd" as DisplayText;

/** The fields that are there, and no others. */
function pick<T extends object, K extends keyof T>(from: T, ...names: readonly K[]): Pick<T, K> {
  return Object.fromEntries(names.filter((name) => from[name] !== undefined).map((name) => [name, from[name]])) as Pick<T, K>;
}
/** The same for a union, where a field exists in some of its members only. */
type Fields<T> = T extends unknown ? keyof T : never;
type Among<T, K extends PropertyKey> = { [N in K]?: T extends unknown ? (N extends keyof T ? T[N] : never) : never };
const some = <T extends object, K extends Fields<T>>(from: T, ...names: readonly K[]): Among<T, K> => pick(from as Record<K, unknown>, ...names) as Among<T, K>;

const unreadable = (blob: BlobRef): WorkText => ({ channel: "work", verified: false, text: "" as DisplayText, marks: [], truncated: true, ...(blob.class !== "model_traffic" && { blob: blob.sha256 }) });
const work = (blob: BlobRef, text: string | undefined): WorkText => (text === undefined ? unreadable(blob) : workText(text, TEXT_BYTES, blob));

/** Paths as they are, as many as have room, and how many are missing. */
function paths(changes: readonly { path: string }[], omitted = 0): { changed: string[]; changesOmitted?: number } {
  const changed: string[] = [];
  let room = TEXT_BYTES;
  for (const { path } of changes) {
    room -= Buffer.byteLength(JSON.stringify(path)) + 1;
    if (room < 0) break;
    if (path.length <= PATH_LENGTH) changed.push(path);
  }
  const missing = omitted + changes.length - changed.length;
  return { changed, ...(missing > 0 && { changesOmitted: missing }) };
}

/** A path is an address, so a part of one is worse than none. */
function whole(path: string): string {
  if (path === "" || path.length > PATH_LENGTH) throw new RangeError("a path the contract cannot name");
  return path;
}

function placeOf({ data: { claim } }: LedgerEvent<"claim.revised" | "claim.retracted" | "claim.parked" | "claim.escalated">, { places }: Readonly<FeedFacts>) {
  const place = places.get(claim);
  if (!place) throw new Error("a claim that was never asserted");
  return place;
}

function bindingOf(binding: RoleBinding): EventViews["session.started"]["roles"]["auditor"] {
  switch (binding.method) {
    case "llm": return { method: binding.method, provider: brief(binding.provider), model: brief(binding.model), family: brief(binding.family), endpoint: binding.endpoint };
    case "minicheck": return { method: binding.method, model: brief(binding.model), revision: brief(binding.revision), weights: binding.weights };
    case "none": return { method: binding.method };
  }
}

function titleOf(csl: string | undefined): string | undefined {
  try {
    const { title } = JSON.parse(csl ?? "{}") as { title?: unknown };
    return typeof title === "string" && title.trim() !== "" ? title : undefined;
  } catch {
    return undefined;
  }
}

/** Entries of a bibliography are checked in a ledger of its own, which has no stream, and the contract has no name for them. */
function targetOf(target: CheckTarget): EventViews["check.recorded"]["target"] {
  if ("bibliography" in target) throw new Error("a target the contract does not know");
  return some(target, "claim", "version", "source", "snapshot", "document", "file") as EventViews["check.recorded"]["target"];
}

export const VIEWS: { readonly [T in EventType]: Entry<T> } = {
  "project.initialized": ({ data: { kind, name, format } }) => ({ kind, name: brief(name), format }),
  "config.recorded": ({ data: { hash } }) => ({ hash }),
  "policy.recorded": ({ data: { hash } }) => ({ hash }),
  "glossary.updated": ({ data: { added, removed } }) => ({ added: briefList(added, LIST_BYTES), removed: briefList(removed, LIST_BYTES) }),
  "document.created": ({ data: { document, title, language, plan } }) => ({ document, title: brief(title, 4 * LINE_BYTES), language: brief(language), plan }),
  "document.branch_selected": ({ data: { document, branch } }) => ({ document, branch }),
  "plan.recorded": ({ data: { plan, document, version, question } }) => ({ plan, document, version, question: brief(question, TEXT_BYTES) }),
  "plan.confirmed": ({ data: { plan, auto } }) => ({ plan, auto }),

  "session.started": ({ data: { document, continues, tools, roles, sandbox, autoConfirmPlan } }) => ({
    document,
    roles: { generator: bindingOf(roles.generator), ...(roles.colleague && { colleague: bindingOf(roles.colleague) }), extractor: bindingOf(roles.extractor), checker: bindingOf(roles.checker), auditor: bindingOf(roles.auditor) },
    sandbox: sandbox.active ? { active: true, kind: sandbox.kind, version: brief(sandbox.version) } : { active: false, kind: sandbox.kind },
    tools: briefList(tools.names, LIST_BYTES),
    ...(continues && { continues: { session: continues.session, seq: continues.seq } }),
    ...(autoConfirmPlan && { autoConfirmPlan }),
  }),
  "session.branched": ({ data }) => pick(data, "document", "parent", "from", "asked"),
  "session.paused": ({ data }) => pick(data, "reason", "escalation"),
  "session.resumed": ({ data: { cause } }) => ({ cause }),
  "session.ended": ({ data: { reason } }) => ({ reason }),
  "context.epoch_started": ({ data: { epoch, reason } }) => ({ epoch, reason }),

  "input.received": {
    blob: ({ data }) => data.text,
    view: ({ id, data: { mode, origin, asked } }, text) => ({ input: id, mode, origin, ...(asked && { asked }), ...(text === undefined ? { text: "" as DisplayText, truncated: true } : shown(text, TEXT_BYTES)) }),
  },
  "model.requested": ({ data: { call, attempt, role, model, family, inputs } }, facts) => ({
    call, attempt, role, model: brief(model), family: brief(family),
    ...(inputs && {
      inputs: inputs.map((hash) => {
        const input = facts.inputs.get(hash);
        if (!input) throw new Error("an input that was never received");
        return input;
      }),
    }),
  }),
  "model.responded": ({ data }) => ({
    ...pick(data, "call", "attempt", "outcome"),
    ...(data.outcome === "ok"
      ? { stop: data.stop, model: brief(data.model), family: brief(data.family), ...(data.familyDeclared && { familyDeclared: true }) }
      : { error: data.error }),
    ...(data.usage && { usage: pick(data.usage, "input", "output", "cacheRead", "cacheWrite") }),
  }),
  "assistant.visible": {
    blob: ({ data }) => data.text,
    view: ({ data: { call, text: blob } }, text, { cut }) => ({ call, content: work(blob, text), ...(cut.has(call) && { cut: true }) }),
  },

  "tool.called": {
    blob: ({ data }) => data.arguments,
    view: ({ data: { invocation, call, tool } }, args) => ({ invocation, call, tool: brief(tool), summary: workText(summaryOf(tool, args), LINE_BYTES) }),
  },
  "tool.completed": ({ data: { invocation, durationMs } }, { refs }) => ({ invocation, durationMs, refs: refs.get(invocation) ?? {} }),
  "tool.failed": ({ data }) => pick(data, "invocation", "reason", "durationMs"),
  "tool.denied": ({ data }) => pick(data, "invocation", "reason", "durationMs"),

  "exec.started": {
    blob: ({ data }) => data.command,
    // The folder of the work itself is recorded as an empty path, which the contract does not have.
    view: ({ data: { run, dir, invocation } }, command) => ({ run, command: command === undefined ? UNREADABLE : brief(command, TEXT_BYTES), dir: whole(dir || "."), ...(invocation && { invocation }) }),
  },
  "exec.completed": ({ data }) => ({
    ...pick(data, "run", "timedOut", "durationMs", "truncated", "exit", "stopped", "leftovers"),
    ...(data.signal !== undefined && { signal: brief(data.signal) }),
    ...paths(data.changed, data.changesOmitted),
  }),
  "workspace.written": ({ data: { path, by, blob } }) => ({ path: whole(path), by, blob: blob.sha256 }),
  "workspace.observed": ({ data }) => ({ ...pick(data, "at", "run"), ...paths(data.changes, data.changesOmitted) }),

  "search.performed": ({ data: { trace, query, registries, results } }) => ({
    trace, query: brief(query, 4 * LINE_BYTES), registries, found: results.map(({ registry, count }) => ({ registry, count })),
    undetermined: registries.filter((name) => !results.some(({ registry }) => registry === name)),
  }),
  "source.registered": {
    blob: ({ data }) => data.csl,
    view: ({ data: { source, via } }, csl) => ({ source, title: brief(titleOf(csl) ?? source, 4 * LINE_BYTES), via }),
  },
  "source.merged": ({ data: { from, into, reason } }) => ({ from, into, reason }),
  "snapshot.stored": ({ data }) => ({ snapshot: data.content.sha256, ...pick(data, "source", "readAs", "origin", "access", "bytes", "degraded") }),
  "snapshot.extracted": ({ data }) => ({ snapshot: data.snapshot, outcome: data.outcome, ...(data.outcome === "failed" ? { reason: data.reason } : pick(data, "unsandboxed")) }),
  "fragments.segmented": ({ data: { snapshot, fragments } }) => ({ snapshot, count: fragments.length }),
  "handle.issued": ({ data: { handle, target } }) => ({ handle, kind: target.kind }),
  "bibkey.assigned": ({ data: { source, key } }) => ({ source, key }),

  "claim.asserted": ({ data }) => pick(data, "claim", "version", "document", "section", "slot", "paragraph", "ord", "kind", "supersedes"),
  "claim.revised": (event, facts) => ({ ...pick(event.data, "claim", "version", "kind", "postAudit"), ...placeOf(event, facts) }),
  "claim.retracted": (event, facts) => ({ ...pick(event.data, "claim", "version", "reason"), ...placeOf(event, facts) }),
  "claim.parked": (event, facts) => ({ ...pick(event.data, "claim", "version", "attempts"), ...placeOf(event, facts) }),
  "claim.escalated": (event, facts) => ({ ...pick(event.data, "claim", "version", "escalation"), ...placeOf(event, facts) }),
  "check.recorded": ({ data }) => ({ check: data.check, target: targetOf(data.target), code: data.code, verdict: data.verdict, flags: data.flags, ...some(data, "reason", "issue", "score", "reinstated") }),

  // A probe is a planted error, and to see one during an audit would give it away.
  "probe.recorded": "private",
  "audit.started": ({ data: { audit, document, trigger, claims, probes } }) => ({ audit, document, trigger, total: claims.length + probes }),
  "audit.completed": ({ data: { audit, outcome, verdicts, probes, gap } }) => ({
    audit, outcome, verdicts: pick(verdicts, "pass", "fail", "inconclusive"), probes: pick(probes, "total", "caught", "low", "high"), gap: pick(gap, "checkerPassed", "auditorFailed"),
  }),

  "document.submitted": ({ data: { document, branch, ir } }) => ({ document, branch, documentHash: ir.sha256 }),
  "document.built": ({ data: { build, document, branch, profile, targets, ir } }) => ({ build, document, branch, profile, targets, documentHash: ir.sha256 }),
  "release.started": ({ data: { release, document } }) => ({ release, document }),
  "release.gated": ({ data: { release, document, build, outcome, obligations } }) => ({ release, document, build, outcome, obligations: obligations.length }),
  "release.sampled": ({ data: { release, population, claims } }) => ({ release, population: population.length, size: claims.length }),
  "release.signed": ({ data: { release, document, build, ir } }) => ({ release, document, build, documentHash: ir }),
  "bundle.exported": ({ data }) => ({ file: whole(data.file), ...pick(data, "sha256", "bytes", "format", "profile", "document", "release") }),

  "queue.item_created": ({ data }) => ({ ...pick(data, "item", "document", "priority", "kind", "source", "check"), ...(data.claim && { claim: pick(data.claim, "claim", "version") }) }),
  "human.decided": ({ data }) => ({
    decision: data.decision, ...some(data, "claim", "version", "item", "check", "source", "release", "plan", "files", "services"),
    ...("obligation" in data && { obligation: obligationOf(data.obligation) }),
    ...("destinations" in data && {
      roles: data.roles,
      destinations: data.destinations.map(({ entry, service, roles, sends }) => ({ entry: brief(entry), service: service === null ? null : brief(service), roles, sends })),
    }),
  }),
  "escalation.raised": {
    blob: ({ data }) => data.message,
    view: ({ data: { escalation, kind, message, claim } }, text) => ({ escalation, kind, message: work(message, text), ...(claim && { claim: pick(claim, "claim", "version") }) }),
  },
  "escalation.answered": ({ data }) => pick(data, "escalation", "option"),

  "ledger.lock_recovered": ({ data }) => pick(data, "pid", "startedAt"),
  "ledger.recovered": ({ data: { removedBytes, lost, unprovenEnd } }) => ({
    removedBytes, ...(lost && { lost: { from: lost.from, head: cursorOf(lost.head) } }), ...(unprovenEnd && { unprovenEnd: { head: unprovenEnd.head } }),
  }),

  // Only in the ledger of a bibliography check, which has no stream.
  "bibliography.recorded": "private",
};

function obligationOf(obligation: Extract<LedgerEvent<"human.decided">["data"], { decision: "acknowledge" }>["obligation"]): NonNullable<EventViews["human.decided"]["obligation"]> {
  const { claim, probes } = obligation;
  return { ...pick(obligation, "code", "source", "count", "flag", "check", "reason"), ...(claim && { claim: pick(claim, "claim", "version") }), ...(probes && { probes: pick(probes, "caught", "total") }) };
}

type Line = LedgerFrame["data"];

/** The blob whose text the view of this event shows. */
export function textOf(event: LedgerEvent): BlobRef | undefined {
  const entry = VIEWS[event.type] as Entry<"input.received">;
  return typeof entry === "object" ? entry.blob(event as LedgerEvent<"input.received">) : undefined;
}

export function viewOf(event: LedgerEvent, text: string | undefined, facts: Readonly<FeedFacts>, affected?: Affected): Line {
  const entry = VIEWS[event.type] as Entry<"input.received">;
  const shownAs = event as LedgerEvent<"input.received">;
  const data = entry === "private" ? { data: {}, withheld: true } : { data: typeof entry === "object" ? entry.view(shownAs, text, facts) : entry(shownAs, facts) };
  return { ...envelopeOf(event), ...data, ...(affected && { affected }) } as Line;
}

/** Type of an event whose view has failed. No event of packages/schema has this name. */
export const WITHHELD = "withheld.event";

/**
 * Stands for an event that has a view and could not be shown. The contract wants empty `data` then, and its schema wants
 * all fields of the view for every type that it lists. Only a type that it does not list satisfies both, and a client
 * does the same with either: it moves its cursor. `seq` and `id` lead to the event itself in `listLedgerEvents`.
 */
export const withheld = (event: LedgerEvent, affected?: Affected): Line => ({ ...envelopeOf(event), type: WITHHELD, data: {}, ...(affected && { affected }), withheld: true }) as Line;

const envelopeOf = ({ seq, id, ts, type, session, actor }: LedgerEvent) => ({ seq, id, ts, type, ...(session !== undefined && { session }), actor: actorOf(actor) });

function actorOf(actor: Actor): Line["actor"] {
  switch (actor.kind) {
    case "human": return { kind: actor.kind, username: brief(actor.username), ...(actor.display !== undefined && { display: brief(actor.display) }) };
    case "model": return { kind: actor.kind, role: actor.role, provider: brief(actor.provider), model: brief(actor.model), family: brief(actor.family) };
    case "tool": return { kind: actor.kind, name: brief(actor.name), version: brief(actor.version) };
    case "kernel": return { kind: actor.kind, version: brief(actor.version) };
  }
}
