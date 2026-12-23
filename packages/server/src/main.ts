// SPDX-License-Identifier: AGPL-3.0-only

// The shipped entry point. No top-level await: while one is pending, Bun lets the process live on after an unhandled
// rejection, and nobody knows what state it is in then (LIFE-03).

import manifest from "../package.json" with { type: "json" };
import { run } from "./run.ts";
import { systemSeams } from "./seams.ts";

void run(process.argv.slice(2), { version: manifest.version, seams: systemSeams() });
