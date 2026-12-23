// SPDX-License-Identifier: AGPL-3.0-only

// What a session is bound to when it begins, and whether this server still offers the same (RUN-28). The ledger has
// everything that may be known. Settings that are private go into a small file in `.keraia/` as keyed hashes: they tell
// that one has changed, and nothing about what it was.

import { createHmac, randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { type Loop, type SessionRecord, colleaguePrompt, generatorPrompt, roleOf, sessionsState } from "@keraia/host";
import { KERNEL_ACTOR, hashJson, jcs, writeFileDurably } from "@keraia/kernel/core";
import { ALGORITHMS, type ReadText, documentState } from "@keraia/kernel/document";
import { projectPaths, recordedConfig } from "@keraia/kernel/project";
import { endpointOf } from "@keraia/providers";
import type { BlobRef, EventData, NewEvent, ProjectConfig, Role, RoleBinding, Ulid } from "@keraia/schema";
import { refuse } from "../codes.ts";
import { type Core, ROLES, type State, type Transaction, namedFor } from "../ports/index.ts";

type Started = EventData<"session.started">;
export type RoleChoice = Partial<Readonly<Record<Role, string>>>;
const INSTRUCTIONS_CHARS = 16_000;

/** Everything a session that begins now would be bound to, apart from the texts of the ledger. */
export interface Offer {
  /** The settings it was made from. Others may be in force by the time somebody decides on it (SETTINGS-08). */
  readonly of: ProjectConfig;
  readonly config: ReturnType<typeof recordedConfig>;
  readonly roles: Started["roles"];
  readonly prompts: Readonly<Partial<Record<Role, string>>>;
  readonly instructions: string | undefined;
  readonly tools: { readonly names: string[]; readonly schemas: readonly unknown[] };
  readonly sandbox: Started["sandbox"];
}

export type SettingsPorts = Pick<Core, "site" | "models" | "checker" | "shell" | "prompts">;

/**
 * Refuses what the settings do not have. Opens each model once, so a missing key is found before a session exists. `lead`
 * is the role that a session cannot be without.
 */
export async function offer({ site, models, checker, shell, prompts }: SettingsPorts, loop: Pick<Loop, "toolsFor">, choice: RoleChoice, lead: ReturnType<typeof roleOf> = "generator"): Promise<Offer> {
  const of = site.config;
  const config = recordedConfig(withRoles(of, choice), endpointOf);
  const bind = async (role: Role): Promise<RoleBinding> => {
    const name = namedFor(config, role);
    if (name === "none" && role !== lead) return { method: "none" };
    if (name === "minicheck" && (role === "checker" || role === "auditor")) {
      const identity = await checker.identity();
      if (identity.ok) {
        const { binding } = identity;
        return binding;
      }
    }
    const model = Object.hasOwn(config.models, name) ? config.models[name] : undefined;
    if (!model) throw refuse("not_configured", { setting: `roles.${role}` });
    return { method: "llm", provider: model.provider, model: model.model, family: models.open(name).family, endpoint: model.endpoint };
  };
  // Without one, a session is what it was before there were colleagues (AGENT-57).
  const hasColleague = namedFor(config, "colleague") !== "none";
  const roles = { generator: await bind("generator"), ...(hasColleague && { colleague: await bind("colleague") }), extractor: await bind("extractor"), checker: await bind("checker"), auditor: await bind("auditor") };
  const sandbox = await shell.sandbox?.() ?? { active: false, kind: "none" } as const;
  const specs = loop.toolsFor(config, sandbox.active).map(({ spec }) => spec);
  return {
    of, config, roles, sandbox, instructions: instructionsOf(site.root), prompts: { ...prompts(), generator: generatorPrompt(specs), ...(hasColleague && { colleague: colleaguePrompt() }) },
    tools: { names: specs.map(({ name }) => name), schemas: JSON.parse(JSON.stringify(specs)) as unknown[] },
  };
}

const withRoles = (config: ProjectConfig, choice: RoleChoice): ProjectConfig => ({ ...config, roles: { ...config.roles, ...choice } });

function instructionsOf(root: string): string | undefined {
  const { instructions: path } = projectPaths(root);
  const text = existsSync(path) ? readFileSync(path, "utf8").trim() : "";
  if (text.length > INSTRUCTIONS_CHARS) throw refuse("settings_invalid", { fields: [{ path: "INSTRUCTIONS.md", problem: `has more than ${INSTRUCTIONS_CHARS} characters` }] });
  return text === "" ? undefined : text;
}

/** The first event of a session, after those of settings that the ledger does not have yet. */
export function startedData(tx: Transaction, { site }: Pick<Core, "site">, { config, roles, prompts, instructions, tools, sandbox }: Offer, more: Pick<Started, "document" | "continues" | "autoConfirmPlan">): { settings: NewEvent[]; started: Started } {
  const { blobs } = tx.kernel;
  const { configs, policies } = tx.of(sessionsState);
  const publicly = (text: string) => blobs.put(text, { class: "public" });
  const [configHash, policy] = [hashJson(config), hashJson(site.policy)];
  return {
    settings: [
      ...(configs.has(configHash) ? [] : [{ type: "config.recorded", actor: KERNEL_ACTOR, data: { config, hash: configHash } } satisfies NewEvent]),
      ...(policies.has(policy) ? [] : [{ type: "policy.recorded", actor: KERNEL_ACTOR, data: { policy: site.policy, hash: policy } } satisfies NewEvent]),
    ],
    started: {
      ...more, config: configHash, policy, ...(instructions !== undefined && { instructions: blobs.put(instructions, { class: "chat" }) }),
      prompts: Object.fromEntries(ROLES.flatMap((role) => (prompts[role] === undefined ? [] : [[role, publicly(prompts[role])]]))),
      tools: { names: tools.names, schemas: blobs.putJson(tools.schemas, { class: "public" }) }, plugins: [], roles, algorithms: ALGORITHMS, sandbox,
    },
  };
}

// ---- comparison

/** Values by their path, with lists as one value. */
function leaves(value: unknown, path = ""): Map<string, string> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return new Map(value === undefined ? [] : [[path, jcs(value)]]);
  return new Map(Object.entries(value).flatMap(([key, inner]) => [...leaves(inner, path === "" ? key : `${path}.${key}`)]));
}
const differing = (a: ReadonlyMap<string, string>, b: ReadonlyMap<string, string>): string[] => [...new Set([...a.keys(), ...b.keys()])].filter((key) => a.get(key) !== b.get(key));

