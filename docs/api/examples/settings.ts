// SPDX-License-Identifier: Apache-2.0

// The choice of models as the mock knows it. The recorded examples are made with the same code, so the two cannot
// differ. It shows the contract and is no model for the server: the catalogue has eight invented or shortened entries,
// nothing is looked up on this computer, and no file is written.

import { createHash } from "node:crypto";

export const ROLES = ["generator", "colleague", "extractor", "checker", "auditor"] as const;
export type Role = (typeof ROLES)[number];
/** The writer, and the colleague it may ask. */
const callsTools = (role: Role): boolean => role === "generator" || role === "colleague";
export interface Entry { service?: string; provider: string; model: string; host?: string; address?: string; keyVariable?: string; capabilities?: string }
/** `undefined` for a role: keraia.toml does not mention it. */
export interface Setup { entries: Record<string, Entry>; roles: Partial<Record<Role, string>> }
export interface Refused { status: number; code: string; message: string; details: any }

const sorted = (value: any): any =>
  Array.isArray(value) ? value.map(sorted) : value !== null && typeof value === "object" ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, sorted(value[key])])) : value;
const hash = (value: any): string => `sha256:${createHash("sha256").update(JSON.stringify(sorted(value))).digest("hex")}`;
const clean = (value: any): any => JSON.parse(JSON.stringify(value));

// ---- the catalogue

const DATE = "2026-12-23";
const price = (input: string, output: string) => ({ input, output, currency: "USD", source: "https://example.org/prices", date: DATE });
const yes = { fit: "yes" };
const not = (fit: "weak" | "no", reason: string) => ({ fit, reason });
const everywhere = (fit: any) => ({ generator: fit, colleague: fit, extractor: fit, checker: fit, auditor: fit });
const model = (name: string, family: string, more: any = {}) => ({
  model: name, name, family, known: true, contextWindow: 200_000, maxOutput: 32_000, tools: true, structuredOutput: "schema", price: null, fits: everywhere(yes), ...more,
});
const terms = (plan: string, training: string, humanReview: string, note: string, source = "https://example.org/terms") => ({ plan, training, humanReview, note, source, date: DATE });
/** Protocol by service. The catalogue may know several for one; the server takes the one that fits the model. */
const PROTOCOLS: Record<string, string> = { "claude-agent": "claude-cli", codex: "codex-cli", anthropic: "anthropic", google: "gemini" };
const service = (id: string, name: string, connection: string, more: any) => ({
  service: id, name, connection, state: "key_missing", setUp: {}, pays: "per_token", passesOn: false, address: "fixed",
  checked: { how: "documentation", date: DATE, sources: ["https://example.org/docs"] }, terms: [], modelsFrom: "catalogue", models: [], ...more,
});

