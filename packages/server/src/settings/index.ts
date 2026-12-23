// SPDX-License-Identifier: AGPL-3.0-only

// SETTINGS. Which model does what, and who gets text for it. The choice lives in keraia.toml and nowhere else, and only a
// person changes it: a preview says everything, and an approval names the hash of what was shown (README 6.8).

import { sessionsState } from "@keraia/host";
import { type CommandId, KERNEL_ACTOR, hashJson } from "@keraia/kernel/core";
import { recordedConfig } from "@keraia/kernel/project";
import { DEFAULT_AUDITOR, endpointOf, recommendAuditor, sameFamily, serviceOf } from "@keraia/providers";
import type { NewEvent } from "@keraia/schema";
import { refuse } from "../codes.ts";
import type { RoleChoices, ServiceList, Settings, SettingsApproval, SettingsRequest } from "../contract/index.ts";
import { type CommandHandler, type Core, type InForce, type Module, type State, cursorOf, namedFor } from "../ports/index.ts";
import { type Found, type Good, differing, linesOf, needsRestart, readSettings, replaceSettings } from "./file.ts";
import { type Proposal, propose } from "./proposal.ts";
import { type Model, Services, WORLD, type World, serviceBehind } from "./services.ts";
import { type Known, isAllowedAway, leaving, modelOf, serviceIn, setupOf, writtenBy } from "./setup.ts";

type Needed = Pick<Core, "site" | "clock" | "steps" | "limits" | "history" | "changeover">;

export function createSettings({ site, clock, steps, limits, history, changeover }: Needed, world: World = WORLD): Module {
  const services = new Services(clock, limits, changeover.apart, world);
  const known: Known = { services, policy: site.policy.support.same_family_auditor, env: world.env };
  const inForce = (): InForce => ({ config: site.config, named: site.named });

  /** Servers on this computer are looked at only if some entry has to do with one. */
  const lookFor = async (models: readonly Model[]): Promise<void> => {
    if (models.some((model) => serviceBehind(model)?.kind === "local")) await services.look(models);
  };
  // So that the first answer can say that such a server is down. `getSettings` itself asks nobody.
  const first = lookFor(Object.values(site.config.models)).catch(() => {});

  const settings = (): Settings => {
    const found = readSettings(site.root);
    const now = inForce();
    return history.read((state) => ({
      cursor: cursorOf(history.head), ...(found.state !== "unreadable" && { revision: found.revision }), file: compared(found, now), setup: setupOf(now, known, writtenBy(state)),
    }));
  };

  const prepare = async ({ body: { roles } }: { readonly body: SettingsRequest | SettingsApproval }): Promise<void> => {
    const found = readSettings(site.root);
    await lookFor([...Object.values(site.config.models), ...(found.state === "valid" ? Object.values(found.config.models) : []), ...chosenHere(roles)]);
  };
  /** One synchronous step for the preview and for the approval, so that both see the same. */
  const proposal = ({ revision, roles }: SettingsRequest | SettingsApproval, state: State): Proposal => {
    const found = readSettings(site.root);
    if (found.state !== "valid") throw refuse("settings_invalid", { fields: [...found.fields] });
    if (found.revision !== revision) throw refuse("content_changed", { sha256: found.revision });
    return propose(found, inForce(), roles, state, known);
  };

  const preview: CommandHandler<"previewSettings"> = {
    prepare,
    decide: (tx, { body }) => ({ changed: false, body: proposal(body, tx).view }),
    answer() { throw new Error("a preview is not recorded"); },
  };

  /** Between the decision and its commit: what will be in force. */
  const decided = new Map<CommandId, InForce>();
  const apply: CommandHandler<"applySettings"> = {
    prepare,
    decide(tx, { body, command, actor }) {
      const { view, next, text, isOpen } = proposal(body, tx);
      if (view.consent !== body.consent) throw refuse("consent_changed", view.consent === undefined ? {} : { consent: view.consent });
      if (!isOpen) return { changed: false, body: { settings: settings() } };
      const recorded = recordedConfig(next.config, endpointOf);
      const config = hashJson(recorded);
      const events: NewEvent[] = [
        ...(tx.of(sessionsState).config === config ? [] : [{ type: "config.recorded", actor: KERNEL_ACTOR, data: { config: recorded, hash: config } } satisfies NewEvent]),
        {
          type: "human.decided", actor, doc: null, data: {
            decision: "choose_models", config, roles: view.changes.flatMap(({ name }) => (name.startsWith("roles.") ? [name.slice("roles.".length) as "auditor"] : [])),
            destinations: leaving(next, services).map(({ entry, model, roles, sends }) => ({ entry, service: serviceIn(model), roles, sends })),
          },
        },
      ];
      // First the file. If this ends before the ledger has it, the next start finds an edit that nobody has allowed, and asks.
      if (text !== undefined) replaceSettings(site.root, view.revision, text, { sync: changeover.sync, steps });
      decided.set(command, next);
      return tx.append(...events);
    },
    committed(_events, { command }) {
      const next = decided.get(command)!;
      decided.delete(command);
      steps.pass("settings.recorded");
      changeover.take(next);
    },
    answer: () => ({ settings: settings() }),
  };

  const ask: CommandHandler<"askService", ServiceAnswer> = {
    prepare: ({ params }) => services.ask(params.service),
    decide: (_tx, _request, service) => ({ changed: false, body: { service } }),
    answer() { throw new Error("a question to a service is not recorded"); },
  };

  return {
    routes: {
      getSettings: { answer: () => first.then(settings) },
      listServices: { answer: async () => { await services.look(Object.values(site.config.models)); return listed(services, inForce()); } },
      askService: { command: ask }, previewSettings: { command: preview }, applySettings: { command: apply },
    },
    admit: gate({ site, clock, history }, services),
  };
}

