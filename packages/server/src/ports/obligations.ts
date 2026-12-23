// SPDX-License-Identifier: AGPL-3.0-only

// What a person can accept of what stands between a document and its release. RELEASE prints it and REVIEW records the
// answer, so both have to name an obligation the same way. Which ones can be accepted at all, `isAcceptable` of the
// kernel says, for the verifier as well.

import { hashJson } from "@keraia/kernel/core";
import type { Obligation, Sha256 } from "@keraia/schema";

/**
 * `basis` of an obligation. It covers everything that the obligation says, so another catch rate or another flag has
 * another one, and an acknowledgement holds only while the gate finds an obligation with the same (EVENTS.md, "People").
 */
export const obligationBasis = (obligation: Obligation): Sha256 => hashJson(obligation);
