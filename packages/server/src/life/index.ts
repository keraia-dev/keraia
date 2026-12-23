// SPDX-License-Identifier: AGPL-3.0-only

// LIFE. State of the server, the order in which it ends, and what it looks at while it runs. What belongs to the process
// itself, signals and exit codes, is in ../run.ts.

import { factsOf } from "../fault.ts";
import type { Limits } from "../limits.ts";
import type { ServerStatus } from "../contract/index.ts";
import { type Leaving, type Life, type ReadOnlyReason, STAGES, type Stage, WORK_STAGES, type WarningCode } from "../ports/index.ts";
import type { Seams } from "../seams.ts";
import { LoadGauge, SAMPLE_MS } from "./load.ts";

/** Fixed sentences, for the same reason as in codes.ts. */
const WARNINGS: Record<WarningCode, string> = {
  sandbox_unavailable: "There is no working sandbox here: the shell is off, files are read without protection, and what comes of it cannot be released.",
  durability_os: "The drive does not confirm writes. A power cut can lose the last events.",
  folder_not_private: "Others can read the project folder.",
  synced_folder: "The project lies in a folder that is synchronised.",
  restart_needed: "The settings or the program have changed since the server started.",
  disk_low: "The disk is almost full. Free space on it, outside of the .keraia folder. If the server only reads by then, restart it afterwards. Everything that was recorded is kept.",
  server_busy: "The server is slow to answer.",
  index_rebuilding: "The index is being rebuilt.",
  worker_unavailable: "The program that reads documents cannot be started.",
  provider_unreachable: "A model provider cannot be reached.",
  clock_behind: "The clock of this computer shows a time before the last event. What is recorded now gets a wrong time.",
  log_unwritable: "The log of the server cannot be written. The server goes on without it.",
};

/** WRITER-12 asks that a folder that is gone is noticed within 5 s. */
export const WATCH_MS = 5_000;
/** At a place that is not ours any more there is nothing to read and nothing to restart. */
const NOTHING_LEFT: ReadonlySet<ReadOnlyReason> = new Set<ReadOnlyReason>(["project_moved", "project_gone"]);

export interface LifeDeps extends Pick<Seams, "clock" | "steps" | "log"> {
  readonly limits: Pick<Limits, "stopMs" | "stopAfterKillMs">;
  /** Bytes this process holds. Without it only the delay of timers counts as load. */
  readonly memory?: () => number;
}

/** What only the process itself may ask for (run.ts). For everybody else it is a `Life`. */
export interface ServerLife extends Life {
  /** A stop before `ready`: the start fails at its next `progress` or at `ready`, and app.ts closes what it has opened. */
  interrupt(): void;
  /**
   * No more waiting: ends the processes, takes leave of the streams and resolves, within `stopAfterKillMs`. The lock is
   * not given back, because work that did not end could still commit. The process has to exit now.
   */
  abandon(): Promise<void>;
}

/** The start did not fail; somebody ended it. */
export class StartInterrupted extends Error {
  override readonly name = "StartInterrupted";
}

type Hook = (why: Leaving) => Promise<void> | void;

