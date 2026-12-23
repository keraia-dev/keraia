// SPDX-License-Identifier: AGPL-3.0-only

// A client in a process of its own, which a test can stop. Arguments: project folder, a claim, and a file. There it
// writes down what it has whenever it is live and up to date.

import { renameSync, writeFileSync } from "node:fs";
import { Client } from "../../src/client/client.ts";
import { Applied } from "./state.ts";

const [root, claim, file] = process.argv.slice(2) as [string, string, string];
const applied = new Applied();
let interruptions = 0;
let written = "";
const client = new Client({
  root, name: "keraia-test/0", after: "start",
  onEvent: (event) => applied.add(event),
  onChange() {
    if (client.phase === "offline" && phase !== "offline") interruptions++;
    ({ phase } = client);
    if (phase !== "live" || view.isOutdated) return;
    const text = JSON.stringify({ state: { ...applied.with(client), label: view.body!.label }, interruptions });
    if (text === written) return;
    writeFileSync(`${file}.new`, written = text);
    renameSync(`${file}.new`, file);
  },
});
let { phase } = client;
const view = client.view("getClaim", { claim });
client.start();
