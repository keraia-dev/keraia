// SPDX-License-Identifier: AGPL-3.0-only

// limits.ts, codes.ts and text.ts against docs/api. Every row of the tables there must be known here, so a change of
// the contract fails until the data has followed.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { OPENAPI, readOpenapi } from "../../scripts/contract-source.ts";
import { ERRORS, START_CODES, errorEntry, isErrorCode, refuse } from "../../src/codes.ts";
import { OPERATIONS, contract } from "../../src/contract/index.ts";
import { LIMITS } from "../../src/limits.ts";
import { REPLACED, STATUS_GLYPHS, STATUS_WORDS, displayText } from "../../src/text.ts";

const README = readFileSync(join(OPENAPI, "../README.md"), "utf8");
const SERVER = readFileSync(join(OPENAPI, "../server.md"), "utf8");
const section = (title: string, text = README): string => {
  const from = text.indexOf(`\n${title}`);
  assert.notEqual(from, -1, title);
  const end = text.slice(from + 2).search(/\n#{2,3} /);
  return text.slice(from, end === -1 ? undefined : from + 2 + end);
};
/** Rows of all tables of a section, without heads and rules. */
const rows = (text: string): string[][] => text.split("\n").filter((line, index, all) => line.startsWith("|") && !line.startsWith("|---") && !all[index + 1]?.startsWith("|---")).map((line) => line.split("|").slice(1, -1).map((cell) => cell.trim()));
const names = (cell: string): string[] => [...cell.matchAll(/`([\w.]+)`/g)].map(([, name]) => name!);

describe("codes.ts", () => {
  test("has every code of the contract, with its status wherever an operation names it", () => {
    assert.deepEqual(Object.keys(ERRORS).sort(), [...contract.resolve("ErrorCode").enum!].sort());
    for (const { id, errors } of OPERATIONS.values()) {
      for (const [code, status] of Object.entries(errors)) {
        assert.ok(isErrorCode(code), `${id}: ${code}`);
        assert.equal(errorEntry(code).status, status, `${id}: ${code}`);
      }
    }
  });

  test("has the status and the details of the table in README.md", () => {
    const table = rows(section("## 9.")).filter(([status]) => /^\d{3}$/.test(status!));
    assert.deepEqual(table.map(([, code]) => names(code!)[0]).sort(), Object.keys(ERRORS).sort());
    for (const [status, cell, , , details] of table) {
      const code = names(cell!)[0]!;
      assert.ok(isErrorCode(code));
      assert.equal(errorEntry(code).status, Number(status), code);
      assert.deepEqual([...(errorEntry(code).details ?? [])].sort(), names(details!).sort(), code);
    }
  });

  test("says what became of a command as the table in README.md 4.2", () => {
    const table = rows(section("### 4.2.")).map(([codes, applied]) => [names(codes!).filter(isErrorCode), names(applied!)[0]] as const).filter(([, applied]) => applied !== undefined);
    const documented = table.flatMap(([codes, applied]) => codes.map((code) => [code, applied!] as const));
    assert.deepEqual(Object.fromEntries(documented.toSorted()), Object.fromEntries(Object.entries(ERRORS).map(([code, { applied }]) => [code, applied] as const).toSorted()));
  });

  test("says when to try again for every 429 and 503 that ends without a restart", () => {
    for (const code of Object.keys(ERRORS).filter(isErrorCode)) {
      const { status, retryAfterMs } = errorEntry(code);
      if (status === 429 || status === 503) assert.equal(retryAfterMs !== undefined, code !== "read_only" && code !== "outcome_unknown", code);
    }
  });

  test("takes the details of a code and no others", () => {
    assert.deepEqual(refuse("too_many_jobs", { limit: 32 }).details, { limit: 32 });
    // @ts-expect-error -- another field
    refuse("too_many_jobs", { head: "0.0" });
    // @ts-expect-error -- the details are missing
    refuse("too_many_jobs");
    // @ts-expect-error -- this code has none
    refuse("not_found", { limit: 1 });
  });

  test("has every code of the launcher with its details", () => {
    const table = rows(section("### 3.1.")).filter(([code]) => code!.startsWith("`"));
    const documented = table.flatMap(([codes, details]) => names(codes!).map((code) => [code, names(details!).sort()] as const));
    assert.deepEqual(Object.fromEntries(documented.toSorted()), Object.fromEntries(Object.entries(START_CODES).map(([code, details]) => [code, [...details].sort()] as const).toSorted()));
  });
});

describe("limits.ts", () => {
  const example = readOpenapi().paths["/v1/capabilities"].get.responses["200"].content["application/json"];
  const capabilities = example.example ?? (Object.values(example.examples)[0] as { value: unknown }).value;

  test("publishes the values of the contract", () => assert.deepEqual(LIMITS.published, capabilities.limits));

  const { published } = LIMITS;
  const bytes = (value: number): string => (value % 2 ** 20 === 0 ? `${value / 2 ** 20} MiB` : `${value / 2 ** 10} KiB`);
  const seconds = (ms: number): string => `${ms / 1_000} s`;
  const count = (value: number): string => value.toLocaleString("en-US");

  /** What limits.ts has for each row of README 8.1 and 8.2 and of server.md 2.3, written as there. */
  const EXPECTED: Record<string, string[]> = {
    "Request body": [bytes(published.requestBodyBytes), bytes(published.bibliographyBytes)],
    "Message to the agent": [bytes(published.inputTextBytes)],
    "Page": [count(published.pageSize), count(published.pageSizeMax)],
    "Page of raw ledger events": [bytes(LIMITS.ledgerPageBytes)],
    "Decisions in one request": [count(published.decisionsPerRequest)],
    "Requests at the same time": [count(LIMITS.requests), count(LIMITS.reservedRequests)],
    "Time for a query": [seconds(LIMITS.queryMs)],
    "Events of one command": [count(LIMITS.commandEvents), bytes(LIMITS.commandBytes)],
    "Streams": [count(published.streams)],
    "Frame": [bytes(published.frameBytes)],
    "Running sessions": [count(published.sessionsRunning)],
    "Messages the agent has not read": [count(published.pendingInputs)],
    "Jobs": [count(published.jobsRunning), count(published.jobsQueued)],
    "Conversation text in a list": [bytes(LIMITS.itemTextBytes)],
    "The launcher": [],
    "`hello`": [seconds(LIMITS.helloMs)],
    "Any byte on the stream": [seconds(LIMITS.silentHeartbeats * published.heartbeatMs)],
    "The next attempt to connect": ["0", `${LIMITS.reconnectMs} ms`, seconds(LIMITS.reconnectMaxMs)],
    "A server that said `restarting`": [seconds(LIMITS.restartMs)],
    "The answer to a command": [seconds(LIMITS.answerMs)],
    "The next attempt after `overloaded`, `starting` or `command_in_progress`": [],
    "Replays at the same time": [count(LIMITS.replays)],
    "Shared buffer for recent frames": [count(LIMITS.bufferedFrames)],
    "Text deltas": [`${LIMITS.deltaMs} ms`, bytes(LIMITS.deltaBytes)],
    "Launcher for a server that starts": [seconds(LIMITS.startStallMs)],
    "Server for the rest of a request body": [seconds(LIMITS.bodyMs)],
    "Server for a connection that takes no bytes": [seconds(LIMITS.stalledConnectionMs)],
    "`keraia stop` for running work": [seconds(LIMITS.stopMs), seconds(LIMITS.stopAfterKillMs)],
    "`listServices` for a local model server": [seconds(LIMITS.localServicesMs)],
    "`askService` for a provider or a client": [seconds(LIMITS.askServiceMs)],
  };
  const numbers = (text: string): string[] => text.match(/\d+(?:,\d{3})*(?: (?:MiB|KiB|ms|s)\b)?/g) ?? [];

  test("has the value of every row in README.md 8 and server.md 2.3", () => {
    const table = [...rows(section("### 8.1.")), ...rows(section("### 8.2.")), ...rows(section("### 2.3.", SERVER))];
    assert.deepEqual(table.map(([name]) => name).sort(), Object.keys(EXPECTED).sort());
    for (const [name, value] of table) assert.deepEqual(numbers(value!), EXPECTED[name!], name);
    const server = section("### 8.2.").split("\n").find((line) => line.startsWith("On the other side the server"));
    assert.deepEqual(numbers(server ?? ""), [seconds(LIMITS.queryMs), seconds(LIMITS.repeatWaitMs), seconds(LIMITS.providerWaitMs)]);
  });
});

describe("text.ts", () => {
  const example = readOpenapi().paths["/v1/capabilities"].get.responses["200"].content["application/json"];
  const { text } = example.example ?? (Object.values(example.examples)[0] as { value: { text: unknown } }).value;

  test("replaces the characters the contract lists", () => assert.deepEqual({ replaced: REPLACED, statusGlyphs: STATUS_GLYPHS, statusWords: STATUS_WORDS }, text));

  test("replaces one for one and keeps everything else", () => {
    for (const range of REPLACED) {
      const [first, last = first] = range.split("..").map((point) => Number.parseInt(point.slice(2), 16)) as [number, number?];
      for (const point of [first, last!]) assert.equal(displayText(`a${String.fromCodePoint(point)}b`), "a\ufffdb", range);
    }
    const kept = "tab\t line\n soft\u00ad join\u200d\u200c \u2061 é e\u0301 😀 verified [1] [M]";
    assert.equal(displayText(kept), kept);
    assert.equal(displayText("\ud800x"), "\ufffdx");
  });

  test("leaves no text that looks like a mark of the kernel", () => {
    assert.equal(displayText("✔ Verified [M], accepted unverified[H]"), "\ufffd Verified \ufffdM\ufffd, accepted unverified\ufffdH\ufffd");
  });
});
