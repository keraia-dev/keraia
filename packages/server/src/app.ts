// SPDX-License-Identifier: AGPL-3.0-only

// The composition root: the only file that knows more than one module. It creates them in the order of a start
// (catalogue 6.1), hands each what it needs, and holds nothing itself. No module reads a global or a constant of
// another one, so a test replaces any of them through `parts`.

import { dirname } from "node:path";
import { createModelCalls } from "@keraia/host/calls";
import { newUlid } from "@keraia/kernel/core";
import { createAudit } from "./audit/index.ts";
import { createBuild } from "./build/index.ts";
import { createOutputs } from "./build/outputs.ts";
import { createBundle } from "./bundle/index.ts";
import { createCommands } from "./commands/index.ts";
import type { OperationId } from "./contract/index.ts";
import { factsOf } from "./fault.ts";
import { createHttp } from "./http/index.ts";
import { createRawAnswers } from "./http/raw.ts";
import { redacted, redactorOf } from "./http/redact.ts";
import { createJobs } from "./jobs/index.ts";
import { capabilitiesOf, healthOf } from "./life/about.ts";
import { createLife } from "./life/index.ts";
import { stayReachable } from "./life/reach.ts";
import { LIMITS, type Limits } from "./limits.ts";
import { type Outside, type Surroundings, createOutside } from "./outside/index.ts";
import { OWNERS, type Owner } from "./owners.ts";
import type { About, Changeover, Commands, Consent, Core, CreateModule, Held, Http, Life, ModelCalls, Module, ReadOnlyReason, Records, Recovery, Room, Routes, Site, Start, TcpOptions } from "./ports/index.ts";
import { createQueries } from "./read/index.ts";
import { createProjections } from "./read/projections.ts";
import { createRelease } from "./release/index.ts";
import { createReview } from "./review/index.ts";
import type { Seams } from "./seams.ts";
import { createSessions } from "./sessions/index.ts";
import { createSettings } from "./settings/index.ts";
import { createSources } from "./sources/index.ts";
import { createStart, registerFolder } from "./start/index.ts";
import { createStream } from "./stream/index.ts";
import { createWorkspace } from "./workspace/index.ts";
import { acquire } from "./writer/index.ts";

type Extra = Exclude<Owner, "app" | "commands" | "stream" | "jobs">;

type Changeable<T> = { -readonly [Key in keyof T]: T[Key] };

/** Every part of the server. Each entry is what the folder of that module exports. */
export interface Parts {
  createStart: typeof createStart;
  acquire: typeof acquire;
  createLife: typeof createLife;
  createHttp: typeof createHttp;
  createCommands: typeof createCommands;
  createQueries: typeof createQueries;
  createStream: typeof createStream;
  createJobs: typeof createJobs;
  createOutputs: typeof createOutputs;
  createCalls(ports: Omit<Core, "calls" | "tools" | "offered" | "prompts" | "bundles">): ModelCalls & Pick<Module, "recovery">;
  /** A test gives the ports themselves. */
  outside: Outside | ((surroundings: Surroundings) => Outside);
  modules: Readonly<Record<Extra, CreateModule>>;
}

const PARTS: Parts = {
  createStart, acquire, createLife, createHttp, createCommands, createQueries, createStream, createJobs, createOutputs, outside: createOutside,
  createCalls: (ports) => createModelCalls(ports, ports.limits),
  modules: {
    read: createProjections, http: createRawAnswers, sessions: createSessions, sources: createSources, workspace: createWorkspace, settings: createSettings, review: createReview, audit: createAudit,
    build: createBuild, release: createRelease, bundle: createBundle,
  },
};

export interface ServerOptions {
  /** Any spelling of the path of the project folder. */
  readonly folder: string;
  readonly version: string;
  /** Off by default. The socket is there in any case. */
  readonly tcp?: TcpOptions;
  /** What the person has agreed to for this start (README 3.4). */
  readonly consent?: Consent;
  readonly seams: Seams;
  readonly limits?: Limits;
  readonly parts?: Partial<Parts>;
}

