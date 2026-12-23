// SPDX-License-Identifier: AGPL-3.0-only

// The answers of the registries, kept between runs. An answer is on disk before anything rests on it, so a check that
// was killed goes on where it was. Everything here may be deleted at any time.

import { Database } from "bun:sqlite";
import { readFileSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { BlobStore, ensureDirectory } from "@keraia/kernel/core";
import { type Answer, readAnswer } from "@keraia/kernel/registry";
import { FetchRecord, type RegistryName, check } from "@keraia/schema";

const REGISTRIES: readonly RegistryName[] = ["crossref", "openalex", "dblp", "arxiv", "datacite", "doi.org"];
const POLL_MS = 500;

export class AnswerCache {
  readonly blobs: BlobStore;
  /** For `createNet`, which files every answer here by its URL. */
  readonly http: string;
  readonly #blobs: string;
  readonly #turn: Database | undefined;

  private constructor(folder: string, turn: Database | undefined) {
    this.http = join(folder, "answers", "http");
    this.#blobs = join(folder, "answers", "blobs");
    this.blobs = new BlobStore(this.#blobs);
    this.#turn = turn;
  }

  /**
   * Waits for its turn, unless nobody will be asked: two checks side by side would ask every registry twice as fast as
   * it allows. The lock is one of the system, so it ends with the process, however that ends.
   */
  static async open(folder: string, { offline, wait }: { offline: boolean; wait: (ms: number) => Promise<unknown> }): Promise<AnswerCache> {
    ensureDirectory(join(folder, "answers", "http"));
    ensureDirectory(join(folder, "answers", "blobs"));
    if (offline) return new AnswerCache(folder, undefined);
    const turn = new Database(join(folder, "answers", "turn.sqlite"));
    try {
      for (;;) {
        try {
          turn.run("BEGIN EXCLUSIVE");
          return new AnswerCache(folder, turn);
        } catch (error) {
          if ((error as { code?: unknown }).code !== "SQLITE_BUSY") throw error;
          await wait(POLL_MS);
        }
      }
    } catch (error) {
      turn.close();
      throw error;
    }
  }

  /**
   * Every stored answer. They are read here and not by `net`, which looks for whole requests: a second run puts the DOIs
   * into other requests than the first and would ask for them again.
   */
  read(): Answer[] {
    return this.#records().flatMap(({ record }) => {
      try {
        const bytes = this.blobs.get({ sha256: record.sha256, class: "public" });
        for (const registry of REGISTRIES) {
          const answer = readAnswer({ registry, fetch: { ...record, cached: true, body: { sha256: record.sha256, class: "public" } } }, bytes);
          // What cannot be read today counts as never answered, or nobody would ask again.
          if (answer) return answer.silence === undefined ? [answer] : [];
        }
      } catch {
        // Lost or damaged: it will be asked for again.
      }
      return [];
    });
  }

  /** Drops what was answered up to this time. Only for the one whose turn it is. */
  prune(until: number): void {
    const kept = new Set<string>();
    for (const { path, record } of this.#records()) {
      if (Date.parse(record.at) <= until) rmSync(path, { force: true });
      else kept.add(record.sha256.slice(7));
    }
    const all = join(this.#blobs, "sha256");
    for (const start of list(all)) {
      for (const rest of list(join(all, start))) if (!kept.has(start + rest)) rmSync(join(all, start, rest), { force: true });
    }
  }

  close(): void { this.#turn?.close(); }

  #records(): { path: string; record: Exclude<FetchRecord, { outcome: "undetermined" }> }[] {
    return list(this.http).filter((name) => /^[0-9a-f]{64}\.json$/.test(name)).flatMap((name) => {
      const path = join(this.http, name);
      try {
        const found = check(FetchRecord, (JSON.parse(readFileSync(path, "utf8")) as { record?: unknown }).record);
        return found.ok && found.value.outcome !== "undetermined" ? [{ path, record: found.value }] : [];
      } catch {
        return [];
      }
    });
  }
}

function list(folder: string): string[] {
  try {
    return readdirSync(folder);
  } catch {
    return [];
  }
}
