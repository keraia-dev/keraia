// SPDX-License-Identifier: AGPL-3.0-only

// What this computer offers, and what is known about it. Listing looks at variables, at programs without starting them, and
// at servers on loopback addresses. Whoever else is asked is asked by a person, through `ask`. Nothing of this is stored:
// it holds until the server ends, and an answer of a client until its program is another one.

import {
  type Availability, type ClientStatus, type LocalModel, type ModelFacts, type Service, SERVICES, abilitiesOf, available, clientVersion, askClient, destinationOf, endpointOf, factsOf, familyOf, fitOf, listModels, modelsOf, paidWith, passesOn,
  problemOf, providerFor, serviceOf, snapshotOrigin, stateOf,
} from "@keraia/providers";
import type { ProjectConfig } from "@keraia/schema";
import { refuse } from "../codes.ts";
import type { Service as ServiceView, ServiceModel, ServiceState } from "../contract/index.ts";
import type { Limits } from "../limits.ts";
import { type Clock, ROLES } from "../ports/index.ts";

export type Model = ProjectConfig["models"][string];
export type Payment = ServiceView["pays"];
type Price = ServiceModel["price"];

/** The world outside, as a test replaces it. */
export interface World {
  readonly env: NodeJS.ProcessEnv;
  readonly available: typeof available;
  readonly listModels: typeof listModels;
  readonly askClient: typeof askClient;
  readonly clientVersion: typeof clientVersion;
  readonly paidWith: typeof paidWith;
}
export const WORLD: World = { env: process.env, available, listModels, askClient, clientVersion, paidWith };

/** As in the contract. A name of another form could be chosen by nobody, and might be made to deceive whoever reads it. */
const NAME = /^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,199}$/;
/** Nobody has more models on one computer. A program that says so fills the answer, and any name can still be typed. */
const MOST_MODELS = 5_000;

/** Whose models an agent runs, for the listing. */
const VENDORS: Readonly<Record<string, string>> = { "claude-agent": "anthropic", codex: "openai" };

const LOCAL = SERVICES.filter(({ kind }) => kind === "local");
const trimmed = (address: string): string => address.replace(/\/+$/, "");
const isHere = (address: string): boolean => endpointOf({ provider: "openai-chat", model: "any", base_url: address }) === "local";
export const hostOf = (address: string | undefined): string | undefined => (address === undefined ? undefined : URL.parse(address)?.host);

/** The entry of the catalogue behind an entry of `[models]`, also if that names only its address or its client. */
export function serviceBehind(model: Model): Service | undefined {
  if (model.service !== undefined) return serviceOf(model.service);
  const { address } = destinationOf(model);
  return SERVICES.find(({ client, kind, ways }) => (client !== undefined && client === model.provider) || (kind !== "local" && address !== undefined && ways.some((way) => way.address === trimmed(address))));
}
export const connectionOf = (model: Model): ServiceView["connection"] => {
  const kind = serviceBehind(model)?.kind;
  if (kind === "agent" || kind === "local") return kind;
  return kind === undefined && endpointOf(model) === "local" ? "local" : "api_key";
};
/** What the name says counts more than what the file says, as for the answers of the model. */
export const familyIn = ({ model, family }: Model): string => { const shown = familyOf(model); return shown === "unknown" ? family ?? shown : shown; };

function priceOf(facts: ModelFacts | undefined): Price {
  if (!facts?.price) return null;
  const [input, output] = facts.price;
  return { input, output, currency: "USD", source: snapshotOrigin.source, date: snapshotOrigin.date } as Price;
}
export const priceIn = (model: Model): Price => priceOf(factsOf(serviceBehind(model)?.id ?? "", model.model));

type Local = Pick<Availability, "state" | "address"> & { readonly models: readonly LocalModel[] };
interface Answer { readonly state: ServiceState; readonly pays?: Payment; readonly because?: ClientStatus["because"]; readonly models?: readonly string[]; readonly at?: string; readonly version?: string | undefined }

export class Services {
  readonly #world: World;
  readonly #clock: Clock;
  readonly #confinement: { readonly protect: readonly string[] };
  readonly #asked = new Map<string, Answer>();
  /** What a client that was ready paid with when a person last asked it. */
  readonly #agreed = new Map<string, Payment>();
  /** The last look at a server on this computer, by service and address. */
  readonly #local = new Map<string, Local>();
  /** What such servers have ever said of a model. One that is down now has not changed its mind. */
  readonly #said = new Map<string, LocalModel>();
  /** Looks and questions that are on their way: whoever asks meanwhile gets the same answer. */
  readonly #shared = new Map<string, Promise<unknown>>();
  readonly #listed = new Map<string, readonly ServiceModel[]>();
  readonly #limits: Limits;
  #found: readonly Availability[] = [];

