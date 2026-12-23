// SPDX-License-Identifier: AGPL-3.0-only

// STREAM. The way from a durable event to every client.
//
// The ledger is the only source. `onDurable` says that there is something new and is not asked what: the pump reads on
// from the last event it has published, so events that are announced twice, late or in another order change nothing.
// The ring keeps the last frames only so that they are encoded once for everybody.

import type { LedgerEvent, LedgerPosition, Ulid } from "@keraia/schema";
import { refuse } from "../codes.ts";
import { API_VERSION, type Affected, type HelloFrame, type StreamFrame } from "../contract/index.ts";
import { factsOf } from "../fault.ts";
import type { Limits } from "../limits.ts";
import { type BlobFiles, type Feed, type History, type Life, type Module, type Queries, type Writer, cursorOf, parseCursor } from "../ports/index.ts";
import type { Seams } from "../seams.ts";
import { Present, progressFrame } from "./activity.ts";
import { encodeFrame } from "./encode.ts";
import { textOf, viewOf, withheld } from "./event-views.ts";
import { feedFacts } from "./facts.ts";
import { Follower, type Source } from "./follower.ts";
import { LabelWatch } from "./labels.ts";
import { type AttemptText, LiveTexts } from "./live-text.ts";
import { Ring, type SharedFrame } from "./ring.ts";
import { Slots } from "./slots.ts";

export interface StreamDeps extends Pick<Seams, "clock" | "log" | "steps"> {
  readonly history: History;
  readonly blobs: Pick<BlobFiles, "read">;
  readonly writer: Pick<Writer, "onDurable">;
  readonly life: Pick<Life, "onLeaving" | "onChange" | "status" | "yields">;
  readonly queries: Pick<Queries, "projection">;
  readonly project: Ulid;
  readonly instance: Ulid;
  readonly limits: Limits;
}

/** A client that takes nothing any more must not hold up the stop. */
const FAREWELL_MS = 1_000;

