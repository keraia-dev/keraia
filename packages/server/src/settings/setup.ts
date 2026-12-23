// SPDX-License-Identifier: AGPL-3.0-only

// What the settings mean: who answers for each role, what is missing for it, who gets which text, and whether the auditor
// is independent. Everything here is a pure function of the settings, of the ledger and of what `Services` knows.

import { existsSync } from "node:fs";
import { generatorFamilies, relationOf, sessionsState, verifyState } from "@keraia/host";
import { type Projection, hashJson, jcs } from "@keraia/kernel/core";
import { DocumentView, documentIr, documentState } from "@keraia/kernel/document";
import { recordedConfig } from "@keraia/kernel/project";
import { type ClientStatus, type Problem as Told, destinationOf, endpointOf, fitOf, passesOn, serviceOf, tell } from "@keraia/providers";
import type { LedgerEvent, Policy, ProjectConfig, Role, SentText, Sha256, Slug } from "@keraia/schema";
import type { Destination, Independence, ModelEntry, ModelSetup, RoleSetting, ServiceState, SettingsPreview, SettingsProblem } from "../contract/index.ts";
import { type InForce, ROLES, type State, namedFor } from "../ports/index.ts";
import { modelProblem, variableProblem } from "./keys.ts";
import { type Model, type Services, connectionOf, familyIn, hostOf, priceIn, serviceBehind } from "./services.ts";

type Code = SettingsProblem["code"];
type Because = NonNullable<ClientStatus["because"]>;

/** What the module knows besides the settings. */
export interface Known {
  readonly services: Services;
  readonly policy: Policy["support"]["same_family_auditor"];
  readonly env: NodeJS.ProcessEnv;
}

export const isModel = (name: string): boolean => name !== "none" && name !== "minicheck";
export const modelOf = ({ models }: Pick<ProjectConfig, "models">, name: string): Model | undefined => (isModel(name) && Object.hasOwn(models, name) ? models[name] : undefined);

// ---- what only a person can supply

const NEEDS_A_PERSON: ReadonlySet<ServiceState> = new Set<ServiceState>(["key_missing", "address_missing", "not_installed", "does_not_run", "unsupported_version", "signed_out", "not_isolated"]);
const TOLD: ReadonlySet<string> = new Set<Told>(["key_missing", "key_refused", "no_credit", "address_missing", "not_running", "no_answer", "not_installed", "no_tools", "no_structured_output", "small_context", "unknown_model"]);
/** What we write for a model at an own address, where nobody can know whether it is so (server.md 5). */
export const ASSUMED = { tools: true } as const;
export const isAssumed = (model: Model): boolean => serviceBehind(model) === undefined && model.capabilities !== undefined && jcs(model.capabilities) === jcs(ASSUMED);

/** The writer and its colleague work with our tools; every other role answers one question at a time. */
export const usesTools = (role: Role): boolean => role === "generator" || role === "colleague";

function messageOf(code: Code, used: Model, because?: Because): string {
  const service = serviceBehind(used);
  const { api_key_env, ...rest } = used;
  const model: Model = { ...rest, model: shown(used).model, ...(api_key_env !== undefined && variableProblem(api_key_env) === undefined && { api_key_env }) };
  if (TOLD.has(code)) return tell(code as Told, service ? { ...model, service: service.id } : model);
  const name = service?.name ?? "The server at your own address";
  switch (code) {
    case "does_not_run": return `${name} is installed, but it does not start, or says nothing that can be understood. Install it again, or choose another way to reach a model.`;
    case "unsupported_version": return `This version of ${name} does not say whether somebody is signed in. Install the present one.`;
    case "signed_out": return `Nobody is signed in to ${name}. Sign in with its own program${service?.signIn ? `: ${service.signIn}` : ""}. Keraia never does that for you.`;
    case "not_isolated": return `${notIsolated(name, because)} Nothing was sent.`;
    case "unreachable": return `${name} cannot be reached at the moment.`;
    case "terms_forbid": return `The terms of ${name} do not allow it for this role.`;
    default: throw new Error(`there is no message for ${code}`);
  }
}