/** A conversation has the settings of the session that asks, and uses these two of its roles. */
const inConversation = ({ colleague = "none", extractor }: ProjectConfig["roles"]): ProjectConfig["roles"] => ({ generator: "none", colleague, extractor, checker: "none", auditor: "none" });
/** The names under `[models]` that a session has for its roles. It keeps them whatever a person chooses for later ones. */
export const rolesOf = (state: State, session: Ulid): ProjectConfig["roles"] => {
  const { sessions, configs } = state.of(sessionsState);
  const { started, asker } = sessions.get(session)!;
  const { roles } = configs.get(started!.config)!;
  return asker ? inConversation(roles) : roles;
};
const isModel = (name: string): boolean => name !== "none" && name !== "minicheck";
/** Of these names, those that the settings do not have any more. */
export const lacking = ({ models }: ProjectConfig, roles: ProjectConfig["roles"]): string[] => [...new Set(Object.values(roles))].filter((name) => isModel(name) && !Object.hasOwn(models, name)).map((name) => `models.${name}`).sort();
/** Other models are no concern of a session (SETTINGS-09). */
const ownOf = <T extends Pick<ProjectConfig, "roles"> & { models: object }>(config: T): T => ({ ...config, models: Object.fromEntries(Object.entries(config.models).filter(([name]) => Object.values(config.roles).includes(name))) });