export function createStream({ clock, log, steps, history, blobs, writer, life, queries, project, instance, limits }: StreamDeps): Feed & Module {
  const { streams, heartbeatMs, frameBytes } = limits.published;
  const followers = new Set<Follower>();
  const live = new Set<Follower>();
  const ring = new Ring(limits.bufferedFrames);
  const slots = new Slots(limits.replays);
  const present = new Present();
  /** `seq` of the last event in the ring. */
  let published = history.head.seq;
  let pumping: Promise<void> | undefined;
  /** Frames that are no facts, each behind the event that was the last one when it was made. */
  let passing: { after: number; frame: SharedFrame }[] = [];
  /** Texts whose end is recorded and not published yet. */
  const ended = new Map<number, AttemptText>();
  /** Events that could not be shown, so that a replay does not say it again. */
  const reported = new Set<number>();
  let allGone: (() => void) | undefined;

  const labels = new LabelWatch({ history, clock, most: limits.affectedClaims, failed: (document, error) => log.write("error", "labels_failed", { document, ...factsOf(error) }) });
  const texts = new LiveTexts({
    clock, deltaMs: limits.deltaMs, deltaBytes: limits.deltaBytes, yields: () => life.yields("live"), released: notify,
    opened: (key) => history.read((state) => {
      const session = state.of(feedFacts).open.get(key);
      return session === undefined ? undefined : { session, head: state.head.seq };
    }),
  });

  function notify(): void {
    for (const follower of live) follower.notify();
  }

  // ---- frames

  function report(code: string, { seq, type }: LedgerEvent, error: unknown): void {
    if (reported.has(seq)) return;
    reported.add(seq);
    log.write("error", code, { seq, type, ...factsOf(error) });
  }

  function encodeEvent(event: LedgerEvent, text: string | undefined, affected: Affected | undefined): Uint8Array {
    const encode = (data: ReturnType<typeof viewOf>) => encodeFrame({ event: "ledger", id: cursorOf(event), data });
    /** The list of claims gets what room the view has left. */
    const withClaims = (view: (affected?: Affected) => ReturnType<typeof viewOf>): Uint8Array => {
      const bytes = encode(view());
      if (bytes.length > frameBytes) throw new RangeError("the view is larger than a frame");
      if (!affected) return bytes;
      const count = Math.min(affected.claims.length, Math.max(0, Math.floor((frameBytes - bytes.length - 64) / CLAIM_BYTES)));
      return encode(view({ claims: affected.claims.slice(0, count), more: affected.more || count < affected.claims.length }));
    };
    try {
      return history.read((state) => withClaims((claims) => viewOf(event, text, state.of(feedFacts), claims)));
    } catch (error) {
      report("view_failed", event, error);
      return withClaims((claims) => withheld(event, claims));
    }
  }

  /** At once, or after a text was read that the view shows. */
  function frameOf(event: LedgerEvent, more: Pick<SharedFrame, "ends"> & { affected?: Affected | undefined } = {}): SharedFrame | Promise<SharedFrame> {
    const frame = (text?: string): SharedFrame => ({ bytes: encodeEvent(event, text, more.affected), at: { seq: event.seq, hash: event.hash }, ends: more.ends });
    let blob: ReturnType<typeof textOf>;
    try {
      blob = textOf(event);
    } catch {
      // The view fails for the same reason, and says so.
    }
    if (!blob) return frame();
    return blobs.read(blob).then((bytes) => new TextDecoder().decode(bytes), (error: unknown) => {
      report("text_unreadable", event, error);
      return undefined;
    }).then(frame);
  }

  /** Events after `seq`. If the ledger had a hole, a client that goes by the highest number would never learn of it. */
  function after(seq: number, bytes: number): readonly LedgerEvent[] {
    const events = history.after(seq, bytes);
    if (events.some((event, index) => event.seq !== seq + 1 + index)) throw new Error("the ledger was read with a gap");
    return events;
  }

  // ---- the pump: from the ledger into the ring, while somebody is live

  function stir(): void {
    if (pumping) return;
    if (live.size === 0) return forget();
    pumping = pump().catch((error: unknown) => {
      // Whoever comes back goes on from the last event it has.
      log.write("error", "feed_failed", factsOf(error));
      for (const follower of [...live]) follower.cut();
    }).finally(() => {
      pumping = undefined;
      // Something may have come after the last look.
      if (live.size === 0) forget();
      else if (passing.length > 0 || history.head.seq !== published) stir();
    });
  }

  /** Nobody is live, and whoever will be reads the ledger first. */
  function forget(): void {
    passing = [];
    ended.clear();
    labels.drop();
    ring.clear();
  }

  async function pump(): Promise<void> {
    for (;;) {
      // Neither a command nor its answer waits for this. What was recorded meanwhile is handled together.
      await clock.turn();
      const events = after(published, Infinity);
      if (live.size === 0 || (events.length === 0 && passing.length === 0)) return;
      labels.follow(events);
      for (const [index, event] of events.entries()) {
        showPassing(event.seq);
        const frame = frameOf(event, { affected: labels.take(event.seq), ends: ended.get(event.seq) });
        ended.delete(event.seq);
        ring.push(frame instanceof Promise ? await frame : frame);
        published = event.seq;
        if ((index + 1) % limits.sliceEvents === 0) {
          notify();
          await clock.turn();
        }
        if (live.size === 0) return;
      }
      showPassing(Infinity);
      notify();
    }
  }

  /** Moves the frames that belong before event `seq` into the ring. */
  function showPassing(seq: number): void {
    const due = passing.findIndex(({ after }) => after >= seq);
    for (const { frame } of passing.splice(0, due === -1 ? passing.length : due)) ring.push(frame);
  }

  function show(frame: StreamFrame, subject: string, isPassing = false): void {
    if (live.size === 0) return;
    const bytes = encodeFrame(frame);
    if (bytes.length > frameBytes) return log.write("error", "frame_too_large", { event: frame.event });
    passing.push({ after: history.head.seq, frame: { bytes, subject: `${frame.event}:${subject}`, passing: isPassing } });
    stir();
  }

  // ---- connections

  const source: Source = {
    ring, texts,
    get head() { return history.head; },
    async replay(seq) {
      // The first event needs no place, and with it a client that has to wait has a position that a heartbeat can name.
      if (seq < 0) return Promise.all(after(seq, 1).map((event) => frameOf(event)));
      return slots.run(async () => {
        await steps.reach("stream.replay");
        const frames: SharedFrame[] = [];
        let bytes = 0;
        for (const event of after(seq, limits.replayBatchBytes)) {
          const made = frameOf(event);
          const frame = made instanceof Promise ? await made : made;
          frames.push(frame);
          if ((bytes += frame.bytes.length) >= limits.replayBatchBytes) break;
        }
        // Between two batches everybody else has a turn.
        await clock.turn();
        return frames;
      });
    },
    async join(follower, at) {
      await steps.reach("stream.replayed");
      // While somebody is live, the pump goes on comparing with what it knows. To learn anew would hide from them what it has not looked at yet.
      if (live.size === 0) await labels.prepare();
      await steps.reach("stream.join");
      if (history.head.seq !== at.seq || !followers.has(follower)) return undefined;
      // For nobody the ring stood still. Otherwise the pump knows best how far it is.
      if (live.size === 0 && !pumping) published = at.seq;
      live.add(follower);
      steps.pass("stream.joined");
      return { next: ring.end, present: [{ event: "status", data: life.status }, ...present.frames] };
    },
    part(follower) { live.delete(follower); },
  };

  function open(after: string, signal: AbortSignal): Response {
    const { head } = history;
    const from: LedgerPosition | undefined = after === "start" ? { seq: -1, hash: head.hash } : history.find(after);
    if (!from) throw refuse("history_diverged", { head: cursorOf(head) });
    if (followers.size >= streams) throw refuse("too_many_streams", { limit: streams });
    const answer = (body: ReadableStream<Uint8Array>) => new Response(body, { headers: { "Content-Type": "text/event-stream; charset=utf-8" } });
    // Gone before we could answer: nobody would ever tell us again.
    if (signal.aborted) return answer(new ReadableStream({ start: (controller) => controller.close() }));
    const hello: HelloFrame = {
      event: "hello",
      data: { api: `${API_VERSION.major}.${API_VERSION.minor}`, projection: queries.projection, project, instance, head: cursorOf(head), heartbeatMs },
    };
    const leave = () => follower.cut();
    const follower = new Follower({
      source, clock, heartbeatMs, hello, from, stalledMs: limits.stalledConnectionMs, batchBytes: limits.replayBatchBytes,
      onEnd() {
        signal.removeEventListener("abort", leave);
        followers.delete(follower);
        if (followers.size === 0) allGone?.();
      },
    });
    followers.add(follower);
    signal.addEventListener("abort", leave, { once: true });
    return answer(follower.body);
  }

  writer.onDurable(({ events }) => {
    // At once, because nothing may be added to a text after its end.
    for (const { type, seq, data } of events) {
      const text = type === "model.responded" ? texts.end(data) : undefined;
      if (text && live.size > 0) ended.set(seq, text);
    }
    stir();
  });
  life.onChange((status) => show({ event: "status", data: status }, ""));
  life.onLeaving("streams", async (why) => {
    if (followers.size === 0) return;
    const gone = new Promise<void>((resolve) => { allGone = resolve; });
    const cancel = clock.after(FAREWELL_MS, () => { for (const follower of [...followers]) follower.cut(); });
    while (pumping && followers.size > 0) await Promise.race([pumping, gone]);
    for (const follower of [...followers]) follower.leave(why === "restarting" ? why : "stopping");
    await gone;
    cancel();
  });

  return {
    text: (part) => texts.add(part),
    unfinished: (session) => [...texts].findLast((text) => text.session === session)?.view,
    progress: (data) => show(progressFrame(data), data.call ?? data.invocation ?? data.session, true),
    session: (data) => show(present.session(data), data.session),
    activity: (session) => present.activity(session),
    job: (data) => show(present.job(data), data.job),
    routes: {
      streamEvents: {
        respond({ params, headers, signal }) {
          const after = headers.get("last-event-id") ?? params.after;
          if (after === undefined || (after !== "start" && !parseCursor(after))) throw refuse("invalid_cursor");
          return open(after, signal);
        },
      },
    },
  };
}

/** Room for one claim of `affected`. */
const CLAIM_BYTES = 256;
