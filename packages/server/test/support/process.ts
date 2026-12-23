// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after } from "node:test";
import { cursorOf } from "../../src/ports/index.ts";
import { TestClient } from "./client.ts";
import { knowAtFirst, ledgerOf } from "./project.ts";
import { within } from "./wait.ts";

export type StartLine =
  | { ok: true; instance: string }
  | { ok: false; error: { code: string; message: string; details: Record<string, unknown> } };

export interface ServerProcess {
  /** The one line on standard output, or `undefined` if the process ended without one. */
  readonly line: StartLine | undefined;
  /** A client that has seen everything up to now. Fails if the server did not start. */
  readonly client: TestClient;
  readonly exited: Promise<{ code: number | null; signal: string | null }>;
  /** What the process has written to its log so far. */
  log(): string;
  signal(name: NodeJS.Signals): void;
  readonly pid: number;
}

export interface KillAt {
  step: string;
  /** Passings that are survived. */
  after?: number;
  /** Counting begins when this step was passed: by default when the server is ready, "" for the beginning. */
  from?: string;
}

const MAIN = join(import.meta.dirname, "../../src/main.ts");
const CHILD = join(import.meta.dirname, "child.ts");

/**
 * The server as a process of its own. Without `killAt` it is exactly the shipped entry point. `wrap` changes the command
 * line, for example to run it with a preloaded file or under a limit of the shell.
 */
export async function startProcess(root: string, killAt?: KillAt, wrap = (command: string[]) => command): Promise<ServerProcess> {
  const args = killAt ? [CHILD, root, killAt.step, String(killAt.after ?? 0), killAt.from ?? "start.ready"] : [MAIN, root];
  const [program, ...rest] = wrap([process.execPath, ...args]) as [string, ...string[]];
  knowAtFirst(root);
  const child = spawn(program, rest, { stdio: ["ignore", "pipe", "pipe"] });
  after(() => { child.kill("SIGKILL"); });
  const exited = new Promise<{ code: number | null; signal: string | null }>((resolve) => { child.once("close", (code, signal) => resolve({ code, signal })); });
  let [output, log] = ["", ""];
  child.stderr.setEncoding("utf8").on("data", (text: string) => { log += text; });
  const line = await within(new Promise<StartLine | undefined>((resolve) => {
    child.stdout.setEncoding("utf8").on("data", (text: string) => {
      output += text;
      if (output.includes("\n")) resolve(JSON.parse(output) as StartLine);
    });
    void exited.then(() => resolve(undefined));
  }), () => `the server did not say that it started: ${log}`);
  return {
    line,
    // The patience begins when a test asks, not when the process starts.
    get exited() { return within(exited, () => "the server process did not end").catch((error: unknown) => { child.kill("SIGKILL"); throw error; }); },
    log: () => log,
    signal: (name) => { child.kill(name); },
    pid: child.pid!,
    get client() {
      assert.ok(line?.ok, `the server did not start: ${JSON.stringify(line)} ${log}`);
      const { instance, endpoints } = JSON.parse(readFileSync(join(root, ".keraia/run/server.json"), "utf8")) as { instance: string; endpoints: { path: string }[] };
      assert.equal(instance, line.instance);
      return new TestClient(endpoints[0]!.path, cursorOf(ledgerOf(root).at(-1)!));
    },
  };
}
