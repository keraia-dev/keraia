// SPDX-License-Identifier: AGPL-3.0-only

// At least one valid payload per event type, written out in full: tests mutate them, readers copy them.

import type { BlobRef, EventData, EventType, LedgerEvent, Policy, RecordedConfig, RegistryResponse, Sha256 } from "../src/index.ts";

export const hash = (digit: string): Sha256 => `sha256:${digit.repeat(64)}`;
export const ulid = (n: number): string => `01JE${String(n).padStart(22, "0")}`;

const WORK = "doi:10.18653/v1/2020.emnlp-main.550";
const AT = "2026-12-03T10:15:02.113Z";
const pub: BlobRef = { sha256: hash("a"), class: "public" };
const chat: BlobRef = { sha256: hash("b"), class: "chat" };
const work: BlobRef = { sha256: hash("c"), class: "work" };
const text: BlobRef = { sha256: hash("d"), class: "source_text", sources: [WORK] };
const traffic: BlobRef = { sha256: hash("e"), class: "model_traffic", sources: [WORK] };

const answered: RegistryResponse = {
  registry: "openalex",
  fetch: {
    method: "GET", url: "https://api.openalex.org/works?search=dense+retrieval", accept: "application/json", at: AT, redirects: [], cached: false,
    outcome: "ok", status: 200, contentType: "application/json", sha256: hash("a"), bytes: 1200, body: pub,
  },
};
const silent: RegistryResponse = {
  registry: "crossref",
  fetch: { method: "GET", url: "https://api.crossref.org/works/10.18653", at: AT, redirects: [{ status: 302, url: "https://api.crossref.org/v1/works" }], cached: false, outcome: "undetermined", reason: "rate_limited", status: 429 },
};

const config: RecordedConfig = {
  project: { name: "rag-review", language: "en" },
  models: { gen: { provider: "anthropic", model: "model-x", family: "anthropic/claude", endpoint: "remote", capabilities: { tools: true, context_window: 200000 }, price: { input: "3.00", output: "15.00" } } },
  roles: { generator: "gen", extractor: "gen", checker: "minicheck", auditor: "none" },
  sources: { registries: ["openalex", "arxiv"], contact: false, library: ["library/", "external"], zotero: { enabled: false } },
  tools: { shell: true, workspace: true, web_read: true, web_search: false },
  web: { search: "none", confirm_queries: false },
  human: { display_name: "" },
};

const policy: Policy = {
  schema: "keraia/policy@1",
  support: { allow_abstract_support: false, max_attempts_per_line: 3, same_family_auditor: "allow_marked", minicheck: { pass_at: "0.65", fail_at: "0.35" } },
  probes: { min: 10, fraction: "0.10", min_catch_rate: "0.80" },
  human: { sample_size: 30, sign_plan: false },
  release: { max_quote_chars: 300, max_quoted_chars_per_source: 2000, full_snapshot_licenses: ["CC-BY-4.0"] },
  numbers: { glossary: ["GPT-4"] },
};

const claimContent = {
  kind: "paraphrase" as const,
  cm: 'Dense retrieval outperforms BM25 by 9 to 19 points [[e:k3f9m "largely by 9%-19%"]].',
  ir: [{ t: "text" as const, s: "Dense retrieval outperforms BM25 by 9 to 19 points " }, { t: "cite" as const, evidence: ulid(41) }, { t: "text" as const, s: "." }],
  evidence: [{ id: ulid(41), fragment: ulid(31), anchor: { exact: "largely by 9%-19%" }, span: { start: 120, end: 137 }, quote: "largely by 9%-19%", relation: "supportedBy" as const }],
  line: hash("7"),
};
const ref = { claim: ulid(40), version: 1 };
const llm = { method: "llm" as const, provider: "anthropic", model: "model-x", family: "anthropic/claude", endpoint: "remote" as const };
const gpt = { method: "llm" as const, provider: "codex-cli", model: "gpt-x", family: "openai/gpt", endpoint: "remote" as const };