type ServiceAnswer = Awaited<ReturnType<Services["ask"]>>;

/** Entries for what a choice may find on this computer, only to look there. */
const chosenHere = (roles: RoleChoices | undefined): Model[] => Object.values(roles ?? {}).flatMap((choice): Model[] => (choice?.use !== "service" || serviceOf(choice.service)?.kind !== "local" ? []
  : [{ service: choice.service, provider: "openai-chat", model: choice.model, ...(choice.address !== undefined && URL.canParse(choice.address) && { base_url: choice.address }) }]));

function compared(found: Found, now: InForce): Settings["file"] {
  if (found.state !== "valid") return { state: found.state, edited: [], needsRestart: [], fields: [...found.fields] };
  const [edited, others] = [differing(linesOf(now), linesOf(found satisfies Good)), needsRestart(now, found)];
  return { state: edited.length > 0 || others.length > 0 ? "edited" : "in_force", edited, needsRestart: others };
}

/** Advice, and nothing that anything here acts on. */
function listed(services: Services, { config, named }: InForce): ServiceList {
  const [writer, colleague, auditor] = (["generator", "colleague", "auditor"] as const).map((role) => modelOf(config, namedFor(config, role)));
  const others = colleague ? [colleague] : [];
  const isOpen = config.roles.auditor === "none" && !named.includes("auditor");
  const isAdvised = isOpen || (writer !== undefined && auditor !== undefined && [writer, ...others].some((one) => sameFamily(one, auditor) === true));
  return { services: services.list(), suggestions: !isAdvised ? [] : [writer ? adviceFor(writer, others, services) : DEFAULT] };
}
const adviceFor = (writer: Model, others: readonly Model[], services: Services): ServiceList["suggestions"][number] => {
  const { role, service, model, message } = recommendAuditor(writer, services.found, others);
  return { role, service, model, message };
};
const DEFAULT: ServiceList["suggestions"][number] = {
  role: "auditor", service: DEFAULT_AUDITOR.service, model: DEFAULT_AUDITOR.model, message: `${DEFAULT_AUDITOR.model} is the default auditor. The auditor should be of another family than the model that writes.`,
};

// ---- before a call

/** A look at a server on this computer is good for one session, and for this long for the roles that belong to none. */
const LOOK_HOLDS_MS = 60_000;

/** Stops a call whose model is not what the person has agreed to: `not_configured`, before anything is recorded or sent. */
function gate({ site, clock, history }: Pick<Needed, "site" | "clock" | "history">, services: Services): NonNullable<Module["admit"]> {
  /** What an entry said when a session first used it. Sessions keep their models, so another content is another model. */
  const bound = new Map<string, string>();
  const looked = new Map<string, number>();

  return ({ model: name, session }) => {
    const model = modelOf(site.config, name);
    // MODEL says that there is none.
    if (!model) return undefined;
    const refused = () => refuse("not_configured", { setting: `models.${name}` });
    const content = JSON.stringify(model);
    const place = `${session ?? ""} ${name}`;
    const before = bound.get(place);
    if (session !== undefined && before !== undefined && before !== content) throw refused();
    bound.set(place, content);

    const kind = serviceBehind(model)?.kind;
    if (kind !== "local" && kind !== "agent") return undefined;
    const at = looked.get(place);
    const isDue = at === undefined || before !== content || (session === undefined && clock.monotonic() - at > LOOK_HOLDS_MS);
    return (async () => {
      if (kind === "agent") {
        if (await services.paysOtherwise(model, isDue)) throw refused();
      } else {
        if (isDue) await services.look([model]);
        if (services.isElsewhere(model) && !history.read((state) => isAllowedAway(state, name, site.config))) throw refused();
      }
      if (isDue) looked.set(place, clock.monotonic());
    })();
  };
}
