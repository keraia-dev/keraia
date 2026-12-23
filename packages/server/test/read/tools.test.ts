// SPDX-License-Identifier: AGPL-3.0-only

// The conversation as it was streamed and as it is read again. STREAM and READ each say what a tool call was about, and a
// client that loads the page again must not see other words.

import assert from "node:assert/strict";
import { test } from "node:test";
import { summaryOf as streamed } from "../../src/stream/summary.ts";
import { summaryOf } from "../../src/read/tool-line.ts";

const CALLS: readonly [tool: string, args: unknown][] = [
  ["propose_plan", { outline: [{ section: "a", title: "A" }] }], ["propose_plan", { outline: [1, 2] }], ["propose_plan", {}], ["search", { query: " retrieval\n for  chemistry " }], ["find", { query: "x" }], ["web_search", { query: "x" }],
  ["read", { source: "s:abcde" }], ["read", { source: "s:abcde", page: 3 }], ["web_read", { source: "s:abcde", page: 0 }], ["write_section", { section: "results", mode: "append" }], ["write_section", { section: "results", mode: "replace" }],
  ["revise", { claim: "c:abcde", action: "retract" }], ["revise", { claim: "c:abcde" }], ["submit", {}], ["escalate", { message: "Which one?" }], ["shell", { command: "python3 a.py" }], ["ws_read", { path: "a" }], ["ws_write", { path: "a" }], ["ws_edit", { path: "a" }],
  ["search", { query: { deep: true } }], ["search", null], ["search", []], ["search", "text"], ["toString", { query: "x" }], ["unknown", { query: "x" }],
];

test("a tool call is told in the same words in the stream and in the conversation", () => {
  for (const [tool, args] of CALLS) assert.equal(summaryOf(tool, JSON.stringify(args)), streamed(tool, JSON.stringify(args)), `${tool} ${JSON.stringify(args)}`);
  for (const broken of ["", "{", "{\"query\":"]) assert.equal(summaryOf("search", broken), streamed("search", broken));
});