/** Names of what is not as it was when the session began, sorted. `now` is an offer for the roles that the session has. */
export function changes(state: State, record: SessionRecord, now: Offer, policy: Core["site"]["policy"], read: ReadText): string[] {
  const started = record.started!;
  const isConversation = record.asker !== undefined;
  const roles = ROLES.filter((role) => !isConversation || role === "colleague" || role === "extractor");
  // It follows from the tools, and they are compared by themselves.
  const ownPrompt = generatorPrompt(started.tools.names.map((name) => ({ name })));
  const isSame = (ref: BlobRef | undefined, text: string | undefined) => (ref ? read(ref) : undefined) === text;
  const before = { ...state.of(sessionsState).configs.get(started.config)!, roles: rolesOf(state, record.id) };
  const settings = differing(leaves(ownOf(before)), leaves(ownOf({ ...now.config, roles: isConversation ? inConversation(now.config.roles) : now.config.roles })));
  // A colleague has some of the tools of the one who asks.
  const schemas = isConversation ? now.tools.schemas.filter((spec) => started.tools.names.includes((spec as { name: string }).name)) : now.tools.schemas;
  // A binding follows from the settings. By itself it changes with a checker that was installed anew.
  const isExplained = (role: Role) => settings.some((name) => name === `roles.${role}` || name.startsWith(`models.${namedFor(now.config, role)}.`));
  return [
    ...settings,
    ...differing(leaves(state.of(documentState).policies.get(started.policy)), leaves(policy)).map((key) => `policy.${key}`),
    ...roles.filter((role) => !(isConversation && !started.prompts[role]) && !isSame(started.prompts[role], role === "generator" ? ownPrompt : now.prompts[role])).map((role) => `prompts.${role}`),
    ...(isSame(started.instructions, now.instructions) ? [] : ["instructions"]),
    ...(started.tools.schemas.sha256 === hashJson(schemas) ? [] : ["tools"]),
    ...roles.filter((role) => jcs(started.roles[role] ?? null) !== jcs(now.roles[role] ?? null) && !isExplained(role)).map((role) => `roles.${role}`),
    ...(jcs(started.algorithms) === jcs(ALGORITHMS) ? [] : ["algorithms"]),
    ...(jcs(started.sandbox) === jcs(now.sandbox) ? [] : ["sandbox"]),
  ];
}

// ---- what the ledger must not have

interface Kept { readonly private: Readonly<Record<string, string>> }
interface File { readonly key: string; readonly sessions: Readonly<Record<Ulid, Kept>> }

/** No answer depends on how long somebody waits for it. */
const HARMLESS = /^models\.[^.]+\.timeouts\./;

export class PrivateSettings {
  readonly #path: string;
  readonly #site: Core["site"];

  constructor(site: Core["site"]) {
    this.#path = join(projectPaths(site.root).internal, "sessions.json");
    this.#site = site;
  }

  /** What is private of the settings in force, as far as a session with these roles depends on it. */
  #leaves(roles: ProjectConfig["roles"]): Map<string, string> {
    const own = ownOf({ ...this.#site.config, roles });
    const recorded = leaves(recordedConfig(own, endpointOf));
    return new Map([...leaves(own)].filter(([name, value]) => recorded.get(name) !== value && !HARMLESS.test(name)));
  }

  /** Before the session exists: one that is never recorded leaves an entry, and the next one takes it away. */
  keep(session: Ulid, choice: RoleChoice, isLive: (session: Ulid) => boolean): void {
    const file = this.#read() ?? { key: randomBytes(32).toString("hex"), sessions: {} };
    const sessions = { ...Object.fromEntries(Object.entries(file.sessions).filter(([id]) => isLive(id))), [session]: { private: this.#hashes(file.key, { ...this.#site.config.roles, ...choice }) } };
    writeFileDurably(this.#path, JSON.stringify({ ...file, sessions }));
  }

  /** If the file is gone, every private setting counts as changed: nobody can say that it is the same. */
  changes(session: Ulid, roles: ProjectConfig["roles"]): string[] {
    const file = this.#read();
    const isOwn = (name: string) => !name.startsWith("models.") || Object.values(roles).some((model) => name.startsWith(`models.${model}.`));
    const before = Object.entries(file?.sessions[session]?.private ?? {}).filter(([name]) => isOwn(name));
    return differing(new Map(before), file ? new Map(Object.entries(this.#hashes(file.key, roles))) : this.#leaves(roles));
  }

  #hashes(key: string, roles: ProjectConfig["roles"]): Record<string, string> {
    return Object.fromEntries([...this.#leaves(roles)].map(([name, value]) => [name, createHmac("sha256", Buffer.from(key, "hex")).update(jcs([name, value])).digest("hex")]));
  }

  #read(): File | undefined {
    try {
      return existsSync(this.#path) ? JSON.parse(readFileSync(this.#path, "utf8")) as File : undefined;
    } catch {
      return undefined;
    }
  }
}
