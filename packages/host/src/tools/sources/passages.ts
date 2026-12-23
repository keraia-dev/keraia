// SPDX-License-Identifier: AGPL-3.0-only

// Full-text search over every passage that was read, for `find`. It lives in memory and is made from the ledger, so there
// is no file that could be old, damaged or left behind. No check and no label asks it.

import { Database } from "bun:sqlite";
import { BlobError } from "@keraia/kernel/core";
import type { BlobRef, FragmentRecord } from "@keraia/schema";
import type { Clock, HostPorts } from "../../ports.ts";
import { isReference } from "./present.ts";
import { type Copy, isReadable, sourcesState } from "./state.ts";

export interface Found { readonly copy: Copy; readonly record: FragmentRecord; readonly text: string }
/** `lost`: passages whose text is not in the store any more. */
export interface Progress { readonly done: number; readonly total: number; readonly lost: number }

/** Rows written before others get their turn. The tenth part of what the catalogue allows, because a hundred take ten milliseconds. */
const SLICE = 100;

/** Japanese and Chinese do not separate words: there every two neighbouring characters are one. */
const RUN = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]+/gu;
const separated = (text: string): string => text.normalize("NFKC").replace(RUN, (run) => {
  const chars = [...run];
  return ` ${chars.length === 1 ? run : chars.slice(1).map((char, i) => chars[i]! + char).join(" ")} `;
});

/** Any of the words, each as a word and never as the language of the query. */
export function matchOf(query: string): string | undefined {
  const words = separated(query).match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
  return words.length === 0 ? undefined : [...new Set(words)].slice(0, 40).map((word) => `"${word}"`).join(" OR ");
}

class Table {
  readonly #db = new Database(":memory:");
  readonly #rows: { copy: Copy; record: FragmentRecord }[] = [];
  readonly #insert;

  constructor() {
    this.#db.run("CREATE VIRTUAL TABLE passages USING fts5(text, content='', tokenize='porter unicode61 remove_diacritics 2')");
    this.#insert = this.#db.prepare("INSERT INTO passages(rowid, text) VALUES (?, ?)");
  }

  get size(): number { return this.#rows.length; }

  add(rows: readonly { copy: Copy; record: FragmentRecord; text: string }[]): void {
    this.#db.transaction(() => {
      for (const { copy, record, text } of rows) this.#insert.run(this.#rows.push({ copy, record }), separated(text));
    })();
  }

  /** Best first; equals in the order in which they were read. */
  *find(match: string): Generator<{ copy: Copy; record: FragmentRecord }> {
    for (const { rowid } of this.#db.query<{ rowid: number }, [string]>("SELECT rowid FROM passages WHERE passages MATCH ? ORDER BY bm25(passages), rowid").all(match)) yield this.#rows[rowid - 1]!;
  }

  close(): void { this.#db.close(); }
}

export class PassageIndex {
  readonly #ports: Pick<HostPorts, "journal" | "blobs" | "steps"> & { clock: Clock };
  readonly #table = new Table();
  /** How many tables of the ledger are in it, counted from the first. */
  #covered = 0;
  #lost = 0;
  #work: Promise<void> | undefined;

  constructor(ports: Pick<HostPorts, "journal" | "blobs" | "steps" | "clock">) { this.#ports = ports; }

  /** Waits until everything that was read is in the index, but not longer than `patienceMs`. Then it says how far it is. */
  async ready(patienceMs: number, signal: AbortSignal): Promise<Progress | undefined> {
    this.#work ??= this.#cover().finally(() => { this.#work = undefined; });
    const { promise: late, resolve } = Promise.withResolvers<"late">();
    const cancel = this.#ports.clock.after(patienceMs, () => { resolve("late"); });
    signal.addEventListener("abort", () => { resolve("late"); }, { once: true });
    const outcome = await Promise.race([this.#work, late]).finally(cancel);
    return outcome === "late" ? this.progress() : undefined;
  }

  progress(): Progress {
    const total = this.#ports.journal.read((state) => state.of(sourcesState).tables.reduce((sum, { fragments }) => sum + fragments.length, 0));
    return { done: this.#table.size, total, lost: this.#lost };
  }

  async #cover(): Promise<void> {
    for (;;) {
      const next = this.#ports.journal.read((state) => {
        const { tables, texts } = state.of(sourcesState);
        const table = tables[this.#covered];
        return table && { ...table, text: texts.get(table.copy.facts.content.sha256)!.text };
      });
      if (!next) return;
      try {
        await this.#add(this.#table, next.copy, next.fragments, next.text);
      } catch (error) {
        // One text that is gone must not take the search in all others with it.
        if (!(error instanceof BlobError)) throw error;
        this.#lost += next.fragments.length;
      }
      this.#covered++;
    }
  }

  async #add(table: Table, copy: Copy, fragments: readonly FragmentRecord[], text: BlobRef): Promise<void> {
    const chars = [...new TextDecoder().decode(await this.#ports.blobs.read(text))];
    for (let from = 0; from < fragments.length; from += SLICE) {
      await this.#ports.steps.reach("index.slice");
      table.add(fragments.slice(from, from + SLICE).map((record) => ({ copy, record, text: chars.slice(record.start, record.end).join("") })));
      await this.#ports.clock.turn();
    }
  }

  /** Over everything. Ask `ready` first: before that a passage may be missing. */
  find(match: string, limit: number): Promise<Found[]> { return this.#take(this.#table, match, limit); }

  /** Over these copies alone and without the index, so the answer is the same while it is being made. */
  async findIn(copies: readonly Copy[], match: string, limit: number): Promise<Found[]> {
    const table = new Table();
    try {
      for (const copy of copies) await this.#add(table, copy, copy.fragments ?? [], this.#ports.journal.read((state) => state.of(sourcesState).texts.get(copy.facts.content.sha256)!.text));
      return await this.#take(table, match, limit);
    } finally {
      table.close();
    }
  }

  async #take(table: Table, match: string, limit: number): Promise<Found[]> {
    const hits = this.#ports.journal.read((state) => {
      const sources = state.of(sourcesState);
      const found: { copy: Copy; record: FragmentRecord; text: BlobRef }[] = [];
      for (const { copy, record } of table.find(match)) {
        if (isReference(record) || !isReadable(sources, copy)) continue;
        found.push({ copy, record, text: sources.texts.get(copy.facts.content.sha256)!.text });
        if (found.length === limit) break;
      }
      return found;
    });
    return Promise.all(hits.map(async ({ copy, record, text }) => ({ copy, record, text: [...new TextDecoder().decode(await this.#ports.blobs.read(text))].slice(record.start, record.end).join("") })));
  }
}