export const SERVICES: any[] = [
  service("claude-agent", "Claude Agent", "agent", {
    state: "not_checked", pays: "unknown", setUp: { page: "https://code.claude.com/docs", command: "claude auth login" },
    terms: [terms("any", "unknown", "unknown", "Depends on the account the client is signed in with. Example text.")],
    models: [model("claude-opus-5-6", "anthropic/claude"), model("claude-haiku-5-5", "anthropic/claude")],
  }),
  service("codex", "Codex", "agent", {
    state: "not_checked", pays: "unknown", setUp: { page: "https://learn.chatgpt.com/docs", command: "codex login" },
    terms: [terms("any", "unknown", "unknown", "Depends on the account the client is signed in with. Example text.")],
    models: [model("example-codex-1", "openai/gpt")],
  }),
  service("google", "Google", "api_key", {
    host: "generativelanguage.googleapis.com", state: "ready", setUp: { keyVariable: "GEMINI_API_KEY", page: "https://aistudio.google.com/apikey" },
    terms: [
      terms("free", "yes", "yes", "On unpaid use people may read what you send. In the EEA, Switzerland and the UK only paid use is allowed.", "https://aistudio.google.com/docs/terms"),
      terms("paid", "unknown", "unknown", "Not looked up for this example.", "https://aistudio.google.com/docs/terms"),
    ],
    models: [model("gemini-helium", "google/gemini", { contextWindow: 1_000_000, price: price("1.50", "7.50") })],
  }),
  service("anthropic", "Anthropic", "api_key", {
    host: "api.anthropic.com", setUp: { keyVariable: "ANTHROPIC_API_KEY", page: "https://platform.claude.com/settings/keys" },
    models: [model("claude-opus-5-6", "anthropic/claude", { price: price("5.00", "25.00") })],
  }),
  service("openrouter", "OpenRouter", "api_key", {
    host: "openrouter.ai", passesOn: true, setUp: { keyVariable: "OPENROUTER_API_KEY", page: "https://openrouter.ai/keys" },
    terms: [terms("any", "unknown", "unknown", "Passes the text on to the provider of the model, which has terms of its own. Example text.")],
    models: [model("example/beta-large", "example/beta", { price: price("0.40", "1.20") })],
  }),
  service("azure", "Azure", "api_key", { state: "address_missing", address: "required", setUp: { keyVariable: "AZURE_API_KEY" }, models: [model("example-azure-1", "openai/gpt")] }),
  service("ollama", "Ollama", "local", {
    host: "127.0.0.1:11434", state: "ready", address: "optional", pays: "nothing", modelsFrom: "service", setUp: { page: "https://ollama.com/download" },
    models: [
      model("example-small:8b", "example/gamma", { runsOn: "this_computer", contextWindow: 32_000, maxOutput: 4_096, tools: false, structuredOutput: "none", fits: { generator: not("no", "no_tools"), extractor: not("weak", "small_context"), checker: not("weak", "no_structured_output"), auditor: not("weak", "no_structured_output") } }),
      model("example-new:30b", "unknown", { known: false, runsOn: "this_computer", contextWindow: 32_000, maxOutput: 4_096, tools: false, structuredOutput: "none", fits: everywhere(not("weak", "unknown_model")) }),
      model("example-large:120b-cloud", "example/gamma", { runsOn: "elsewhere" }),
    ],
  }),
  service("lm-studio", "LM Studio", "local", { host: "127.0.0.1:1234", state: "not_running", address: "optional", pays: "nothing", modelsFrom: "service", setUp: { page: "https://lmstudio.ai/download" } }),
];

/** What the two agents say when they are asked. */
export function ask(services: any[], id: string, at: string): any {
  const found = services.find((one) => one.service === id);
  if (!found) return undefined;
  if (found.connection === "agent") Object.assign(found, id === "codex" ? { state: "signed_out" } : { state: "ready", pays: "plan" });
  if (["ready", "signed_out"].includes(found.state)) found.askedAt = at;
  return structuredClone(found);
}
export const list = (services: any[], setup: Setup): any => {
  const auditor = familyOf(services, setup.entries[setup.roles.auditor ?? ""]);
  const isAdvised = auditor === undefined && familyOf(services, setup.entries[setup.roles.generator ?? ""]) !== "google/gemini";
  return {
    services: structuredClone(services),
    suggestions: isAdvised ? [{ role: "auditor", service: "google", model: "gemini-helium", message: "The default auditor. It is of another family than the model that writes." }] : [],
  };
};

// ---- the two setups of the mock

/** The settings of the recorded story. The generator has an address that the catalogue does not know. */
export const STORY: Setup = {
  entries: {
    main: { provider: "faux", model: "example-generator-1", address: "https://models.example.net/v1", host: "models.example.net", keyVariable: "MAIN_API_KEY" },
    // From before a new choice of Google was given its own protocol. An entry is never changed, and the recorded session rests on this one.
    google: { service: "google", provider: "openai-chat", model: "gemini-helium" },
  },
  roles: { generator: "main", extractor: "main", checker: "main", auditor: "google" },
};
export const NEVER_SET: Setup = { entries: {}, roles: {} };
/** A server hashes the bytes of the file. The mock has no file. */
export const revisionOf = (setup: Setup): string => hash(setup);

// ---- what a setup means

const OWN_FAMILIES: Record<string, string> = { "example-generator-1": "example/alpha" };
const serviceOf = (services: any[], entry: Entry | undefined): any => services.find((one) => one.service === entry?.service);
const modelOf = (services: any[], entry: Entry | undefined): any => serviceOf(services, entry)?.models.find((one: any) => one.model === entry?.model);
function familyOf(services: any[], entry: Entry | undefined): string | undefined {
  return entry && (modelOf(services, entry)?.family ?? OWN_FAMILIES[entry.model] ?? "unknown");
}
const isLoopback = (host: string): boolean => /^(localhost|127(\.\d+){3}|\[::1\])(:\d+)?$/.test(host);

