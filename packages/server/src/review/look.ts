// SPDX-License-Identifier: AGPL-3.0-only

// Documents as a command of a person finds them: on the active branch, at one position of the ledger. It uses the same
// labels, rules and basis as the answers of READ, so whatever was shown there is judged here in the same way.

import { type SessionRecord, activeHead, sessionsState } from "@keraia/host";
import { type ClaimStatus, DocumentView, documentState, labelClaims } from "@keraia/kernel/document";
import type { Slug, Ulid } from "@keraia/schema";
import { ClaimRules, type State } from "../ports/index.ts";

export interface DocumentLook {
  readonly slug: Slug;
  /** The last session of the active branch. It may have ended. */
  readonly head: SessionRecord;
  readonly view: DocumentView;
  readonly statuses: ReadonlyMap<Ulid, ClaimStatus>;
  readonly rules: ClaimRules;
  readonly state: State;
}
export interface Found { readonly doc: DocumentLook; readonly status: ClaimStatus }

/** Valid as long as its state. */
export class Look {
  readonly #state: State;
  readonly #projection: string;
  readonly #documents = new Map<Slug, DocumentLook | undefined>();

  constructor(state: State, projection: string) {
    this.#state = state;
    this.#projection = projection;
  }

  document(slug: Slug): DocumentLook | undefined {
    if (!this.#documents.has(slug)) this.#documents.set(slug, this.#open(slug));
    return this.#documents.get(slug);
  }

  #open(slug: Slug): DocumentLook | undefined {
    const documents = this.#state.of(documentState);
    const head = documents.documents.has(slug) ? activeHead(this.#state.of(sessionsState), slug) : undefined;
    if (!head?.started) return undefined;
    // Without texts: labels follow from what was recorded when the claim was written.
    const view = new DocumentView(documents, head.id, () => undefined);
    return { slug, head, view, statuses: labelClaims(view), rules: new ClaimRules(view, this.#projection), state: this.#state };
  }

  get documents(): DocumentLook[] {
    return [...this.#state.of(documentState).documents.keys()].flatMap((slug) => this.document(slug) ?? []);
  }

  /** A claim of another branch is not part of the document. */
  claim(id: Ulid): Found | undefined {
    const slug = this.#state.of(documentState).claimDocuments.get(id);
    const doc = slug === undefined ? undefined : this.document(slug);
    const status = doc?.statuses.get(id);
    return doc && status && { doc, status };
  }
}
