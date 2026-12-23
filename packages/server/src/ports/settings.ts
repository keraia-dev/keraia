// SPDX-License-Identifier: AGPL-3.0-only

import type { ProjectConfig, Role } from "@keraia/schema";
import type { Site } from "./start.ts";

export const ROLES: readonly Role[] = ["generator", "colleague", "extractor", "checker", "auditor"];

/** What stands behind `roles.<role>`. A colleague that nobody has named is none. */
export const namedFor = ({ roles }: Pick<ProjectConfig, "roles">, role: Role): string => roles[role] ?? "none";

/** Roles that keraia.toml says something about. `raw` is the file as TOML gives it, before the defaults are filled in. */
export function namedRoles(raw: unknown): readonly Role[] {
  const { roles } = (raw ?? {}) as { roles?: unknown };
  return typeof roles === "object" && roles !== null ? ROLES.filter((role) => Object.hasOwn(roles, role)) : [];
}

/** What the server uses of keraia.toml. */
export type InForce = Pick<Site, "config" | "named">;

/** From the settings of the start to others, while the server runs. For SETTINGS alone (architecture test): there is no other way to change `Site`. */
export interface Changeover {
  /** Folders of ours that a client of a vendor may neither read nor change: the project, the one with the socket, what this machine remembers. */
  readonly apart: readonly string[];
  /** Puts a file on the drive, with the seam of the server. */
  sync(fd: number): void;
  /**
   * Remembers what `next` reaches as allowed on this machine, and uses `next` from now on. Only after the consent is in
   * the ledger: "allowed" without a record would let the next start send text that nobody has agreed to (SETTINGS-06).
   * Never throws. If it cannot be remembered, the launcher asks once more.
   */
  take(next: InForce): void;
}
