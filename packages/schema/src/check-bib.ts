// SPDX-License-Identifier: AGPL-3.0-only

import { type Static, Type } from "@sinclair/typebox";
import { AlgorithmId, Count, OneOf, RegistryName, Sha256, SourceId, Strict, Text, Timestamp } from "./primitives.ts";
import { CheckCode, CheckReason, Flag, Verdict } from "./vocabulary.ts";

/** A name of a file as the command was given it, or relative to the folder it was called from. */
const Place = { file: Text, line: Type.Optional(Type.Integer({ minimum: 1 })) };
const Origin = { registry: RegistryName, source: Type.Optional(SourceId) };

/**
 * What `keraia-kernel check-bib --json` prints. Programs may rely on it: later versions only add optional fields and
 * values of the closed vocabularies; everything else would be `check-bib@2`. Strings that come from the file or from a
 * registry are as they were found, so whoever prints them has to escape them.
 */
export const CheckBibReport = Strict({
  format: Type.Literal("keraia/check-bib@1"),
  /** Of `keraia-kernel`. */
  version: Text,
  file: Strict({ path: Text, sha256: Sha256, format: OneOf("bib", "tex", "csl-json") }),
  checkedAt: Timestamp,
  /** Nobody was asked: the result rests on stored answers alone. */
  offline: Type.Boolean(),
  /** When the registries gave the answers behind this result: stored answers may be some days old. Absent if there is none. */
  answered: Type.Optional(Strict({ from: Timestamp, to: Timestamp })),
  /** The worst that was found in the file: `fail` before `inconclusive` before `pass`. */
  verdict: Verdict,
  /** Registries were silent about undecided entries. The same command, called again, asks only for what is missing. */
  repeat: Type.Boolean(),
  counts: Strict({ total: Count, pass: Count, fail: Count, inconclusive: Count }),
  /** In the order of the file. */
  entries: Type.Array(Strict({
    /** May repeat within a file, or be empty. */
    key: Type.String(),
    ...Place,
    title: Type.Optional(Type.String()),
    verdict: Verdict,
    /** Why it did not pass. Empty for a pass. */
    reasons: Type.Array(CheckReason),
    flags: Type.Array(Flag),
    /** The checks as recorded in the ledger. D-VERSION is advice, and its `fail` does not fail the entry. */
    checks: Type.Array(Strict({ code: CheckCode, algorithm: AlgorithmId, verdict: Verdict, reason: Type.Optional(CheckReason) })),
    /** The work that the entry was found to be. */
    resolved: Type.Optional(SourceId),
    differences: Type.Array(Strict({ field: OneOf("title", "authors", "year", "venue", "identifier"), severity: OneOf("error", "note"), claimed: Type.String(), registered: Type.String(), detail: Type.Optional(Type.String()), ...Origin })),
    /** For `entry`, `value` is the ID of the work to cite instead; otherwise the new value of that field. */
    corrections: Type.Array(Strict({ field: OneOf("title", "author", "year", "doi", "eprint", "entry"), value: Type.String(), why: OneOf("wrong", "missing", "published_version", "newer_version"), ...Origin })),
    notices: Type.Array(Strict({
      effect: OneOf("retracted", "withdrawn", "reinstated", "concern", "correction", "none", "unknown"), type: Type.String(), date: Type.Optional(Type.String()), doi: Type.Optional(Type.String()),
      /** Number in the Retraction Watch database. */
      record: Type.Optional(Type.String()),
    })),
    /** The registered works that come closest. */
    found: Type.Array(Strict({ registry: RegistryName, ids: Type.Array(SourceId), title: Type.String(), authors: Type.Array(Type.String()), year: Type.Optional(Type.Integer()), venue: Type.Optional(Type.String()) })),
    /** Registries that did not answer a question about this entry. */
    silent: Type.Array(RegistryName),
  })),
  /** Parts of the file that could not be read, so nothing is said about them. */
  unread: Type.Array(Strict({ code: OneOf("malformed", "unclosed", "undefined_macro", "too_long", "invalid_json", "invalid_item", "missing_file", "encoding", "no_entries"), detail: Type.String(), ...Place })),
  /** For `.tex`: keys that are cited and defined nowhere, once per place. */
  undefinedKeys: Type.Array(Strict({ key: Type.String(), ...Place })),
  /** For `.tex`: entries of its `.bib` files that it does not cite. They were not checked and are not in `entries`. */
  uncitedKeys: Type.Array(Type.String()),
  /** Entries, by position, that have one key or are one work. */
  duplicates: Type.Array(Strict({ by: OneOf("key", "work"), entries: Type.Array(Count) })),
  /** The audit bundle, if one was written: the hash of the file, and the digest that `keraia-kernel verify` prints for its contents. */
  bundle: Type.Optional(Strict({ path: Text, sha256: Sha256, digest: Sha256 })),
});
export type CheckBibReport = Static<typeof CheckBibReport>;