  constructor(clock: Clock, limits: Limits, protect: readonly string[], world: World = WORLD) {
    this.#clock = clock;
    this.#limits = limits;
    this.#world = world;
    this.#confinement = { protect };
  }

  async #share<T>(key: string, work: () => Promise<T>): Promise<T> {
    const running = this.#shared.get(key) as Promise<T> | undefined;
    if (running) return running;
    const begun = work().finally(() => this.#shared.delete(key));
    this.#shared.set(key, begun);
    return begun;
  }

  /** Looks at the servers of the catalogue where they usually are, and where these entries say, if that is on this computer. */
  async look(models: readonly Model[] = []): Promise<void> {
    const elsewhere = new Map(models.flatMap((model): [string, () => Promise<void>][] => {
      const { address } = destinationOf(model);
      const service = model.service === undefined ? undefined : serviceOf(model.service);
      if (service?.kind !== "local" || address === undefined || !isHere(address) || trimmed(address) === service.ways[0]!.address) return [];
      return [[keyOf(service.id, address), () => this.#lookAt(service.id, address)]];
    }));
    await Promise.all([this.#share("usual", () => this.#lookAround()), ...[...elsewhere].map(([key, look]) => this.#share(key, look))]);
  }

  async #lookAround(): Promise<void> {
    const { env } = this.#world;
    this.#found = await this.#world.available({ env, time: this.#clock, waitMs: this.#limits.localServicesMs });
    for (const found of this.#found) {
      const service = serviceOf(found.service)!;
      if (service.kind === "local") this.#note(found.service, service.ways[0]!.address!, found);
    }
  }

  async #lookAt(id: string, address: string): Promise<void> {
    const addresses = Object.fromEntries(LOCAL.map((service): [string, string[]] => [service.id, service.id === id ? [address] : []]));
    const found = (await this.#world.available({ env: {}, time: this.#clock, waitMs: this.#limits.localServicesMs, addresses })).find(({ service }) => service === id)!;
    this.#note(id, address, found);
  }

  #note(id: string, address: string, { state, address: other, models = [] }: Availability): void {
    const named = [...new Map(models.filter((model) => NAME.test(model.id)).map((model) => [model.id, model])).values()].slice(0, MOST_MODELS);
    this.#local.set(keyOf(id, address), { state, models: named, ...(other !== undefined && { address: other }) });
    for (const model of named) for (const place of new Set([address, other ?? address])) this.#said.set(`${keyOf(id, place)} ${model.id}`, model);
  }

  #answerOf(id: string): Answer | undefined {
    const answer = this.#asked.get(id);
    return answer && answer.version === this.#versionOf(id) ? answer : undefined;
  }
  #versionOf(id: string): string | undefined { return serviceOf(id)?.kind === "agent" ? this.#world.clientVersion(serviceOf(id)!.client!, this.#world.env) : undefined; }

  // ---- one entry of [models]

  stateOf(model: Model): ServiceState {
    const { env } = this.#world;
    const service = serviceBehind(model);
    const { address, variable } = destinationOf(model);
    if (service?.kind === "agent") return this.#versionOf(service.id) === undefined ? "not_installed" : this.#answerOf(service.id)?.state ?? "not_checked";
    if (service?.kind === "local" && address !== undefined) return this.#stateAt(service.id, address);
    const state = stateOf(model, env);
    if (state !== "ready") return state;
    // The answer to a question is about the address and the variable of the catalogue.
    if (service && variable === service.keyVariable) return this.#asked.get(service.id)?.state ?? state;
    return variable === undefined && address !== undefined ? "not_checked" : state;
  }

  #stateAt(id: string, address: string): ServiceState {
    const known = this.#local.get(keyOf(id, address));
    if (known) return known.state === "ready" && known.address !== undefined ? "not_running" : known.state;
    const usual = this.#local.get(keyOf(id, serviceOf(id)!.ways[0]!.address!));
    return usual?.address !== undefined && trimmed(usual.address) === trimmed(address) ? usual.state : "not_checked";
  }

  paysOf(model: Model): Payment {
    const service = serviceBehind(model);
    if (service?.kind === "agent") return this.#paysNow(service);
    if (service && service.kind !== "local") return "per_token";
    return endpointOf(model) === "local" && !this.isElsewhere(model) ? "nothing" : "unknown";
  }

  /** What a client says with its answers is newer than what it said when somebody asked it. */
  #paysNow({ id, client }: Service): ClientStatus["pays"] {
    const answer = this.#answerOf(id);
    return (answer && this.#world.paidWith(client!)) ?? (answer?.pays as ClientStatus["pays"] | undefined) ?? "unknown";
  }
  /** Why a client is `not_isolated`, as far as it has said so. */
  becauseOf(model: Model): ClientStatus["because"] {
    const service = serviceBehind(model);
    return service?.kind === "agent" ? this.#answerOf(service.id)?.because : undefined;
  }

