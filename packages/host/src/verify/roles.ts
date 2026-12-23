// SPDX-License-Identifier: AGPL-3.0-only

import type { DocumentView } from "@keraia/kernel/document";
import type { BlobRef, DocumentId, ProjectConfig, RoleBinding } from "@keraia/schema";
import type { Waiting } from "../ports.ts";
import { type AskPorts, LocalVerifier, ModelVerifier, type Verifier } from "./ask.ts";

export interface VerifyPorts extends AskPorts {
  /** Of the running server. */
  readonly config: Pick<ProjectConfig, "models" | "roles">;
}

type Role = "checker" | "auditor";

/**
 * Whoever fills a role in a session, ready to be asked, or `null` if the running server has no such model: a session keeps
 * the roles it began with, and a verdict of another model would not count. Throws `Refusal("not_configured")` if the model
 * is there and its key is not.
 */
export function verifierOf(ports: VerifyPorts, view: DocumentView, role: Role, binding: RoleBinding, doc: DocumentId, waiting?: (on: Waiting | null) => void): Verifier | null {
  if (binding.method === "none") return null;
  if (binding.method === "minicheck") return new LocalVerifier(ports, binding, view.policy.support.minicheck);
  const [model, prompt] = [nameOf(ports.config, role, binding), promptOf(view, role)];
  if (model === undefined || !prompt) return null;
  // Finds out that a key is missing before anything is recorded or paid for.
  ports.models.open(model);
  return new ModelVerifier(ports, { role, binding, model, prompt, doc, ...(waiting && { waiting }) });
}

/** The name under `[models]` of what a session calls its verifier. */
function nameOf({ models, roles }: VerifyPorts["config"], role: Role, { provider, model }: Extract<RoleBinding, { method: "llm" }>): string | undefined {
  const fits = (name: string): boolean => Object.hasOwn(models, name) && models[name]!.provider === provider && models[name]!.model === model;
  return fits(roles[role]) ? roles[role] : Object.keys(models).find(fits);
}

/** The text a session recorded for a role. */
export const promptOf = (view: DocumentView, role: Role): BlobRef | undefined => view.state.sessions.get(view.session)?.prompts?.[role];