function view(services: any[], name: string, entry: Entry, { roles }: Setup): any {
  const known = serviceOf(services, entry);
  const host = entry.host ?? known?.host;
  const isLocal = host !== undefined && isLoopback(host) && modelOf(services, entry)?.runsOn !== "elsewhere";
  return clean({
    entry: name, service: known?.service, name: known?.name, connection: known?.connection ?? (isLocal ? "local" : "api_key"), provider: entry.provider, model: entry.model,
    family: familyOf(services, entry), endpoint: isLocal ? "local" : "remote", host, keyVariable: entry.keyVariable ?? known?.setUp.keyVariable,
    state: known && !(known.state === "address_missing" && entry.host) ? known.state : "ready", pays: known?.pays ?? (isLocal ? "nothing" : "unknown"),
    price: modelOf(services, entry)?.price ?? null, usedBy: ROLES.filter((role) => roles[role] === name),
  });
}

const STATE_PROBLEMS: Record<string, string> = {
  key_missing: "The server does not have the variable with the key.", signed_out: "Nobody is signed in to this client.", not_running: "The local server is not running.",
  address_missing: "This service needs an address of your own.", not_installed: "The program is not installed.",
};
const FIT_PROBLEMS: Record<string, string> = {
  no_tools: "This model can neither call tools nor follow a schema, so it cannot write with Keraia.",
  no_structured_output: "This model may answer in the wrong form. Such an answer counts as no verdict.",
  small_context: "Long texts do not fit into this model.", terms_forbid: "The terms of this provider do not allow it for this role.",
  unknown_model: "Keraia does not know this model and assumes little about it. If it cannot do what the role needs, its first call fails and says so.",
};
/** Without these the person has to do something before a model can work. */
const NEEDS_THE_PERSON = ["key_missing", "address_missing", "not_installed", "does_not_run", "unsupported_version", "signed_out"];

export function describe(services: any[], setup: Setup): any {
  const entries = Object.entries(setup.entries).map(([name, entry]) => view(services, name, entry, setup));
  const problems: any[] = [];
  const settingOf = (role: Role): any => {
    const name = setup.roles[role];
    if (name === undefined) return { state: "never_set", binding: { method: "none" } };
    if (name === "none") return { state: "disabled", binding: { method: "none" } };
    if (name === "minicheck") {
      problems.push({ role, code: "minicheck_missing", blocks: false, message: "MiniCheck is not installed on this computer." });
      return { state: "set" };
    }
    const entry = entries.find((one) => one.entry === name);
    const known = serviceOf(services, setup.entries[name]);
    if (STATE_PROBLEMS[entry.state]) problems.push({ role, entry: name, code: entry.state, blocks: false, message: STATE_PROBLEMS[entry.state], setUp: known.setUp });
    const fit = (modelOf(services, setup.entries[name])?.fits ?? (entry.family === "unknown" ? everywhere(not("weak", "unknown_model")) : everywhere(yes)))[role];
    const assumed = setup.entries[name]!.capabilities && callsTools(role) ? " That it can call tools is an assumption nobody has checked." : "";
    if (fit.reason) problems.push({ role, entry: name, code: fit.reason, blocks: fit.fit === "no", message: FIT_PROBLEMS[fit.reason] + assumed });
    if (setup.entries[name]!.address?.startsWith("http://") && !isLoopback(entry.host)) {
      const message = entry.keyVariable ? "The key would cross the network unencrypted. Use an https address." : "The texts cross the network unencrypted.";
      problems.push({ role, entry: name, code: "unencrypted", blocks: entry.keyVariable !== undefined, message });
    }
    const { provider, model, family, endpoint } = entry;
    return { state: "set", entry: name, binding: { method: "llm", provider, model, family, endpoint } };
  };
  const roles = Object.fromEntries(ROLES.map((role) => [role, settingOf(role)]));
  const [generator, colleague, auditor] = [roles.generator.binding?.family, roles.colleague.binding?.family, roles.auditor.binding?.family];
  const others = [generator, colleague].filter(Boolean);
  const relation = auditor === "unknown" ? "unknown" : others.includes(auditor) ? "same" : others.includes("unknown") ? "unknown" : "different";
  const message = {
    different: `The auditor (${auditor}) is of another family than the generator (${generator})${colleague ? ` and the colleague (${colleague})` : ""}.`,
    same: `${generator === auditor ? "Generator" : "Colleague"} and auditor are of the same family (${auditor}). They may share their mistakes, and a permanent warning says so.`,
    unknown: "The family of one of them is not known, so nobody can say that the auditor is independent.",
  }[relation];
  return {
    needed: roles.generator.state === "never_set" || problems.some(({ role, code }) => role === "generator" && NEEDS_THE_PERSON.includes(code)),
    roles, entries, ...(generator && auditor && { independence: { generator, auditor, relation, policy: "allow_marked", message } }), problems,
  };
}
/** `file` is what stands in keraia.toml, `setup` what the server uses. They differ after an edit by hand. */
export function settingsOf(services: any[], setup: Setup, cursor: string, file: Setup = setup): any {
  const edited = differing(setup, file);
  return { cursor, revision: revisionOf(file), file: { state: edited.length > 0 ? "edited" : "in_force", edited, needsRestart: [] }, setup: describe(services, setup) };
}

