// SPDX-License-Identifier: AGPL-3.0-only

import type { State } from "@keraia/host";
import type { CommandId } from "@keraia/kernel/core";
import type { Target } from "@keraia/kernel/document";
import type { LedgerEvent, Profile, Slug, Ulid } from "@keraia/schema";
import type { Document, ProjectPath } from "../contract/index.ts";

export interface BuildOrder {
  readonly document: Slug;
  readonly profile: Profile;
  /** Both without it. */
  readonly targets?: readonly Target[];
  readonly pdf?: boolean;
  /** The command of the client that this build carries out. Only `document.built` is recorded under it, so a key that is known has a build. */
  readonly command?: CommandId;
  /** Ends the work before `document.built`. */
  readonly signal: AbortSignal;
}

/**
 * BUILD, for READ and RELEASE. The ledger says what belongs into `out/<document>`: the files of the last draft, or of
 * the last signed release if that came later. A file there is known by its hash alone, never by its time or by what it
 * says about itself. No method follows a link.
 */
export interface Outputs {
  /** `output` of `getDocument`. Reads the files, so its `ETag` has to contain the answer. */
  view(state: State, document: Slug): Document["output"];
  /**
   * Throws `Refusal("output_modified")` with the paths if a build would meet something that Keraia did not write, and
   * `output_blocked`, also with `replaceModified`, for links and things in the place of a folder, which only a person
   * moves away. For `decide` of whatever writes to `out/` later.
   */
  check(state: State, document: Slug, consent?: { readonly replaceModified: boolean }): void;
  /**
   * Builds the active branch from one position of the ledger, stores every file as a blob and records `document.built`.
   * Writes nothing to `out/`. The gate of a release builds with `profile: "release"` and stops here.
   */
  record(order: BuildOrder): Promise<{ readonly built: LedgerEvent<"document.built">; /** Only if one was asked for. */ readonly pdf?: "built" | "no_tex" | "failed" }>;
  /**
   * Puts the files of a recorded build into `out/`, from its blobs; nothing is built again. One after the other for each
   * document, and may be repeated until it succeeds. Does nothing if another build has taken its place since. What
   * somebody edited stays and is named, or is moved to `edited/` with `replaceModified`. A link in the way of a draft is
   * `output_blocked`, and nothing is written. In the way of a signed release it is named as well, and the rest is written.
   */
  write(build: Ulid, consent?: { readonly replaceModified: boolean }): Promise<{ readonly notWritten: readonly ProjectPath[] }>;
  /** Step 7 of the start: finishes the builds that a crash has cut off. Never rejects, because no file here is a reason to refuse a start. */
  finish(state: State): Promise<void>;
  /** Whether this server can make a PDF at all. */
  readonly typesets: boolean;
}
