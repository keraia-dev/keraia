// SPDX-License-Identifier: AGPL-3.0-only

import { after } from "node:test";
import { type Parts, type Server, startServer } from "../../src/app.ts";
import { LIMITS, type Limits } from "../../src/limits.ts";
import { type TcpOptions, cursorOf } from "../../src/ports/index.ts";
import { TestClient } from "./client.ts";
import { knowAtFirst, newProject } from "./project.ts";
import { type TestSeams, testSeams } from "./seams.ts";

function seamsOf(root: string): TestSeams {
  const count = (starts.get(root) ?? 0) + 1;
  starts.set(root, count);
  return testSeams(`start ${count}`);
}

export interface TestServer extends Server {
  readonly root: string;
  readonly seams: TestSeams;
  /** A client that has seen everything up to the start. */
  readonly client: TestClient;
  stop(): Promise<void>;
}

/** How often each folder was started here. Two starts must not make the same IDs, and two runs of a test should. */
const starts = new Map<string, number>();

/**
 * The real server in this process: real socket, real files, but time, chance, sync and named steps belong to the test.
 * Give a folder to start again on it. It is stopped after the test file, if the test has not done so.
 */
export async function startTestServer({ root = newProject(), seams = seamsOf(root), limits = {}, parts = {}, tcp }: { root?: string; seams?: TestSeams; limits?: Partial<Limits>; parts?: Partial<Parts>; tcp?: TcpOptions } = {}): Promise<TestServer> {
  // The server sets the umask of its process, which here is the one of all tests.
  const umask = process.umask();
  try {
    knowAtFirst(root);
    const server = await startServer({ folder: root, version: "0.0.0-test", seams, ...(tcp && { tcp }), limits: { ...LIMITS, ...limits }, parts });
    let stopping: Promise<void> | undefined;
    const stop = () => stopping ??= server.life.stop("stopping");
    after(async () => {
      // A test that stopped the server has seen how that went.
      if (stopping) return;
      let over = false;
      const stopped = stop().finally(() => { over = true; });
      // The clock of the server stands still, and streams that nobody reads end only after a while.
      for (; !over; await new Promise((resolve) => { setTimeout(resolve, 1); })) seams.clock.advance(20);
      await stopped;
    });
    return { ...server, root, seams, stop, client: new TestClient(server.socket, cursorOf(server.records.history.head)) };
  } finally {
    process.umask(umask);
  }
}