/** Why a client gets nothing, and what a person can do about it. */
function notIsolated(name: string, because: Because | undefined): string {
  switch (because) {
    case "organisation_settings": return `Your organisation manages ${name} on this computer, and Keraia cannot keep its settings out. Use an API key or another service.`;
    case "global_instructions": return `${name} would add your global AGENTS.md to every request. Sign in once in a second folder, with \`CODEX_HOME=~/.codex-keraia codex login\`, and set KERAIA_CODEX_HOME to that folder.`;
    case "client_adds_text": return `This version of ${name} adds something to what Keraia sends, so it is not used. Update Keraia, or use an API key.`;
    case "no_sandbox": return `Keraia cannot confine ${name} on this system, so it does not start it. Use an API key or another service.`;
    case undefined: return `Keraia cannot keep something else out of the requests of ${name}. Use an API key or another service.`;
  }
}

/** An address on the network without encryption: whoever is on the way reads along. */
const isOpenAir = (model: Model): boolean => {
  const { address } = destinationOf(model);
  return address !== undefined && URL.parse(address)?.protocol === "http:" && endpointOf({ provider: "openai-chat", model: "any", base_url: address }) === "remote";
};

function problemsOf(role: Role, entry: string, model: Model, services: Services): SettingsProblem[] {
  const found: SettingsProblem[] = [];
  const add = (code: Code, blocks: boolean, message: string, more: Pick<SettingsProblem, "setUp"> = {}) => { found.push({ role, entry, code, blocks, message, ...more }); };
  const state = services.stateOf(model);
  const behind = serviceBehind(model);
  const { keyVariable } = shown(model);
  if (state !== "ready" && state !== "not_checked") add(state, false, messageOf(state, model, services.becauseOf(model)), state === "not_isolated" ? {} : behind ? { setUp: setUpOf(model) } : state === "key_missing" && keyVariable !== undefined ? { setUp: { keyVariable } } : {});
  // What we have assumed ourselves tells nothing about the model.
  const { capabilities: _, ...bare } = model;
  const { fit, reason } = fitOf(role, isAssumed(model) && !usesTools(role) ? bare : model);
  if (reason) add(reason, fit === "no", messageOf(reason, model));
  if (isAssumed(model) && usesTools(role)) add("unknown_model", false, `${messageOf("unknown_model", model)} That it can call tools is an assumption that nobody has checked. If it cannot, its first turn fails and says so.`);
  if (isOpenAir(model)) {
    const hasKey = destinationOf(model).variable !== undefined;
    add("unencrypted", hasKey, hasKey ? "The key and the texts would cross the network unencrypted. Use an https address." : "The texts cross the network unencrypted. Whoever is on the way can read them.");
  }
  return found;
}

function setUpOf(model: Model): NonNullable<SettingsProblem["setUp"]> {
  const { keyPage, page, signIn } = serviceBehind(model)!;
  const { keyVariable } = shown(model);
  const where = keyPage ?? page;
  return { ...(keyVariable !== undefined && { keyVariable }), ...(where !== undefined && { page: where }), ...(signIn !== undefined && { command: signIn }) };
}

// ---- entries and roles

const HIDDEN = "(looks like a key)";
/** A start takes some values that a choice refuses. They are used, and never shown (SETTINGS-17). */
const shown = (model: Model): Pick<ModelEntry, "model" | "keyVariable"> => {
  const { variable } = destinationOf(model);
  return { model: modelProblem(model.model) === undefined ? model.model : HIDDEN, ...(variable !== undefined && variableProblem(variable) === undefined && { keyVariable: variable }) };
};

function entryOf(entry: string, model: Model, config: ProjectConfig, services: Services): ModelEntry {
  const service = serviceBehind(model);
  const host = hostOf(destinationOf(model).address);
  return {
    entry, ...(service && { service: service.id, name: service.name }), connection: connectionOf(model), provider: model.provider, ...shown(model), family: familyIn(model), endpoint: services.endpointOf(model),
    ...(host !== undefined && { host }), state: services.stateOf(model), pays: services.paysOf(model), price: service?.kind === "agent" ? null : priceIn(model), usedBy: ROLES.filter((role) => namedFor(config, role) === entry),
  };
}

/** The local checker is not asked who it is: it would load gigabytes first. */
const hasMinicheck = (env: NodeJS.ProcessEnv): boolean => existsSync(env["KERAIA_CHECKER_MODEL"] || "\0");

