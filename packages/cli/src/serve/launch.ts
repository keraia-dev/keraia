// SPDX-License-Identifier: AGPL-3.0-only

import { type ChildProcess, spawn } from "node:child_process";
import { RESTART_SIGNAL } from "@keraia/server/ports";
import { SERVER_PROGRAM, cleanEnvironment, isBeingTaken, projectFolder, serverOf } from "@keraia/server/start";
import { type ServeArguments, portArguments } from "./arguments.ts";
import { type Offer, type Problem, offerFor } from "./offers.ts";
import { type Followed, STALL_MS, follow, until } from "./watch.ts";

/** What the launcher prints (docs/api/README.md 3.1). */
export type Line = { readonly ok: true; readonly instance: string } | { readonly ok: false; readonly error: Problem & { readonly offer?: Offer } };

/** In a row, as long as nobody else starts or ends servers at the same time. */
const LAUNCHES = 3;
/** A stop takes 11 s at most (server.md 2.3). */
export const STOP_MS = 12_000;
/** A little longer than a lock may stay without a name. */
const UNNAMED_LOCK_MS = 11_000;
const ENDED: Problem = { code: "internal", message: "The server ended right after its start.", details: {} };

/** Starts a server for the folder if none runs, and waits until it is ready. Never ends a server unless `restart` says so. */
export async function launch(folder: string, options: ServeArguments, stallMs = STALL_MS): Promise<Line> {
  const refuse = (error: Problem): Line => {
    const offer = offerFor(error, options);
    return { ok: false, error: { ...error, ...(offer && { offer }) } };
  };
  const unresponsive = (pid: number) => refuse({ code: "server_unresponsive", message: "The server of this project runs, but it does not answer.", details: { pid } });
  // Files of a folder that is no project may not even be asked for a server; the server itself says why it is none.
  const root = projectFolder(folder);

  const ownerNow = async () => {
    if (root === undefined) return undefined;
    await until(() => !isBeingTaken(root), UNNAMED_LOCK_MS);
    return serverOf(root);
  };

  if (options.restart && root !== undefined) {
    const owner = await ownerNow();
    if (owner) {
      signal(owner.pid, RESTART_SIGNAL);
      if (!await until(() => serverOf(root)?.token !== owner.token, STOP_MS)) return unresponsive(owner.pid);
    }
  }

  let last = ENDED;
  for (let left = LAUNCHES; left > 0;) {
    const owner = await ownerNow();
    if (owner) {
      const found = await follow(root!, owner.pid, () => serverOf(root!)?.token !== owner.token, stallMs);
      if (found === "silent") return unresponsive(owner.pid);
      if (found !== "gone") return { ok: true, instance: found.instance };
      left = LAUNCHES;
      continue;
    }
    left--;
    const child = startServer(root ?? folder, options);
    const answer = await answerOf(child, root);
    if (answer === "silent") return unresponsive(child.process.pid!);
    if (answer !== "gone" && "instance" in answer) return { ok: true, instance: answer.instance };
    // Somebody else has ended our server or wanted a new one while it started. Each does so once, so this comes to an end.
    if (answer === "gone" || (answer.code === "stopping" && answer.details["restarting"])) {
      left = LAUNCHES;
      continue;
    }
    last = answer;
    // Another launcher was faster, and its server is as good as ours. It may not have written its name into the lock yet.
    if (last.code !== "locked" || (last.details["command"] ?? SERVER_PROGRAM) !== SERVER_PROGRAM) break;
  }
  return refuse(last);
}

export function signal(pid: number, name: NodeJS.Signals): void {
  try {
    process.kill(pid, name);
  } catch {
    // It has just ended.
  }
}

type Said = { readonly ok: true } | { readonly ok: false; readonly error: Problem };
interface Child { readonly process: ChildProcess; readonly said: Promise<Said> }

/** For a line that is still on its way after the exit. */
const REST_MS = 1_000;

/** The line of a server that starts, or what it means that there is none. */
export function lineOf(child: ChildProcess): Promise<Said> {
  const { promise, resolve } = Promise.withResolvers<Said>();
  let output = "";
  child.stdout!.setEncoding("utf8").on("data", (text: string) => {
    output += text;
    if (output.includes("\n")) resolve(JSON.parse(output.slice(0, output.indexOf("\n"))) as Said);
  });
  const silent = () => resolve({ ok: false, error: { code: "internal", message: "The server ended without a reason.", details: {} } });
  // `close` alone could be waited for without end: it comes when the last one closes the output, and the server may have
  // left somebody behind who has inherited it. `setImmediate`: a busy event loop delivers the timer before a line that is here.
  let rest: ReturnType<typeof setTimeout> | undefined;
  const exited = () => { rest ??= setTimeout(() => setImmediate(silent), REST_MS); };
  child.once("exit", exited).once("close", silent).once("error", silent);
  // Outside of the event loop Bun 1.4 can emit all of them before `spawn` returns, and nobody hears them.
  if (child.exitCode !== null || child.signalCode !== null) exited();
  return promise.finally(() => clearTimeout(rest));
}

/** This program once more, as a server with a session of its own, so that the end of the terminal is not its end. */
function startServer(folder: string, options: ServeArguments): Child {
  const { trust, acceptLedger } = options;
  const args = [
    ...process.execArgv, process.argv[1]!, folder, "serve", ...portArguments(options),
    ...(trust === undefined ? [] : ["--trust", trust]), ...(acceptLedger === undefined ? [] : ["--accept-ledger", acceptLedger]),
  ];
  const child = spawn(process.execPath, args, { cwd: "/", env: cleanEnvironment({ ...process.env }), detached: true, stdio: ["ignore", "pipe", "ignore"] });
  return { process: child, said: lineOf(child) };
}

async function answerOf({ process: child, said }: Child, root: string | undefined): Promise<Followed | Problem> {
  let line: Awaited<typeof said> | undefined;
  let ended: number | null | undefined;
  void said.then((answer) => { line = answer; });
  child.once("exit", (code) => { ended = code; });
  // While it says nothing it may be checking a large ledger, and only `getHealth` knows how far it is.
  const found = root === undefined ? "gone" : await follow(root, child.pid!, () => line?.ok === false || ended !== undefined);
  if (found !== "gone") {
    child.stdout!.destroy();
    child.unref();
    return found;
  }
  const answer = await said;
  if (!answer.ok) return answer.error;
  // In good order, so somebody else has asked it to, as with a restart, before we could.
  return ended === 0 ? "gone" : ENDED;
}
