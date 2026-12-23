// SPDX-License-Identifier: AGPL-3.0-only

// How much agents may say to each other. Estimates from 2026-12-23 that no evaluation stands behind yet. A person does not
// change them in 0.1.0.

/** Questions of the writer in one turn. */
export const QUESTIONS = 6;
/** Steps of the colleague for one question. In the last one it has to answer with what it has. */
export const STEPS = 20;
/** Characters of an answer that the writer gets. All of it is in the conversation. */
export const WORDS = 16_000;
/** Passages that go along with one message, and their characters: a page of `read`. */
export const PASSAGES = 12;
export const PASSAGE_CHARS = 26_000;
/** Handles of one kind that a message lists without anything behind them. Of more it gives the number. */
export const LISTED = 40;

/** Tools of a colleague. It writes nothing, asks nobody and has nobody to ask. */
export const TOOLS: readonly string[] = ["search", "read", "find"];
