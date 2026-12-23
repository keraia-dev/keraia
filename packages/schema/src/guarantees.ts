// SPDX-License-Identifier: AGPL-3.0-only

// What a bundle promises and what it does not (spec section 1), as data. The list and its hash are in `head.json` of
// every bundle, `report.html` prints it, and `verify` says for every promise how far it could be checked. A changed
// word is a new version of the list: whoever kept a bundle must find in it what was promised then.

import { type Static, Type } from "@sinclair/typebox";
import { AlgorithmId, OneOf, Sha256, Strict, Text } from "./primitives.ts";

export const Guarantee = Strict({ id: Type.String({ pattern: "^(G[1-9]\\d*|NC-[A-Z]+)$" }), kind: OneOf("claim", "non_claim"), text: Text });
export type Guarantee = Static<typeof Guarantee>;

/** The list as a bundle carries it. `sha256` is the hash of the JCS of `entries`. */
export const Guarantees = Strict({ id: AlgorithmId, entries: Type.Array(Guarantee, { minItems: 1 }), sha256: Sha256 });
export type Guarantees = Static<typeof Guarantees>;

export const GUARANTEES_VERSION = "guarantees@1";

export const GUARANTEES: readonly Guarantee[] = [
  { id: "G1", kind: "claim", text: "The built text cites no work that is missing from the store of the project and no web page that the kernel did not capture, and it has no quotation that the kernel did not cut out of the stored text of a source. A quotation is verbatim: its sequence of Unicode characters equals a passage of the stored text (after normalisation to NFC), and its LaTeX form is made from it by a fixed table. Quotation marks are forbidden in the text of the model, so nothing else looks like a quotation." },
  { id: "G2", kind: "claim", text: "Every number that the model typed in a bound statement occurs in the cited fragment, unless it is part of a term in the glossary that a person keeps. If a number in the statement has a unit from the dictionary of the kernel, the fragment does not give that number only with other units." },
  { id: "G3", kind: "claim", text: "Every paraphrase has a status of support and a record of who checked it and how. Synthetic distortions (probes) were mixed into the same run of the auditor, and the share that it caught is recorded. That is a measure of its sensitivity to such distortions, not the rate of its errors on real statements." },
  { id: "G4", kind: "claim", text: "In the text for review everything unconfirmed is marked as unverified. An unverified statement enters the clean text only if a person accepted it by name, and the list of such statements is part of the signed statement of the release. A rejected statement enters no text." },
  { id: "G5", kind: "claim", text: "With the bundle alone, without a model and without a network, anybody can check the integrity of the ledger and compute all deterministic checks again for sources whose text the bundle may pass on. For other sources only the consistency of the records is checked; a full check needs a copy of the text. For a web page it needs a copy of the same version of the page, which may have changed since." },
  { id: "G6", kind: "claim", text: "The check is reproducible: every version of a verifier that knows the format version of a bundle gives the same result for it, and one that does not know it gives none." },
  { id: "NC-TRUTH", kind: "non_claim", text: "That the statements are true." },
  { id: "NC-PARAPHRASE", kind: "non_claim", text: "That a paraphrase agrees with its source. Its status has a measured sensitivity of the auditor behind it and is no guarantee." },
  { id: "NC-COMPLETE", kind: "non_claim", text: "That the review is complete." },
  { id: "NC-OPERATOR", kind: "non_claim", text: "That the operator of the machine did not fabricate the whole ledger. Hashes and signatures here are records without a secret key: whoever writes a new history and seals it again gets a bundle that passes." },
  { id: "NC-WEB", kind: "non_claim", text: "That a web page is trustworthy, or that a web search found everything." },
  { id: "NC-WORKSPACE", kind: "non_claim", text: "That output of a shell or a file of the workspace confirms anything. Numbers from there stay statements of the author under the signature of a person." },
];