export const SAMPLES: { [K in EventType]: EventData<K>[] } = {
  "project.initialized": [{ kind: "project", name: "rag-review", format: "keraia/ledger@1" }],
  "config.recorded": [{ config, hash: hash("1") }, { config: { ...config, roles: { ...config.roles, colleague: "gen" } }, hash: hash("1") }],
  "policy.recorded": [{ policy, hash: hash("2") }],
  "glossary.updated": [{ added: ["ResNet-50"], removed: [] }],
  "document.created": [{ document: "related-work", title: "Related work", language: "en", plan: ulid(1) }],
  "document.branch_selected": [{ document: "related-work", branch: ulid(2) }],
  "plan.recorded": [{
    plan: ulid(1), document: "related-work", version: 1, question: "How do retrieval methods reduce hallucination?",
    scope: { registries: ["openalex", "arxiv"], yearFrom: 2019, include: ["peer reviewed"], exclude: [] }, outline: [{ section: "dense-retrieval", title: "Dense retrieval" }],
  }],
  "plan.confirmed": [{ plan: ulid(1), auto: false }],
  "session.started": [{
    document: "related-work", continues: { session: ulid(3), seq: 12 }, config: hash("1"), policy: hash("2"), prompts: { generator: pub }, tools: { names: ["search", "read"], schemas: pub }, plugins: [],
    roles: { generator: llm, extractor: llm, checker: { method: "minicheck", model: "minicheck-roberta-large", revision: "abc123", weights: hash("9") }, auditor: { method: "none" } },
    algorithms: { "D-NUM": "D-NUM@1", label: "label@1" }, sandbox: { active: true, kind: "sandbox-exec", version: "27.0" },
  }, {
    document: "related-work", config: hash("1"), policy: hash("2"), prompts: { colleague: pub, extractor: pub }, tools: { names: ["search", "read", "find"], schemas: pub }, plugins: [],
    roles: { generator: { method: "none" }, colleague: gpt, extractor: llm, checker: { method: "none" }, auditor: { method: "none" } },
    algorithms: { label: "label@1" }, sandbox: { active: false, kind: "none" },
  }],
  "session.branched": [{ document: "related-work", parent: ulid(3), from: 12 }, { document: "related-work", parent: ulid(3), from: 39, asked: ulid(6) }],
  "session.paused": [{ reason: "escalation", escalation: ulid(4) }, { reason: "restart" }, { reason: "context_too_small" }, { reason: "output_truncated" }],
  "session.resumed": [{ cause: "escalation_answered" }],
  "session.ended": [{ reason: "completed", counts: { events: 120, claims: 9, checks: { pass: 30, fail: 2, inconclusive: 4 } } }],
  "context.epoch_started": [{ epoch: 1, reason: "size", digest: traffic }],
  "input.received": [{ text: chat, mode: "queue", origin: "user" }, { text: traffic, mode: "queue", origin: "agent", asked: ulid(6) }],
  "model.requested": [{ call: ulid(5), attempt: 1, role: "generator", provider: "anthropic", model: "model-x", family: "anthropic/claude", params: traffic, epoch: 0, inputs: [hash("7"), hash("8")] }],
  "model.responded": [
    { call: ulid(5), attempt: 1, outcome: "ok", stop: "tool_use", model: "model-x", family: "anthropic/claude", responseId: "msg_1", raw: traffic, usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0 } },
    { call: ulid(5), attempt: 2, outcome: "error", error: "rate_limited", status: 429 },
    { call: ulid(5), attempt: 3, outcome: "ok", stop: "end", model: "gpt-x", family: "openai/gpt", raw: traffic, unasked: 1 },
    { call: ulid(5), attempt: 4, outcome: "error", error: "malformed_output", raw: traffic, unasked: 2 },
  ],
  "assistant.visible": [{ call: ulid(5), text: chat, markup: chat, unbound: { numbers: 1, citations: 0, quotes: 0 } }],
  "tool.called": [{ invocation: ulid(6), call: ulid(5), toolCallId: "toolu_1", tool: "read", arguments: traffic }],
  "tool.completed": [{ invocation: ulid(6), output: traffic, content: traffic, durationMs: 1200 }],
  "tool.failed": [{ invocation: ulid(6), reason: "interrupted" }],
  "tool.denied": [{ invocation: ulid(6), reason: "unknown_handle", content: traffic }],
  "exec.started": [{ run: ulid(7), invocation: ulid(6), command: work, dir: ".", sandbox: { kind: "bwrap", version: "0.11.0", profile: hash("3") }, env: hash("4"), before: work, timeoutMs: 120000, memoryLimited: true }],
  "exec.completed": [{ run: ulid(7), after: work, changed: [{ path: "notes.md", before: null, after: work }, { path: "old.md", before: work, after: null }], exit: 0, timedOut: false, durationMs: 90, stdout: work, stderr: work, truncated: false },
    { run: ulid(7), after: work, changed: [], signal: "SIGKILL", stopped: "memory", timedOut: false, durationMs: 90, stdout: work, stderr: work, truncated: true, dropped: 4096, leftovers: 2, changesOmitted: 12 }],
  "workspace.written": [{ path: "notes.md", before: null, blob: work, by: "ws_write" }],
  "workspace.observed": [{ manifest: work, changes: [{ path: "notes.md", before: work, after: work }], at: "before_exec" },
    { manifest: work, changes: [{ path: "p.pdf", before: null, after: work }], changesOmitted: 41000, at: "recovery", run: ulid(7) }],
  "search.performed": [{ trace: ulid(20), query: "dense passage retrieval", registries: ["openalex", "crossref"], filters: { year_from: "2019" }, results: [{ registry: "openalex", count: 214, ids: [WORK] }], responses: [answered, silent] }],
  "source.registered": [{ source: WORK, aliases: ["arxiv:2004.04906"], csl: pub, cslOrigin: "doi-negotiation", versions: { published: WORK, preprints: ["arxiv:2004.04906"] }, via: "registry", responses: [answered] }],
  "source.merged": [{ from: "arxiv:2004.04906", into: WORK, reason: "published_version", responses: [answered] }],
  "snapshot.stored": [{
    content: text, source: WORK, readAs: WORK, readVersion: "published", origin: "oa:acl", url: "https://aclanthology.org/2020.emnlp-main.550.pdf", fetchedAt: AT, contentType: "application/pdf", bytes: 500000,
    access: "full_text", license: { spdx: "CC-BY-4.0", via: "acl" }, redistributable: true, attempts: [{ origin: "oa:acl", fetch: answered.fetch }],
  }],
  "snapshot.extracted": [
    { snapshot: hash("d"), outcome: "ok", text, structure: text, extractor: { name: "pdfium", version: "0.4.0", params: hash("6") }, hidden: { elements: 0, chars: 0 } },
    { snapshot: hash("d"), outcome: "failed", reason: "timeout" },
    { snapshot: hash("d"), outcome: "failed", reason: "out_of_memory", extractor: { name: "pdfium", version: "0.4.0", params: hash("6") } },
  ],
  "fragments.segmented": [{
    snapshot: hash("d"), text: hash("8"), segmenter: "segment@1", selectors: text,
    fragments: [{ id: ulid(31), start: 0, end: 812, exactHash: hash("f"), numbers: [["9", "percent"], ["2020", null]], page: 1, section: { label: "Abstract", kind: "abstract" }, flags: ["secondary_citation"] }],
  }],
  "handle.issued": [
    { handle: "s:7hq2w", document: "related-work", target: { kind: "work", id: WORK } },
    { handle: "s:8hq2w", target: { kind: "web", id: "url:https://example.org/", url: "https://example.org/", via: "user_message" } },
    { handle: "e:k3f9m", document: "related-work", target: { kind: "fragment", fragment: ulid(31), snapshot: hash("d") } },
    { handle: "q:7hq2w", document: "related-work", target: { kind: "search", trace: ulid(20) } },
    { handle: "c:ab12c", document: "related-work", target: { kind: "claim", claim: ulid(40) } },
  ],
  "bibkey.assigned": [{ source: WORK, key: "karpukhin2020dense" }],
  "claim.asserted": [
    { ...ref, version: 1, document: "related-work", section: "dense-retrieval", slot: "body", paragraph: 0, ord: 0, ...claimContent },
    { claim: ulid(42), version: 1, document: "related-work", section: "dense-retrieval", slot: "body", paragraph: 0, ord: 1, kind: "absence", cm: "{n q:7hq2w} chemistry exams", ir: [{ t: "absence", traces: [ulid(20)], topic: "chemistry exams" }], evidence: [], traces: [ulid(20)], line: hash("7") },
    {
      claim: ulid(43), version: 1, document: "related-work", section: "dense-retrieval", slot: "body", paragraph: 0, ord: 2, kind: "paraphrase", cm: 'It gains [[e:k3f9m = "9%" in "largely by 9%-19%"]].',
      ir: [{ t: "text", s: "It gains " }, { t: "value", evidence: ulid(44) }, { t: "text", s: "." }],
      evidence: [{ id: ulid(44), fragment: ulid(31), anchor: { exact: "9%" }, within: { exact: "largely by 9%-19%" }, span: { start: 11, end: 13 }, quote: "9%", relation: "value" }], line: hash("7"),
    },
  ],
  "claim.revised": [{ claim: ulid(40), ...claimContent, version: 2, postAudit: false }],
  "claim.retracted": [{ ...ref, reason: "section_replaced" }],
  "claim.parked": [{ ...ref, attempts: 3 }],
  "claim.escalated": [{ ...ref, escalation: ulid(4) }],
  "check.recorded": [
    { check: ulid(50), target: ref, code: "D-NUM", algorithm: "D-NUM@1", inputs: [], flags: [], verdict: "fail", reason: "number_missing" },
    { check: ulid(51), target: { source: WORK }, code: "D-RETRACT", algorithm: "D-RETRACT@1", inputs: [], responses: [answered, silent], flags: ["correction"], verdict: "pass" },
    { check: ulid(52), target: ref, code: "M-SUPPORT-AUDIT", algorithm: "audit@1", inputs: [traffic], flags: [], method: { call: ulid(5), prompt: hash("a"), params: hash("b") }, score: "0.8612", issue: "scope", verdict: "fail", reason: "partially_supported" },
    { check: ulid(53), target: { bibliography: ulid(60), entry: 3 }, code: "D-ID", algorithm: "D-ID@1", inputs: [pub], responses: [answered], flags: [], resolved: WORK, verdict: "pass" },
  ],
  "probe.recorded": [
    { probe: ulid(70), audit: ulid(71), kind: "number_swap", of: ref, statement: "by 10 to 19 points", fragments: [ulid(31)], verdict: "fail", issue: "number", call: ulid(5) },
    { probe: ulid(74), audit: ulid(71), kind: "context", control: true, of: ref, statement: "Dense retrieval gains 9 to 19 points.", fragments: [ulid(31)], verdict: "pass", issue: "none", call: ulid(5) },
  ],
  "audit.started": [{ audit: ulid(71), document: "related-work", trigger: "submit", seed: hash("0"), auditor: llm, prompt: hash("a"), claims: [ref], probes: 10 }],
  "audit.completed": [{ audit: ulid(71), outcome: "completed", verdicts: { pass: 1, fail: 0, inconclusive: 0 }, probes: { total: 10, caught: 9, low: "0.5550", high: "0.9975" }, controls: { total: 6, failed: 1 }, gap: { checkerPassed: 1, auditorFailed: 0 } }],
  "document.submitted": [{ document: "related-work", branch: ulid(2), ir: pub, note: chat }],
  "document.built": [{
    build: ulid(72), document: "related-work", branch: ulid(2), profile: "draft", targets: ["review", "clean"], ir: pub, report: pub, files: [{ path: "sections/dense-retrieval.tex", content: pub }],
    labels: [{ ...ref, label: "verified", by: "M", flags: ["secondary_citation"] }], policy: hash("2"), algorithms: { builder: "latex@1" },
  }],
  "release.started": [{ release: ulid(73), document: "related-work" }],
  "release.gated": [{ release: ulid(73), document: "related-work", ir: hash("a"), build: ulid(72), outcome: "blocked", obligations: [{ code: "unverified_claim", claim: ref }, { code: "weak_auditor", probes: { caught: 7, total: 10 } }, { code: "flag_unresolved", claim: ref, flag: "concern" }, { code: "check_inconclusive", source: WORK, check: "D-RETRACT", reason: "offline" }] }],
  "release.sampled": [{ release: ulid(73), seed: hash("0"), population: [ref, { claim: ulid(42), version: 1 }], claims: [ref] }],
  "release.signed": [{
    release: ulid(73), document: "related-work", ir: hash("a"), build: ulid(72),
    statement: {
      authorial: [ref],
      acceptedUnverified: [{ claim: ulid(43), version: 1 }],
      signed: [{ claim: ulid(44), version: 1, decision: hash("4") }],
      signedAgainstAuditor: [{ claim: ulid(45), version: 3, decision: hash("5"), against: ulid(51), reason: "The table on page 4 gives this number." }],
      overrides: [hash("9")],
      acknowledged: [{ obligation: { code: "weak_auditor", probes: { caught: 7, total: 10 } }, decision: hash("6") }],
      rejected: [{ claim: ulid(46), version: 1, label: "rejected", by: "D", reason: "number_missing", flags: [] }],
      retracted: [{ claim: ulid(47), version: 2, decision: hash("7") }],
      webSources: [{ source: "url:https://example.org/", url: "https://example.org/", fetchedAt: AT }],
      glossaryTerms: [{ term: "GPT-4", claims: [ref, { claim: ulid(44), version: 1 }] }],
      signedPlan: hash("8"),
    },
  }],
  "bundle.exported": [{ file: "related-work-a1b2c3.keraia-bundle.zip", sha256: hash("a"), bytes: 1000, format: "bundle@1.0", profile: "release", document: "related-work", release: ulid(73), head: { seq: 99, hash: hash("b") }, included: { chat: false, modelTraffic: false, work: false } }],
  "queue.item_created": [{ item: ulid(75), document: "related-work", priority: 3, kind: "inconclusive", claim: ref, check: ulid(50) }],
  "human.decided": [
    { decision: "sign", ...ref, on: hash("a"), item: ulid(75), comment: chat },
    { decision: "sign", ...ref, on: hash("a"), against: ulid(51), reason: "The table on page 4 gives this number." },
    { decision: "reject", ...ref, on: hash("a"), replaces: hash("b") },
    { decision: "override", ...ref, on: hash("a"), check: "D-RETRACT", source: WORK, observed: { verdict: "fail", reason: "retracted" }, reason: "The retraction is the subject of the sentence." },
    { decision: "sign_plan", plan: ulid(1) },
    { decision: "acknowledge", release: ulid(73), obligation: { code: "weak_auditor", probes: { caught: 7, total: 10 } }, reason: "Reviewed every paraphrase by hand." },
    { decision: "consent_online", files: 12, services: ["openalex", "crossref"] },
    { decision: "choose_models", config: hash("9"), roles: ["auditor"], destinations: [{ entry: "google", service: "google", roles: ["auditor"], sends: ["sentences"] }, { entry: "own", service: null, roles: ["generator"], sends: ["conversation", "draft"] }] },
  ],
  "escalation.raised": [{ escalation: ulid(4), kind: "decision", message: chat, options: [chat], claim: ref }],
  "escalation.answered": [{ escalation: ulid(4), answer: chat, option: 0 }],
  "ledger.lock_recovered": [{ pid: 4242, startedAt: AT }],
  "ledger.recovered": [{ removedBytes: 17, removedSha256: hash("a") }, { removedBytes: 0, removedSha256: hash("b"), lost: { from: 40, head: { seq: 57, hash: hash("c") } } }, { removedBytes: 0, removedSha256: hash("b"), unprovenEnd: { head: "missing" } }],
  "bibliography.recorded": [{ bibliography: ulid(60), file: hash("a"), format: "bib", parser: "bibtex@1", entries: pub, count: 4 }],
};

/** Written out here, not taken from the schema: which events belong to no document is part of the contract. */
const OF_PROJECT = ["project.initialized", "config.recorded", "policy.recorded", "glossary.updated", "bibliography.recorded", "ledger.lock_recovered", "ledger.recovered"];

export const envelope = (type: EventType, data: unknown): LedgerEvent => ({
  v: 1, seq: 42, id: ulid(100), ts: AT, type, doc: OF_PROJECT.includes(type) ? null : "0".repeat(32), session: ulid(3), actor: { kind: "kernel", version: "0.1.0" }, data, prev: hash("0"), hash: hash("1"),
}) as LedgerEvent;
