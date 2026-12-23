// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { type BlobRef, EVENT_TYPES, type EventType, type LedgerEvent, type Sha256, type WorkManifest } from "@keraia/schema";
import { foldEvents, sha256 } from "../../src/core/index.ts";
import { OriginIndex, workHistory, workTraces } from "../../src/workspace/index.ts";

const MINUTE = 60_000;
const START = Date.UTC(2026, 11, 3, 10, 0, 0);

/** A ledger of which only the parts about `work/` are real. Times are minutes from its beginning. */
class Story {
  readonly events: LedgerEvent[] = [];
  readonly #blobs = new Map<Sha256, Uint8Array>();
  #count = 0;

  blob(content: string): BlobRef {
    // Like the store, a new name for every storing of private bytes.
    const ref: BlobRef = { sha256: sha256(`${this.#count++}:${content}`), class: "work" };
    this.#blobs.set(ref.sha256, new TextEncoder().encode(content));
    return ref;
  }
  list(...contents: string[]): BlobRef {
    return this.blob(JSON.stringify(contents.map((content): WorkManifest[number] => ({ path: `${content}.pdf`, sha256: sha256(content), bytes: content.length }))));
  }
  lose({ sha256: hash }: BlobRef): BlobRef { this.#blobs.delete(hash); return { sha256: hash, class: "work" }; }
  at(minute: number, type: EventType, data: object = {}): this {
    this.events.push({ seq: this.events.length, ts: new Date(START + minute * MINUTE).toISOString(), type, data } as unknown as LedgerEvent);
    return this;
  }

  session(minute: number, ...work: string[]): this { return this.at(minute, "workspace.observed", { manifest: this.list(...work), changes: [], at: "session_start" }); }
  begin(minute: number, run: string, ...work: string[]): this { return this.at(minute, "exec.started", { run, before: this.list(...work) }); }
  end(minute: number, run: string, ...work: string[]): this { return this.at(minute, "exec.completed", { run, after: this.list(...work), changed: [] }); }
  recovery(minute: number, run: string | undefined, ...work: string[]): this { return this.at(minute, "workspace.observed", { manifest: this.list(...work), changes: [], at: "recovery", ...(run && { run }) }); }
  write(minute: number, content: string, { by = "ws_write", before }: { by?: string; before?: string } = {}): this {
    return this.at(minute, "workspace.written", { path: "x", before: before === undefined ? null : this.blob(before), blob: this.blob(content), by });
  }

  /** The verdict about a file with this content that was last changed at this minute, asked for in minute `now`. */
  async judge(content: string, changedAt: number, { now = 1_000, present = [] }: { now?: number; present?: string[] | null } = {}): Promise<string> {
    const state = foldEvents(this.events, workTraces);
    const index = new OriginIndex(async ({ sha256: hash }) => this.#blobs.get(hash) ?? Promise.reject(new Error("missing")));
    await index.learn(state.traces);
    const finding = index.judge({ sha256: sha256(content), changedAt: START + changedAt * MINUTE }, state, { present: present ? new Set(present.map((one) => sha256(one))) : undefined, now: START + now * MINUTE });
    return finding.verdict;
  }
}

describe("WORK-05 where a file comes from", () => {
  test("WORK-05 without an agent, and outside of its commands, a file passes", async () => {
    assert.equal(await new Story().session(0, "paper").judge("paper", 5), "pass", "nobody but the person had been able to put it into work/");
    const story = new Story().session(0).begin(10, "r").end(20, "r", "made");
    for (const minute of [-5, 5, 25]) assert.equal(await story.judge("paper", minute), "pass", String(minute));
  });

  test("WORK-05 (a) moved out of work/ while a command ran: nobody can say", async () => {
    const running = new Story().session(0).begin(10, "r");
    assert.equal(await running.judge("paper", 12), "inconclusive");
    assert.equal(await running.judge("paper", 12, { present: null }), "inconclusive");
    const ended = new Story().session(0).begin(10, "r").end(20, "r", "other");
    assert.equal(await ended.judge("paper", 12), "inconclusive");
    assert.equal(await ended.judge("paper", 20), "inconclusive", "the last moment counts");
    assert.equal(await ended.judge("paper", 10), "inconclusive", "and so does the first");
    assert.equal(await ended.judge("paper", 10 - 1 / 60), "inconclusive", "the clock of a file system is coarse");
    assert.equal(await ended.judge("paper", 21), "pass", "copied again while no command runs");
  });

  test("WORK-05 (b) the server died, and the file was moved before the next start: nobody can say", async () => {
    const story = new Story().session(0).begin(10, "r").recovery(60, "r");
    assert.equal(await story.judge("paper", 40), "inconclusive");
    assert.equal(await story.judge("paper", 61), "pass");
    assert.equal(await new Story().session(0).begin(10, "r").judge("paper", 40), "inconclusive", "nobody has looked since");
  });

  test("WORK-05 (c) events were lost, with those of a run perhaps: nobody can say", async () => {
    const lost = { removedBytes: 1, removedSha256: sha256("x"), lost: { from: 1, head: { seq: 1, hash: sha256("x") } } };
    const story = new Story().session(0).at(5, "session.paused").at(100, "ledger.recovered", lost);
    assert.equal(await story.judge("paper", 50), "inconclusive");
    assert.equal(await story.judge("paper", 101), "inconclusive", "and as long as nobody has looked");
    story.recovery(110, undefined);
    assert.equal(await story.judge("paper", 50), "inconclusive");
    assert.equal(await story.judge("paper", 111), "pass");
    assert.equal(await story.judge("paper", 4), "pass", "from before the last event that is left");
    assert.equal(await new Story().session(0).at(5, "session.paused").recovery(110, undefined).judge("paper", 50), "inconclusive", "a backup was restored: the first look says so");
    const torn = new Story().session(0).at(5, "session.paused").at(100, "ledger.recovered", { removedBytes: 1, removedSha256: sha256("x") });
    assert.equal(await torn.judge("paper", 50), "pass", "a command that was never confirmed has not begun");
  });

  test("WORK-05 (d) a paper that was in library/ before the agent copied it passes, in both orders", async () => {
    const story = new Story().session(0).begin(10, "r").end(20, "r", "paper", "made");
    assert.equal(await story.judge("paper", 5), "pass");
    assert.equal(await story.judge("made", 25), "fail", "the other way round");
    assert.equal(await story.judge("made", 15), "fail");
    story.begin(30, "s", "paper", "made").end(40, "s", "paper", "made");
    assert.deepEqual([await story.judge("paper", 5), await story.judge("paper", 25), await story.judge("made", 35)], ["pass", "fail", "fail"], "the first time counts");
  });

  test("WORK-05 what the person had put into work/ before the agent could write is not the agent's", async () => {
    const story = new Story().session(0, "paper").begin(10, "r", "paper").end(20, "r", "paper");
    assert.equal(await story.judge("paper", 25), "pass");
    assert.equal(await new Story().session(0).write(5, "note", { before: "paper" }).judge("paper", 30), "pass");
    assert.equal(await new Story().session(0).begin(1, "r").end(2, "r").write(5, "note", { before: "paper" }).judge("paper", 30), "fail", "afterwards nobody knows");
  });

  test("WORK-05 a clock that was set back gives no file an excuse", async () => {
    // The agent makes the file at 20, then somebody sets the clock to 5 and copies the file at 6.
    const story = new Story().session(0).begin(10, "r").end(20, "r", "made");
    assert.equal(await story.judge("made", 6, { now: 7 }), "inconclusive");
    story.at(8, "session.paused");
    assert.equal(await story.judge("made", 9, { now: 10 }), "fail");
    const running = new Story().session(0).begin(10, "r").at(5, "session.paused");
    assert.equal(await running.judge("paper", 6, { now: 7 }), "inconclusive");
    running.end(7, "r");
    assert.equal(await running.judge("paper", 6, { now: 8 }), "inconclusive");
  });
});

test("WORK-02 a file in work/ that no recorded act explains counts as the agent's", async () => {
  const story = new Story().session(0).begin(10, "r").end(20, "r");
  assert.equal(await story.judge("late", 30, { present: ["late"] }), "fail", "seen for the first time by the import itself");
  story.session(40, "late");
  assert.equal(await story.judge("late", 45), "fail");
  assert.equal(await story.judge("paper", 45, { present: null }), "inconclusive", "nobody can list work/");
});

test("WORK-04 what an interrupted command has left is the agent's", async () => {
  const story = new Story().session(0).begin(10, "r").recovery(60, "r", "made");
  assert.equal(await story.judge("made", 70), "fail");
  assert.equal(await story.judge("made", 5), "pass");
});

test("WORK-18 a file is recognised by its content, whatever the name of the stored bytes", async () => {
  const story = new Story().session(0).write(5, "written").write(6, "edited", { by: "ws_edit" });
  assert.deepEqual([await story.judge("written", 10), await story.judge("edited", 10), await story.judge("else", 10)], ["fail", "fail", "pass"]);
});

test("WORK-05 a list that cannot be read proves nothing for any file", async () => {
  const story = new Story().session(0);
  story.at(10, "exec.started", { run: "r", before: story.list() }).at(20, "exec.completed", { run: "r", after: story.lose(story.list("made")), changed: [] });
  assert.equal(await story.judge("made", 30), "inconclusive");
  assert.equal(await story.judge("paper", -10), "pass", "older than anything of the agent");
});

test("every event moves the time of the traces", () => {
  assert.deepEqual(Object.keys(workTraces.on).sort(), [...EVENT_TYPES].sort());
});

describe("the history of a file", () => {
  test("has every version, who made it, and what a tool has replaced", () => {
    const story = new Story();
    const [first, human, agent] = [story.blob("first"), story.blob("human"), story.blob("agent")];
    story.at(0, "workspace.observed", { manifest: story.list(), changes: [{ path: "a", before: null, after: first }], at: "session_start" });
    story.at(1, "exec.started", { run: "r", before: story.list() });
    story.at(2, "exec.completed", { run: "r", after: story.list(), changed: [{ path: "a", before: first, after: null }] });
    story.at(3, "workspace.written", { path: "a", before: human, blob: agent, by: "ws_write" });
    story.at(4, "workspace.observed", { manifest: story.list(), changes: [{ path: "a", before: agent, after: first }], at: "recovery", run: "s" });
    const state = foldEvents(story.events, workHistory);
    assert.deepEqual(state.files.get("a")!.map(({ seq, by, blob, run }) => [seq, by, blob?.sha256, run]), [
      [0, "unknown", first.sha256, undefined], [2, "shell", undefined, "r"], [3, "unknown", human.sha256, undefined], [3, "ws_write", agent.sha256, undefined], [4, "interrupted_run", first.sha256, "s"],
    ]);
    assert.deepEqual([state.open, state.written.length, state.seq], [undefined, 0, 4]);
  });

  test("a command is open until the next complete list, whoever made it", () => {
    const story = new Story().begin(0, "r").write(1, "x");
    const state = foldEvents(story.events, workHistory);
    assert.deepEqual([state.open?.run, state.written.length], ["r", 1]);
    assert.equal(foldEvents(new Story().begin(0, "r").begin(1, "s").events, workHistory).open?.run, "s");
  });
});