export function createLife({ clock, steps, log, limits, memory = () => 0 }: LifeDeps): ServerLife {
  let status: ServerStatus = { state: "starting", warnings: [], upstreams: [] };
  const listeners: ((status: ServerStatus) => void)[] = [];
  const hooks = new Map<Stage, Hook[]>(STAGES.map((stage) => [stage, []]));
  const ending = new Map<Stage, Promise<void>>();
  const load = new LoadGauge();
  let working: Promise<void> = Promise.resolve();
  let stopping: (PromiseWithResolvers<void> & { readonly why: Leaving }) | undefined;
  let abandoned: Promise<void> | undefined;

  let held = 0;
  /** Linux keeps the number in a file, and without a free descriptor nobody can read it. The last one stands until then (LIFE-09). */
  function bytesHeld(): number {
    try {
      held = memory();
    } catch {
      // A server that ended for this would take everybody's work with it, only because too many clients had come.
    }
    return held;
  }

  /** A listener that fails must not keep the server from stopping. */
  function set(next: ServerStatus): void {
    status = next;
    for (const listener of listeners) {
      try {
        listener(status);
      } catch (error) {
        log.write("error", "listener_failed", factsOf(error));
      }
    }
  }

  function enterStopping(): void {
    const { progress: _, reason: __, ...rest } = status;
    if (rest.state !== "stopping") set({ ...rest, state: "stopping" });
  }

  /** Each hook runs once, whoever comes first; whoever comes later waits for it as well. */
  function end(stage: Stage, why: Leaving): Promise<void> {
    const ends = hooks.get(stage)!.splice(0).map(async (hook) => {
      try {
        await hook(why);
      } catch (error) {
        log.write("error", "stop_hook_failed", { stage, ...factsOf(error) });
      }
    });
    const all = Promise.all([ending.get(stage), ...ends]).then(() => {});
    ending.set(stage, all);
    return all;
  }

  async function leave(stages: readonly Stage[], why: Leaving): Promise<void> {
    for (const stage of stages) {
      await steps.reach(`stop.${stage}`);
      // Work that did not end could still commit, so the lock is not given back.
      if (abandoned) return;
      const ended = end(stage, why);
      // Everything accepted has been answered by now and the socket is closed. What is left are clients that have
      // connected and say nothing, and Bun waits for them for ever [measured]. Nobody else does.
      await (stage === "listener" ? atMost(limits.stopAfterKillMs, ended) : ended);
    }
  }

  const atMost = (ms: number, work: Promise<void>): Promise<void> => new Promise((resolve) => {
    const cancel = clock.after(ms, resolve);
    void work.then(() => { cancel(); resolve(); });
  });

  function stop(why: "stopping" | "restarting"): Promise<void> {
    if (stopping) return stopping.promise;
    // Before anybody hears of it, because a listener may ask for the same stop.
    const { promise, resolve, reject } = stopping = { ...Promise.withResolvers<void>(), why };
    enterStopping();
    let ended = false;
    const cancel = clock.after(limits.stopMs, async () => {
      // After a sleep of the machine this timer may be ahead of the end it waits for.
      await clock.turn();
      if (!ended) await abandon();
    });
    working.then(() => leave(STAGES, why)).finally(() => { ended = true; cancel(); }).then(() => { if (!abandoned) resolve(); }, reject);
    return promise;
  }

  function abandon(): Promise<void> {
    return abandoned ??= (async () => {
      const why = stopping?.why ?? "stopping";
      log.write("warn", "stop_abandoned");
      // Without `bye` the clients would take this for a crash and start the server again.
      await atMost(limits.stopAfterKillMs, Promise.all([end("processes", why), end("streams", why)]).then(() => {}));
      stopping?.reject(new Error("the server did not stop in time"));
    })();
  }

  function watch(look: () => Promise<void> | void): void {
    clock.after(WATCH_MS, async () => {
      if (status.state === "stopping") return;
      try {
        if (status.state !== "starting") await look();
      } catch (error) {
        log.write("error", "watch_failed", factsOf(error));
      }
      watch(look);
    });
  }

  function measure(): void {
    const due = clock.monotonic() + SAMPLE_MS;
    clock.after(SAMPLE_MS, () => {
      if (status.state === "stopping") return;
      const before = load.level;
      load.sample(clock.monotonic() - due, bytesHeld());
      if (load.level !== before) log.write("warn", "load_changed", { level: load.level });
      // Below it, nothing gives way that a person would miss.
      warn("server_busy", load.yields("jobs"));
      measure();
    });
  }

  function warn(code: WarningCode, on: boolean): void {
    const others = status.warnings.filter((warning) => warning.code !== code);
    if (on === (others.length < status.warnings.length)) return;
    set({ ...status, warnings: on ? [...others, { code, message: WARNINGS[code] }] : others });
  }

  return {
    get status() { return status; },
    onChange(listener) { listeners.push(listener); },
    onLeaving(stage, hook) { hooks.get(stage)!.push(hook); },
    onWatch: watch,
    yields: (work) => load.yields(work),
    warn,
    progress(done, total) {
      if (status.state === "stopping") throw new StartInterrupted();
      if (status.state !== "starting") throw new Error("progress belongs to the start");
      set({ ...status, progress: { done, total } });
    },
    ready() {
      if (status.state === "stopping") throw new StartInterrupted();
      if (status.state !== "starting") return;
      const { progress: _, ...rest } = status;
      set({ ...rest, state: "ready" });
      measure();
    },
    upstream(kind, name, state) {
      const others = status.upstreams.filter((upstream) => upstream.kind !== kind || upstream.name !== name);
      set({ ...status, upstreams: state ? [...others, { kind, name, ...state }] : others });
      warn("provider_unreachable", status.upstreams.some((upstream) => upstream.kind === "provider" && upstream.state === "unreachable"));
    },
    degrade(why) {
      if (status.state !== "ready") return working;
      set({ ...status, state: "read_only", reason: why });
      working = leave(WORK_STAGES, why);
      // The stop waits for `working`; who has to exit hears of it through `onChange`.
      if (NOTHING_LEFT.has(why)) stop("stopping").catch(() => {});
      return working;
    },
    interrupt() {
      if (status.state === "starting") enterStopping();
    },
    stop,
    abandon,
  };
}