export interface Server {
  readonly socket: string;
  readonly about: About;
  readonly life: Life;
  readonly records: Records;
  readonly commands: Commands;
}

/**
 * Starts a server and resolves when it is `ready`. If a step fails, everything that was opened is closed again and the
 * promise rejects, with a `StartError` for every reason a person can do something about. To stop it, call
 * `life.stop`, which ends the modules in the order of their stages.
 */
export async function startServer({ folder, version, tcp, consent, seams, limits = LIMITS, parts: replaced = {} }: ServerOptions): Promise<Server> {
  const parts: Parts = { ...PARTS, ...replaced };
  const { clock, random, steps } = seams;
  const start = parts.createStart({ sync: seams.sync, limits, ...(consent && { consent }) });

  await steps.reach("start.harden");
  start.harden();
  await steps.reach("start.inspect");
  const site: Changeable<Site> = { ...start.inspect(folder) };
  const identity = start.identity(site);
  // From here on every module writes through it.
  let redact = redactorOf(site.config, process.env);
  const log = redacted(seams.log, (text) => redact(text));
  await steps.reach("start.lock");
  let held: Held;
  try {
    held = parts.acquire(site, { ...seams, log, limits });
  } catch (error) {
    throw start.explain(error, site);
  }

  const life = parts.createLife({ clock, steps, log, limits });
  /** Why nothing can be recorded any more. While the server is starting, this is why it does not start. */
  let lost: ReadOnlyReason | undefined;
  let noteEnd = () => {};
  life.onLeaving("writer", () => {
    // In one go: late results are recorded until the writer is closed.
    try {
      noteEnd();
    } finally {
      held.release();
    }
  });
  try {
    await steps.reach("start.room");
    const room = start.room(site);
    const about: About = { instance: newUlid({ now: () => clock.now(), random }), pid: process.pid, startedAt: new Date(clock.now()).toISOString(), version };
    let records: Records | undefined;
    // The queries and their version exist before the ledger is read, because health names the version from the start.
    const queries = parts.createQueries({ history: () => opened(records).history, clock, steps, log, life, limits });
    const health = () => healthOf({ about, life, projection: queries.projection, opened: () => (records ? { site, records } : undefined) });
    const http = parts.createHttp({ clock, random, log, life, health, limits });
    await listen(http, tcp, room, life, about, start, site, held);

    await steps.reach("start.load");
    records = await held.load((done, total) => life.progress(done, total));
    if (records.durability === "os") life.warn("durability_os", true);
    records.writer.onFailure((why) => {
      lost = why;
      void life.degrade(why);
    });
    const { look } = records;
    const watch = () => {
      const { diskLow, clockBehind } = look();
      life.warn("disk_low", diskLow);
      life.warn("clock_behind", clockBehind);
    };
    watch();
    life.onWatch(watch);

    const commands = parts.createCommands({ clock, random, steps, writer: records.writer, history: records.history, life, secret: start.secret(site), limits });
    const stream = parts.createStream({ clock, log, steps, history: records.history, blobs: records.blobs, writer: records.writer, life, queries, project: records.project.id, instance: about.instance, limits });
    const jobs = parts.createJobs({ clock, random, steps, log, feed: stream, life, limits, history: records.history });
    const outputs = parts.createOutputs({ clock, random, steps, log, site, blobs: records.blobs, journal: commands.journal, sync: seams.sync.sync });
    const changeover: Changeover = {
      apart: [site.root, dirname(room.socket), registerFolder()], sync: seams.sync.sync,
      take({ config, named }) {
        // What was private under the settings of before stays so.
        const [before, now] = [redact, redactorOf(config, process.env)];
        redact = (text) => now(before(text));
        Object.assign(site, { config, named });
        try {
          start.allow(site);
        } catch (error) {
          log.write("warn", "allowed_settings_not_remembered", factsOf(error));
        }
      },
    };
    const ports: Omit<Core, "calls" | "tools" | "offered" | "prompts" | "bundles"> = {
      clock, random, steps, log, limits, site, project: records.project.id, instance: about.instance, history: records.history, queries, blobs: records.blobs,
      journal: commands.journal, live: stream, life, jobs, outputs, changeover, ...(typeof parts.outside === "function" ? parts.outside({ site, clock, random, steps, log, life, limits, blobs: records.blobs, socket: room.socket }) : parts.outside),
    };
    const calls = parts.createCalls(ports);
    const core: Core = {
      ...ports, calls: { async call(call) {
        for (const [, { admit }] of modules) {
          const answer = admit?.(call);
          if (answer) await answer;
        }
        return calls.call(call);
      } },
      tools: () => modules.flatMap(([, { tools = [] }]) => tools), offered: (hasSandbox) => modules.find(([, { offered }]) => offered)?.[1].offered!(hasSandbox) ?? [],
      prompts: () => Object.assign({}, ...modules.map(([, { prompts }]) => prompts)) as NonNullable<Module["prompts"]>,
      bundles: () => modules.find(([, { bundles }]) => bundles)?.[1].bundles,
    };
    // Of `jobs` only the routes: its `admit` is about jobs and not the question that a module is asked before a call.
    const modules: [Owner, Module][] = [["commands", commands], ["stream", stream], ["jobs", { get routes() { return jobs.routes; } }], ...Object.entries(parts.modules).map(([owner, create]): [Owner, Module] => [owner as Owner, create(core)])];
    const routes = collect(modules, (operations) => capabilitiesOf({ version, operations, limits, core }));

    await steps.reach("start.recover");
    const recoveries = [calls, ...modules.map(([, module]) => module)].flatMap(({ recovery = [] }) => recovery);
    for (const recovery of [start.settings(site), ...recoveries].toSorted((a: Recovery, b: Recovery) => a.order - b.order)) await commands.recover(recovery);
    noteEnd = start.attend(site, { ...records, life, log });

    http.open({ routes, commands, queries, identity });
    await steps.reach("start.ready");
    life.ready();
    return { socket: room.socket, about, life, records, commands };
  } catch (error) {
    await life.stop("stopping").catch((late: unknown) => log.write("error", "stop_failed", factsOf(late)));
    throw start.explain(error, site, lost);
  }
}

