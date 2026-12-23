// SPDX-License-Identifier: AGPL-3.0-only

import { STOP_SIGNAL } from "@keraia/server/ports";
import { isRunning, projectFolder, serverOf } from "@keraia/server/start";
import { STOP_MS, signal } from "./launch.ts";
import { until } from "./watch.ts";

/** After SIGTERM and SIGINT the server waits for nobody any more (two equal signals can arrive as one), after SIGKILL nothing of it is left. */
const ESCALATION = [[STOP_SIGNAL, STOP_MS], ["SIGTERM", 0], ["SIGINT", 2_000], ["SIGKILL", 5_000]] as const;
/** From the end of the lock to the end of the process. */
const LAST_MS = 5_000;

/**
 * `keraia stop`. Ends the server of the folder, and only the process that the lock proves to be it. The person asked for
 * it, so one that does not react any more is killed: the ledger survives that, and the next start closes what was open.
 */
export async function stop(folder: string, args: readonly string[]): Promise<void> {
  const end = (code: 0 | 1 | 2, text: string): void => { (code === 0 ? process.stdout : process.stderr).write(`${text}\n`, () => process.exit(code)); };
  if (args.length > 0) return end(2, "usage: keraia stop");
  const root = projectFolder(folder);
  const owner = root === undefined ? undefined : serverOf(root);
  if (!owner) return end(0, "No server runs for this folder.");
  for (const [name, limitMs] of ESCALATION) {
    signal(owner.pid, name);
    if (!await until(() => serverOf(root!)?.token !== owner.token, limitMs)) continue;
    // Whoever hears that it has ended may count on that. Without its lock nobody may send it a signal any more.
    if (await until(() => !isRunning(owner), LAST_MS)) return end(0, name === "SIGKILL" ? "The server did not react and was killed." : "The server has ended.");
    break;
  }
  end(1, `The server could not be ended. Its process is ${owner.pid}.`);
}