  /** What the server on this computer has said of this model, if it has. */
  saidOf(model: Model): LocalModel | undefined {
    const { address } = destinationOf(model);
    return model.service === undefined || address === undefined ? undefined : this.#said.get(`${keyOf(model.service, address)} ${model.model}`);
  }
  /** Whether a server of this computer passes the text on, as far as it says so or the name shows it (SETTINGS-15). */
  isElsewhere(model: Model): boolean { return this.saidOf(model)?.runsOn === "elsewhere" || (endpointIs(model, "local") && passesOn(model)); }

  passesOn(model: Model): boolean { return passesOn(model) || this.isElsewhere(model); }
  /** Where the text ends up, also behind a server on this computer that passes it on. */
  endpointOf(model: Model): "local" | "remote" { return this.isElsewhere(model) ? "remote" : endpointOf(model); }

  /** Where the server of the catalogue answers on this computer, if that is not its usual address. */
  addressOf(id: string): string | undefined {
    const usual = serviceOf(id)?.ways[0]?.address;
    return serviceOf(id)?.kind === "local" ? this.#local.get(keyOf(id, usual!))?.address : undefined;
  }

  // ---- the list

  /** Also what the clients of the vendors have said since: that one is installed is not yet that somebody is signed in. */
  get found(): readonly Availability[] {
    return this.#found.flatMap((found) => {
      const state = serviceOf(found.service)?.kind === "agent" ? this.#answerOf(found.service)?.state : undefined;
      return state === undefined ? [found] : state === "ready" ? [{ ...found, state }] : [];
    });
  }
  list(): ServiceView[] { return SERVICES.map((service) => this.#view(service)); }

  #view(service: Service): ServiceView {
    const { id, name, kind, ways, keyVariable, keyPage, page, signIn, checked, terms } = service;
    const local = kind === "local" ? this.#local.get(keyOf(id, ways[0]!.address!)) : undefined;
    const answer = this.#answerOf(id);
    const usual = ways[0]?.address;
    const address = local?.address ?? usual;
    const wayToKey = keyPage ?? page;
    const listed = local?.models ?? answer?.models?.map((model) => ({ id: model }));
    return {
      service: id, name, connection: kind === "agent" || kind === "local" ? kind : "api_key", ...(typeof address === "string" && { host: hostOf(address)! }),
      state: this.#serviceState(service, local, answer), ...(answer?.at !== undefined && { askedAt: answer.at }),
      setUp: { ...(keyVariable !== null && { keyVariable }), ...(wayToKey !== undefined && { page: wayToKey }), ...(signIn !== undefined && { command: signIn }) },
      pays: kind === "agent" ? this.#paysNow(service) : kind === "local" ? "nothing" : "per_token", passesOn: kind === "gateway",
      address: usual === null ? "required" : kind === "local" ? "optional" : "fixed", checked: { ...checked, sources: [...checked.sources] }, terms: terms.map((row) => ({ ...row })),
      modelsFrom: listed ? "service" : "catalogue", models: listed ? listed.flatMap((model) => modelView(service, model)) : this.#fromCatalogue(service),
    };
  }

  /** The catalogue is part of the program, so this is made once. */
  #fromCatalogue(service: Service): readonly ServiceModel[] {
    const known = this.#listed.get(service.id) ?? fromCatalogue(service);
    this.#listed.set(service.id, known);
    return known;
  }

  #serviceState({ id, kind, ways }: Service, local: Local | undefined, answer: Answer | undefined): ServiceState {
    if (kind === "local") return local?.state ?? "not_checked";
    if (kind === "agent") return this.#versionOf(id) === undefined ? "not_installed" : answer?.state ?? "not_checked";
    return answer?.state ?? stateOf({ service: id, provider: ways[0]!.provider, model: "any" }, this.#world.env);
  }

  // ---- a question of a person

  /** Uses the key or the sign-in of the person, so only on their word. An answer of the service is never an error here. */
  async ask(id: string): Promise<ServiceView> {
    const service = serviceOf(id);
    if (!service) throw refuse("not_found");
    if (service.kind === "local") await this.look();
    else await this.#ask(service);
    if (service.kind === "agent") {
      // Only what somebody has seen of a client that would run. Whoever signs in later may do so with a key.
      if (this.#answerOf(id)?.state === "ready") this.#agreed.set(id, this.#paysNow(service));
      else this.#agreed.delete(id);
    }
    return this.#view(service);
  }

  #ask(service: Service): Promise<void> {
    return this.#share(`ask ${service.id}`, async () => {
      const answer = service.kind === "agent" ? await this.#askAgent(service) : await this.#askProvider(service);
      if (answer) this.#asked.set(service.id, answer);
      else this.#asked.delete(service.id);
    });
  }

  /**
   * Whether a client would now cost something that no person has seen (SETTINGS-21): it is signed in with a key, nobody
   * can say what it pays with, or its vendor has gone on with paid credits when the plan was used up. The plan is what
   * everybody expects, so it needs no look. With `anew`, and before its first call, the client is asked, without a prompt.
   * It stays so until a person asks and sees it. A client that is not ready says for itself why it gets no text.
   */
  async paysOtherwise(model: Model, anew: boolean): Promise<boolean> {
    const service = serviceBehind(model);
    if (service?.kind !== "agent") return false;
    const agreed = this.#agreed.get(service.id);
    if (agreed !== undefined && agreed !== "plan") return false;
    if (anew || !this.#answerOf(service.id)) await this.#ask(service);
    return this.#answerOf(service.id)?.state === "ready" && this.#paysNow(service) !== "plan";
  }

  async #askAgent({ id, client }: Service): Promise<Answer | undefined> {
    const version = this.#versionOf(id);
    if (version === undefined) return undefined;
    const { state, pays, because } = await this.#world.askClient(client!, { env: this.#world.env, confinement: this.#confinement, time: this.#clock, waitMs: this.#limits.askServiceMs });
    const isAnswer = state === "ready" || state === "signed_out";
    return { state, pays, version, ...(because && { because }), ...(isAnswer && { at: this.#now() }) };
  }

  async #askProvider({ id, ways }: Service): Promise<Answer | undefined> {
    const model: Model = { service: id, provider: ways[0]!.provider, model: "any" };
    const { env } = this.#world;
    // Without a key or an address there is nobody to ask, and the state says so by itself.
    if (stateOf(model, env) !== "ready") return undefined;
    const list = await this.#world.listModels(model, { env, time: this.#clock, waitMs: this.#limits.askServiceMs });
    if (list.ok) return { state: "ready", models: cleaned(list.models), at: this.#now() };
    const { failure } = list;
    if (failure.kind === "timeout") return { state: "no_answer" };
    if (failure.kind === "transport" || failure.kind === "server_error") return { state: "unreachable" };
    const problem = problemOf(failure, { service: id });
    // Whatever else it says, it is there and has not refused the key. Not every service has a list.
    return { state: problem === "key_refused" || problem === "no_credit" ? problem : "ready", at: this.#now() };
  }

  #now(): string { return new Date(this.#clock.now()).toISOString(); }
}

const keyOf = (id: string, address: string): string => `${id} ${trimmed(address)}`;
const endpointIs = (model: Model, endpoint: "local" | "remote"): boolean => {
  const { address } = destinationOf(model);
  return address !== undefined && isHere(address) === (endpoint === "local");
};
const cleaned = (names: readonly string[]): string[] => [...new Set(names)].filter((name) => NAME.test(name)).slice(0, MOST_MODELS);

// ---- models

/** Some vendors have more models than their client takes. */
const fromCatalogue = (service: Service): ServiceModel[] => Object.keys(modelsOf(VENDORS[service.id] ?? service.id)).flatMap((id) => modelView(service, { id })).filter(({ known }) => known);

/** One model of a service, or nothing if Keraia does not speak the protocol that the service has for it. */
function modelView(service: Service, { id: model, runsOn, tools: canCall }: Partial<LocalModel> & { id: string }): ServiceModel[] {
  const provider = providerFor(service.id, model);
  if (provider === undefined || !NAME.test(model)) return [];
  const entry: Model = { service: service.id, provider, model, ...(canCall && { capabilities: { tools: true } }) };
  const facts = factsOf(VENDORS[service.id] ?? service.id, model);
  const { tools, structuredOutput } = abilitiesOf(entry);
  const fits = Object.fromEntries(ROLES.map((role) => [role, fitOf(role, entry)])) as ServiceModel["fits"];
  const isKnown = service.kind === "agent" ? fits.extractor.reason !== "unknown_model" : facts !== undefined;
  return [{
    model, name: facts?.name ?? model, family: familyOf(model), known: isKnown, ...(runsOn !== undefined && { runsOn: passesOn(entry) ? "elsewhere" : runsOn }), ...(facts && { contextWindow: facts.context, maxOutput: facts.output }),
    // What an account pays for a model through the client of its vendor is in no list.
    tools, structuredOutput, price: service.kind === "agent" ? null : priceOf(facts), fits,
  }];
}