export function setupOf({ config, named }: InForce, known: Known, writtenBy: (family: string) => readonly Slug[]): ModelSetup {
  const { services, env } = known;
  const entries = Object.entries(config.models).map(([name, model]) => entryOf(name, model, config, services));
  const problems: SettingsProblem[] = [];
  const settingOf = (role: Role): RoleSetting => {
    const name = namedFor(config, role);
    if (name === "none") return { state: named.includes(role) ? "disabled" : "never_set", binding: { method: "none" } };
    if (name === "minicheck") {
      if (!hasMinicheck(env)) problems.push({ role, code: "minicheck_missing", blocks: false, message: "The local checker is not installed: KERAIA_CHECKER_MODEL has to name the folder with its weights." });
      return { state: "set" };
    }
    problems.push(...problemsOf(role, name, config.models[name]!, services));
    const { provider, model, family, endpoint } = entries.find(({ entry }) => entry === name)!;
    return { state: "set", entry: name, binding: { method: "llm", provider, model, family, endpoint } };
  };
  const roles = { generator: settingOf("generator"), colleague: settingOf("colleague"), extractor: settingOf("extractor"), checker: settingOf("checker"), auditor: settingOf("auditor") };
  const [writer, colleague, auditor] = (["generator", "colleague", "auditor"] as const).map((role) => modelOf(config, namedFor(config, role)));
  return {
    needed: roles.generator.state === "never_set" || (writer !== undefined && NEEDS_A_PERSON.has(services.stateOf(writer))),
    roles, entries, ...(writer && auditor && { independence: independenceOf(familyIn(writer), colleague && familyIn(colleague), familyIn(auditor), known.policy, writtenBy) }), problems,
  };
}

/** The auditor is compared with everybody who takes part: whoever answers the writer has had a part in the text. */
function independenceOf(generator: string, colleague: string | undefined, auditor: string, policy: Independence["policy"], writtenBy: (family: string) => readonly Slug[]): Independence {
  const relation = relationOf(auditor, new Set([generator, ...(colleague === undefined ? [] : [colleague])]));
  const documents = relation === "same" || auditor === "unknown" ? [] : [...writtenBy(auditor)];
  const said = {
    different: `The auditor (${auditor}) is of another family than the generator (${generator})${colleague === undefined || colleague === generator ? "" : ` and the colleague (${colleague})`}.`,
    same: `${generator !== auditor ? "Colleague" : colleague === auditor ? "Generator, colleague" : "Generator"} and auditor are of the same family (${auditor}). They may share their mistakes, and a permanent warning says so.`,
    unknown: "The family of one of them is not known, so nobody can say that the auditor is independent.",
  }[relation];
  const about = documents.length === 0 ? "" : ` For ${documents.join(", ")} it is not independent: a model of its own family has taken part there.`;
  const forbidden = policy === "forbid" && (relation !== "different" || documents.length > 0) ? ` policy.toml forbids that, so ${relation === "different" ? "they cannot" : "nothing can"} be released this way.` : "";
  return { generator, auditor, relation, policy, ...(documents.length > 0 && { documents }), message: `${said}${about}${forbidden}` };
}

// ---- who gets what

const SENDS: Readonly<Record<Role, readonly SentText[]>> = {
  generator: ["conversation", "draft", "source_texts", "work_files"], colleague: ["conversation", "plan_question", "sentences", "source_texts"], extractor: ["plan_question", "source_texts"], checker: ["sentences"], auditor: ["sentences"],
};

/** The entries whose text leaves this computer, with the roles that use them. */
export const leaving = ({ config }: InForce, services: Services): { entry: string; model: Model; roles: Role[]; sends: SentText[] }[] => Object.entries(config.models).flatMap(([entry, model]) => {
  const roles = ROLES.filter((role) => namedFor(config, role) === entry);
  return roles.length === 0 || services.endpointOf(model) === "local" ? [] : [{ entry, model, roles, sends: [...new Set(roles.flatMap((role) => SENDS[role]))] }];
});

/** Who gets the text, as exactly as anybody can tell: at a gateway the name of the model decides about that. */
function goalOf(model: Model, services: Services): string {
  const { address } = destinationOf(model);
  return jcs([serviceBehind(model)?.id ?? null, address ?? model.provider, services.passesOn(model) ? model.alias ?? model.model : null]);
}

