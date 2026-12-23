// SPDX-License-Identifier: AGPL-3.0-only

// From what a person has chosen to lines of keraia.toml. An entry of `[models]` is never changed, because a session may
// still use it: a choice uses one that is equal, or adds one.

import { jcs } from "@keraia/kernel/core";
import { type Service, SERVICES, configProblem, fitOf, providerFor, serviceOf } from "@keraia/providers";
import type { Role } from "@keraia/schema";
import { refuse } from "../codes.ts";
import type { RoleChoice, RoleChoices } from "../contract/index.ts";
import { type InForce, ROLES } from "../ports/index.ts";
import { addressProblem, modelProblem, variableProblem } from "./keys.ts";
import type { Model, Services } from "./services.ts";
import { ASSUMED, modelOf, usesTools } from "./setup.ts";
import type { Edit } from "./toml.ts";

type Chosen<Use extends RoleChoice["use"]> = Extract<RoleChoice, { use: Use }>;
/** `reported`: the names of settings that a server on this computer has said, with its name. */
export interface Choice extends Edit { readonly models: Readonly<Record<string, Model>>; readonly reported: ReadonlyMap<string, string> }

const isEqual = (a: Model, b: Model): boolean => jcs(a) === jcs(b);

export function choose(file: InForce, inForce: InForce, choices: RoleChoices, services: Services): Choice {
  const added: Record<string, Model> = {};
  const roles: Record<string, string> = {};
  const reported = new Map<string, string>();
  const nameOf = (entry: Model, role: Role): string => {
    const there = { ...file.config.models, ...added };
    // What is written so that a model can call tools does not get in the way of its other roles.
    const equal = Object.keys(there).find((name) => isEqual(there[name]!, entry)) ?? (usesTools(role) ? undefined : Object.keys(there).find((name) => isEqual(there[name]!, { ...entry, capabilities: ASSUMED })));
    if (equal !== undefined) return equal;
    // An address is private, and the name of an entry is recorded.
    const wanted = entry.service ?? "own";
    const isFree = (name: string) => { const used = modelOf(inForce.config, name); return !Object.hasOwn(there, name) && (!used || isEqual(used, entry)); };
    let name = wanted;
    for (let next = 2; !isFree(name); next++) name = `${wanted}-${next}`;
    added[name] = entry;
    return name;
  };
  for (const role of ROLES) {
    const choice = choices[role];
    if (!choice) continue;
    const refused = (field: string, problem: string) => refuse("invalid_request", { fields: [{ path: `/roles/${role}/${field}`, problem }] });
    let name: string;
    switch (choice.use) {
      case "none": name = "none"; break;
      case "minicheck":
        if (role !== "checker" && role !== "auditor") throw refused("use", "only the checker and the auditor can be MiniCheck");
        name = "minicheck";
        break;
      case "entry":
        if (!modelOf(file.config, choice.entry)) throw refused("entry", "is not in [models]");
        name = choice.entry;
        break;
      case "service": case "address": {
        const entry = choice.use === "service" ? atService(choice, services, refused) : atAddress(choice, refused);
        if (usesTools(role)) {
          const says = services.saidOf(entry)?.tools;
          if (says || (entry.service === undefined && fitOf(role, entry).reason === "no_tools")) entry.capabilities = { ...ASSUMED };
          name = nameOf(entry, role);
          if (says) reported.set(`models.${name}.capabilities`, serviceOf(entry.service!)!.name);
        } else name = nameOf(entry, role);
        break;
      }
      default: throw new Error(`nobody can choose ${(choice satisfies never as RoleChoice).use}`);
    }
    if (file.config.roles[role] !== name || !file.named.includes(role)) roles[role] = name;
  }
  return { models: added, roles, reported };
}

type Refused = (field: string, problem: string) => Error;

function atService({ service: id, model, address, keyVariable }: Chosen<"service">, services: Services, refused: Refused): Model {
  const service = serviceOf(id);
  if (!service) throw refused("service", "is not in the catalogue");
  checkModel(model, refused);
  const provider = providerFor(id, model);
  if (provider === undefined) throw refused("model", `${service.name} offers it through a protocol that Keraia does not speak`);
  if (keyVariable !== undefined) {
    if (service.kind === "agent") throw refused("keyVariable", `${service.name} uses its own sign-in, and Keraia gives it no key`);
    checkVariable(keyVariable, service, refused);
  }
  const usual = service.ways.find((way) => way.provider === provider)?.address;
  if (address !== undefined) {
    const problem = addressProblem(address);
    if (problem !== undefined) throw refused("address", problem);
    if (service.kind !== "local" && usual !== null && address !== usual) throw refused("address", service.kind === "agent" ? `${service.name} has no address` : "is fixed by the catalogue for this service");
  } else if (usual === null) throw refused("address", "is needed for this service");
  // The server on this computer may listen at the other one of its two addresses.
  const own = address ?? services.addressOf(id);
  const entry: Model = { service: id, provider, model, ...(own !== undefined && own !== usual && { base_url: own }), ...(keyVariable !== undefined && keyVariable !== service.keyVariable && { api_key_env: keyVariable }) };
  if (configProblem(entry)?.setting === "base_url") throw refused("address", `is not an address of ${service.name}, and its key goes nowhere else`);
  return entry;
}

function atAddress({ address, provider, model, keyVariable }: Chosen<"address">, refused: Refused): Model {
  const problem = addressProblem(address);
  if (problem !== undefined) throw refused("address", problem);
  checkModel(model, refused);
  if (keyVariable !== undefined) checkVariable(keyVariable, undefined, refused);
  return { provider, model, base_url: address, ...(keyVariable !== undefined && { api_key_env: keyVariable }) };
}

function checkModel(model: string, refused: Refused): void {
  const problem = modelProblem(model);
  if (problem !== undefined) throw refused("model", problem);
}

/** A variable of the catalogue holds the key for its service and goes nowhere else (SETTINGS-18). */
function checkVariable(name: string, service: Service | undefined, refused: Refused): void {
  const problem = variableProblem(name);
  if (problem !== undefined) throw refused("keyVariable", problem);
  const owners = SERVICES.filter(({ keyVariable }) => keyVariable === name);
  if (owners.length > 0 && !owners.some((owner) => owner === service)) throw refused("keyVariable", `belongs to ${owners[0]!.name} and goes nowhere else. Set the key for this address under a name of its own`);
}
