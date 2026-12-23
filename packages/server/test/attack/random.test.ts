// SPDX-License-Identifier: AGPL-3.0-only

// To repeat a run: SEED=<number> bun test test/attack/random.test.ts. More of them: SEED=<first> SEEDS=<count>.

import { test } from "node:test";
import { projectWithClaims } from "../writer/support.ts";
import { World } from "./world.ts";

const { SEED, SEEDS = SEED === undefined ? "12" : "1" } = process.env;
const seeds = Array.from({ length: Number(SEEDS) }, (_, index) => Number(SEED ?? 1) + index);
const template = projectWithClaims(6);

for (const seed of seeds) test(`WRITER-18 any order of requests, repetitions, failures and stops, seed ${seed}`, { timeout: 60_000 }, () => new World(seed, template).run(150));