/** `isAgreed` says of an entry in force whether a person knows that its text leaves the computer. */
export function destinationsOf(before: InForce, after: InForce, services: Services, isAgreed: (entry: string) => boolean): Destination[] {
  const already = new Map(leaving(before, services).filter(({ entry }) => isAgreed(entry)).flatMap(({ model, roles }) => roles.map((role): [Role, string] => [role, goalOf(model, services)])));
  const all = new Map<string, Destination>();
  for (const { model, roles, sends } of leaving(after, services)) {
    const service = serviceBehind(model);
    const { address } = destinationOf(model);
    const host = hostOf(address);
    const { keyVariable } = shown(model);
    const key = jcs([service?.id ?? null, host ?? model.provider, keyVariable ?? null]);
    const isLocal = service?.kind === "local";
    const known = all.get(key) ?? {
      ...(service && { service: service.id }), name: service?.name ?? host ?? model.provider, connection: connectionOf(model), ...(host !== undefined && { host }), ...(keyVariable !== undefined && { keyVariable }),
      // What a program on this computer passes on is under the terms of whoever gets it, and those are not in the catalogue.
      roles: [], sends: [], isNew: false, passesOn: false, terms: isLocal ? [] : (service?.terms ?? []).map((row) => ({ ...row })),
    };
    const goal = goalOf(model, services);
    all.set(key, {
      ...known, roles: ROLES.filter((role) => known.roles.includes(role) || roles.includes(role)), sends: [...new Set([...known.sends, ...sends])],
      isNew: known.isNew || roles.some((role) => already.get(role) !== goal), passesOn: known.passesOn || services.passesOn(model),
    });
  }
  return [...all.values()];
}

// ---- from the ledger

type ChooseModels = Extract<Extract<LedgerEvent, { type: "human.decided" }>["data"], { decision: "choose_models" }>;
interface Chosen { last?: ChooseModels; readonly signed: Map<Slug, Sha256> }
export const chosenState: Projection<Chosen> = {
  init: () => ({ signed: new Map() }),
  on: {
    "human.decided": (state, { data }) => { if (data.decision === "choose_models") state.last = data; },
    "release.signed": (state, { data }) => { state.signed.set(data.document, data.ir); },
  },
};

/** Unreleased documents in which a model of this family took part, by writing claims or by answering the writer. */
export const writtenBy = (state: State) => (family: string): Slug[] => {
  const { signed } = state.of(chosenState);
  return [...state.of(verifyState).heads].filter(([document, session]) => {
    const view = new DocumentView(state.of(documentState), session, () => undefined);
    return generatorFamilies(view).has(family) && signed.get(document) !== hashJson(documentIr(view));
  }).map(([document]) => document).sort();
};

/** Live sessions that go on with other models than a new one would have. */
export function sessionsBeside(state: State, { config }: InForce): SettingsPreview["sessions"] {
  const { sessions, configs } = state.of(sessionsState);
  const now = recordedConfig(config, endpointOf);
  return [...sessions.values()].filter(({ started, ended, next, asker }) => started && !ended && !next && !asker).flatMap(({ id, document, started }) => {
    const own = configs.get(started!.config)!;
    const contentOf = (config: typeof own, role: Role) => { const name = namedFor(config, role); return jcs([name, isModel(name) ? config.models[name] : null]); };
    const roles = ROLES.filter((role) => contentOf(own, role) !== contentOf(now, role));
    return roles.length === 0 ? [] : [{ session: id, document, roles }];
  });
}

/**
 * Whether the text of this entry may leave the computer (SETTINGS-15). Whoever starts the server is asked about an address
 * and about a name that shows it. What only the server on this computer says needs the choice of a person that says so.
 */
export function isAllowedAway(state: State, entry: string, config: ProjectConfig): boolean {
  const model = modelOf(config, entry);
  if (model && (endpointOf(model) === "remote" || passesOn(model))) return true;
  const { last } = state.of(chosenState);
  if (!last?.destinations.some((destination) => destination.entry === entry)) return false;
  const then = state.of(sessionsState).configs.get(last.config)?.models[entry];
  return then !== undefined && jcs(then) === jcs(recordedConfig(config, endpointOf).models[entry]);
}
export const serviceIn = (model: Model): string | null => (model.service !== undefined ? serviceOf(model.service)?.id : serviceBehind(model)?.id) ?? null;
