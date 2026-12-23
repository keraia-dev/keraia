// SPDX-License-Identifier: AGPL-3.0-only

// The proposal that a person reads before anything changes, and its hash. It is computed anew for the approval, so
// everything in it follows from the file, the settings in force, the request, the ledger and the catalogue.

import { hashJson } from "@keraia/kernel/core";
import type { RoleChoices, SettingsPreview, SettingsProblem } from "../contract/index.ts";
import { type InForce, ROLES, type State } from "../ports/index.ts";
import { displayText } from "../text.ts";
import { type Choice, choose } from "./choice.ts";
import { type Good, linesOf, rewritten } from "./file.ts";
import { problemsIn } from "./keys.ts";
import { type Known, destinationsOf, isAllowedAway, leaving, sessionsBeside, setupOf, writtenBy } from "./setup.ts";

export interface Proposal {
  readonly view: Omit<SettingsPreview, "changed" | "cursor">;
  /** Models and roles as proposed, and everything else as it is in force. */
  readonly next: InForce;
  /** The file with the choice, or `undefined` if it has it already. */
  readonly text: string | undefined;
  /** There is something to agree to: a change, or a server on this computer that has begun to pass text on. */
  readonly isOpen: boolean;
}

export function propose(file: Good, inForce: InForce, choices: RoleChoices | undefined, state: State, known: Known): Proposal {
  const { services } = known;
  const choice = choose(file, inForce, choices ?? {}, services);
  const isChosen = Object.keys(choice.roles).length > 0 || Object.keys(choice.models).length > 0;
  const text = isChosen ? rewritten(file, choice) : undefined;
  const next: InForce = {
    config: { ...inForce.config, models: { ...file.config.models, ...choice.models }, roles: { ...file.config.roles, ...choice.roles } },
    named: ROLES.filter((role) => file.named.includes(role) || Object.hasOwn(choice.roles, role)),
  };
  const changes = changesOf(file, inForce, next, choice);
  const setup = setupOf(next, known, writtenBy(state));
  // What is in force already does not keep a person from changing something else.
  const isTouched = ({ role, entry }: SettingsProblem) => changes.some(({ name }) => name === `roles.${role}` || (entry !== undefined && name.startsWith(`models.${entry}.`)));
  setup.problems = setup.problems.map((problem) => (problem.blocks && !isTouched(problem) ? { ...problem, blocks: false } : problem));
  if (isChosen && text === undefined) {
    setup.problems = [...setup.problems, { code: "file_not_editable", blocks: true, message: "keraia.toml is written in a way that Keraia cannot change without the risk of damaging it. Write the lines of `changes` into it yourself." }];
  }
  const destinations = destinationsOf(inForce, next, services, (entry) => isAllowedAway(state, entry, inForce.config));
  // Neither a state nor a time: a server that comes up in between does not make another proposal of it (SETTINGS-07).
  const consent = hashJson({
    revision: file.revision, changes, destinations, independence: setup.independence ?? null,
    roles: Object.fromEntries(ROLES.map((role) => [role, setup.roles[role]])), problems: setup.problems.filter(({ blocks }) => blocks).map(({ code }) => code),
  });
  const isBlocked = setup.problems.some(({ blocks }) => blocks);
  const isOpen = changes.length > 0 || !leaving(next, services).every(({ entry }) => isAllowedAway(state, entry, next.config));
  return { next, text, isOpen, view: { revision: file.revision, ...(!isBlocked && { consent }), changes, setup, destinations, sessions: sessionsBeside(state, next) } };
}

/** Every line that will be other than now, in force or in the file. */
function changesOf(file: Good, inForce: InForce, next: InForce, { reported }: Choice): SettingsPreview["changes"] {
  const [was, written, will] = [linesOf(inForce), linesOf(file), linesOf(next)];
  // A start takes some values that are refused here, and nobody gets to see them.
  const hidden = new Set(problemsIn(inForce.config.models).map(({ path }) => path));
  return [...new Set([...will.keys(), ...was.keys(), ...written.keys()])].filter((name) => was.get(name) !== will.get(name) || written.get(name) !== will.get(name)).map((name) => {
    const [value, before, reportedBy] = [will.get(name), was.get(name), reported.get(name)];
    return {
      name, ...(value !== undefined && { value: displayText(value) }), ...(before !== undefined && !hidden.has(name) && { was: displayText(before) }), by: written.get(name) === value ? "file" : "choice",
      ...(reportedBy !== undefined && { reportedBy }),
    };
  });
}