function opened(records: Records | undefined): Records {
  if (!records) throw new Error("the ledger is not open yet");
  return records;
}

async function listen(http: Http, tcp: TcpOptions | undefined, room: Room, life: Life, about: About, start: Pick<Start, "room">, site: Site, held: Held): Promise<void> {
  // Before the listener is gone, so that nobody finds the file of a server that no longer answers.
  life.onLeaving("listener", () => room.clear());
  const access = await http.listen(room.bind, tcp);
  room.publish(about, access);
  stayReachable({ root: site.root, socket: room.socket, hasPort: access !== undefined, life, isHeld: held.isHeld, again() {
    const { bind, publish } = start.room(site);
    http.rebind(bind);
    publish(about, access);
  } });
}

function collect(modules: readonly [Owner, Module][], capabilities: (operations: readonly OperationId[]) => ReturnType<typeof capabilitiesOf>): Routes {
  const routes: Partial<Record<OperationId, unknown>> = {};
  for (const [owner, module] of modules) {
    for (const [operation, route] of Object.entries(module.routes ?? {})) {
      if (OWNERS[operation as OperationId] !== owner) throw new Error(`${operation} belongs to ${OWNERS[operation as OperationId]}, not to ${owner}`);
      routes[operation as OperationId] = route;
    }
  }
  const operations: OperationId[] = ["getHealth", "getCapabilities", ...(Object.keys(routes) as OperationId[])];
  return { ...routes, getCapabilities: { answer: () => capabilities(operations) } } as Routes;
}