const LINES: [name: string, of: (entry: Entry) => string | undefined][] = [
  ["service", ({ service }) => service], ["provider", ({ provider }) => provider], ["model", ({ model }) => model], ["base_url", ({ address }) => address],
  ["api_key_env", ({ keyVariable }) => keyVariable],
];
/** The lines of keraia.toml for a setup, by name. */
function linesOf({ entries, roles }: Setup): Map<string, string> {
  const lines = new Map<string, string>();
  for (const [name, entry] of Object.entries(entries)) {
    for (const [key, of] of LINES) if (of(entry) !== undefined) lines.set(`models.${name}.${key}`, JSON.stringify(of(entry)));
    if (entry.capabilities) lines.set(`models.${name}.capabilities`, entry.capabilities);
  }
  for (const role of ROLES) if (roles[role] !== undefined) lines.set(`roles.${role}`, JSON.stringify(roles[role]));
  return lines;
}
function differing(a: Setup, b: Setup): string[] {
  const [mine, theirs] = [linesOf(a), linesOf(b)];
  return [...new Set([...mine.keys(), ...theirs.keys()])].filter((name) => mine.get(name) !== theirs.get(name));
}

const SENDS: Record<Role, string[]> = { generator: ["conversation", "draft", "source_texts", "work_files"], colleague: ["conversation", "plan_question", "sentences", "source_texts"], extractor: ["plan_question", "source_texts"], checker: ["sentences"], auditor: ["sentences"] };

function destinations(services: any[], before: Setup, after: Setup): any[] {
  const goal = (setup: Setup, role: Role): string | undefined => {
    const entry = setup.entries[setup.roles[role] ?? ""];
    return entry && (entry.service ?? "") + (entry.host ?? "");
  };
  const { entries } = describe(services, after);
  const all = new Map<string, any>();
  for (const role of ROLES) {
    const entry = entries.find(({ entry }: any) => entry === after.roles[role]);
    if (!entry || entry.endpoint === "local") continue;
    const known = serviceOf(services, after.entries[entry.entry]);
    const to = all.get(goal(after, role)!) ?? clean({
      service: entry.service, name: entry.name ?? entry.host, connection: entry.connection, host: entry.host, keyVariable: entry.keyVariable, roles: [], sends: [], isNew: false,
      passesOn: known?.passesOn ?? false, terms: known?.terms ?? [],
    });
    to.roles.push(role);
    to.sends = [...new Set([...to.sends, ...SENDS[role]])];
    to.isNew ||= goal(before, role) !== goal(after, role);
    all.set(goal(after, role)!, to);
  }
  return [...all.values()];
}

// ---- a choice

/** Beginnings that vendors give their keys, and long runs without a separator. A name has neither. */
const SECRET = /^((sk|pk|rk|gsk|xai|hf|ghp|glpat|key)[-_]|AIza|AKIA|ya29|eyJ)[-_A-Za-z0-9]{8,}|[A-Za-z0-9]{32,}/;
const SIGN_INS = new Set(["CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_AUTH_TOKEN"]);
const NAME = /^[A-Z_][A-Z0-9_]{0,127}$/;
/** The setup after a choice, or why the request is not one. */
function choose(services: any[], before: Setup, roles: any): Setup | { path: string; problem: string } {
  const after: Setup = structuredClone(before);
  for (const role of ROLES.filter((one) => roles?.[one])) {
    const choice = roles[role];
    const at = (field: string, problem: string) => ({ path: `/roles/${role}/${field}`, problem });
    if (choice.use === "none" || choice.use === "minicheck") {
      if (choice.use === "minicheck" && role !== "checker" && role !== "auditor") return at("use", "only the checker and the auditor can be MiniCheck");
      after.roles[role] = choice.use;
      continue;
    }
    if (choice.use === "entry") {
      if (!after.entries[choice.entry]) return at("entry", "is not in [models]");
      after.roles[role] = choice.entry;
      continue;
    }
    if (choice.use !== "service" && choice.use !== "address") return at("use", "is none of none, minicheck, entry, service, address");
    if (SECRET.test(choice.model ?? "")) return at("model", "looks like a key. Keraia never takes a key; set it as an environment variable");
    if (typeof choice.model !== "string" || choice.model === "") return at("model", "is missing");
    if (choice.keyVariable !== undefined) {
      if (SIGN_INS.has(choice.keyVariable)) return at("keyVariable", "names the sign-in of a client, which Keraia does not use");
      if (!NAME.test(choice.keyVariable) || SECRET.test(choice.keyVariable)) return at("keyVariable", "is not the name of an environment variable. Keraia never takes a key");
    }
    const known = services.find((one) => one.service === choice.service);
    const owner = services.find((one) => one.setUp.keyVariable === choice.keyVariable && choice.keyVariable !== undefined);
    if (owner && owner !== known) return at("keyVariable", `belongs to ${owner.name} and goes nowhere else. Set the key for this address under a name of its own`);
    if (choice.use === "service" && !known) return at("service", "is not in the catalogue");
    if (choice.address !== undefined && !/^https?:\/\/[^\s@?#]+$/.test(choice.address)) return at("address", "must begin with http:// or https:// and have no user name, query or fragment");
    if (choice.use === "address" && !choice.address) return at("address", "is missing");
    if (known?.address === "required" && !choice.address) return at("address", "is needed for this service");
    if (known?.address === "fixed" && choice.address) return at("address", "is fixed by the catalogue for this service");
    const entry: Entry = clean({
      service: known?.service, provider: known ? (PROTOCOLS[known.service] ?? "openai-chat") : choice.provider, model: choice.model, address: choice.address, host: choice.address && new URL(choice.address).host, keyVariable: choice.keyVariable,
    });
    if (!known && describe(services, { entries: { own: entry }, roles: {} }).entries[0].family === "unknown" && callsTools(role)) entry.capabilities = "{ tools = true }";
    // An entry is never changed, because a session may still use it. An equal one is used again.
    const wanted = known?.service ?? "own";
    let name = Object.keys(after.entries).find((one) => hash(clean(after.entries[one])) === hash(entry));
    for (let i = 1; !name; i++) if (!after.entries[i === 1 ? wanted : `${wanted}-${i}`]) name = i === 1 ? wanted : `${wanted}-${i}`;
    after.entries[name] = entry;
    after.roles[role] = name;
  }
  return after;
}

const conflict = (code: string, message: string, details: any): { refused: Refused } => ({ refused: { status: 409, code, message, details } });

/** The proposal without `changed` and `cursor`, and the setup it leads to. `file` is what stands in keraia.toml now. */
export function preview(services: any[], before: Setup, request: any, sessions: { session: string; document: string }[] = [], file: Setup = before): { refused: Refused } | { body: any; after: Setup } {
  if (request.revision !== revisionOf(file)) return conflict("content_changed", "keraia.toml has changed since it was read.", { sha256: revisionOf(file) });
  const after = choose(services, file, request.roles);
  if ("problem" in after) return { refused: { status: 400, code: "invalid_request", message: "The choice is not valid.", details: { fields: [after] } } };
  const changed = ROLES.filter((role) => before.roles[role] !== after.roles[role]);
  const [was, edited, will] = [linesOf(before), linesOf(file), linesOf(after)];
  const changes = clean(differing(before, after).map((name) => ({ name, value: will.get(name), was: was.get(name), by: edited.get(name) === will.get(name) ? "file" : "choice" })));
  const setup = describe(services, after);
  const to = destinations(services, before, after);
  const isBlocked = setup.problems.some(({ blocks }: any) => blocks);
  return {
    after,
    body: {
      revision: request.revision, ...(!isBlocked && { consent: hash({ revision: request.revision, changes, destinations: to, independence: setup.independence ?? null }) }),
      changes, setup, destinations: to, sessions: changed.length === 0 ? [] : sessions.map((session) => ({ ...session, roles: changed })),
    },
  };
}

/** What `applySettings` does with a request: the setup from here on, or why not. */
export function approve(services: any[], before: Setup, { consent, ...request }: any, file: Setup = before): { refused: Refused } | { after: Setup; changed: boolean } {
  const result = preview(services, before, request, [], file);
  if ("refused" in result) return result;
  if (consent !== result.body.consent) return conflict("consent_changed", "What would change or be sent is not what was shown.", clean({ consent: result.body.consent }));
  return { after: result.after, changed: result.body.changes.length > 0 };
}
