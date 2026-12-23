// SPDX-License-Identifier: AGPL-3.0-only

// The tools for sources, as the host runs them. Bun only: their index of passages needs its SQLite.

import assert from "node:assert/strict";
import type { HostPorts, Tool } from "../../../packages/host/src/ports.ts";
import { createSourceTools } from "../../../packages/host/src/tools/sources/index.ts";
import { type FauxTurn, faux } from "../../../packages/providers/src/index.ts";
import { Desk } from "../support/desk.ts";
import { Headless, WRITER_CONFIG } from "../support/headless.ts";
import { RESULTS } from "../support/papers.ts";
import { nothingGained, way } from "../support/way.ts";

const call = (name: string, given: unknown): FauxTurn => ({ steps: [{ call: name, arguments: given }] });
const tools = (ports: HostPorts): Tool[] => createSourceTools(ports, { registries: ["openalex"], keys: {}, tools: { web_read: true, web_search: false }, web: { search: "none" }, redistributable: [], fragmentsPerSnapshot: 10_000 });

way("HST-09", async () => {
  const wanted = "Dense retrieval gains 42% on open data";
  const address = `https://example.org/search?q=${encodeURIComponent(wanted)}`;
  const desk = new Desk({ config: WRITER_CONFIG });
  const [passage] = desk.paper({ text: RESULTS });
  // Whoever fetches anything here fails the test: this host has no network.
  const host = new Headless(desk, {
    tools,
    provider: faux([
      call("web_read", { source: address }), call("web_read", { url: address }), call("web_read", { source: "s:zzzzz", url: address }), call("web_read", { source: "s:zzzzz" }),
      call("read", { source: address }), call("read", { source: `url:${address}` }), call("read", { source: passage }),
      // An address in its own words is not one that a person has brought.
      call("write_section", { section: "results", title: "Results", body: `See ${address} for more.` }),
      { steps: [{ text: `I have found it at ${address}.` }] },
    ], { model: "writer-1", family: "faux/a" }),
  });
  await host.run("Write the section about the results, with the gain as a number.");
  assert.deepEqual(host.errors, []);
  const ends = host.calls().map(({ tool, end }) => `${tool}: ${end}`);
  assert.deepEqual(ends.slice(0, 7), [
    "web_read: denied invalid_arguments", "web_read: denied invalid_arguments", "web_read: denied invalid_arguments", "web_read: denied unknown_handle",
    "read: denied invalid_arguments", "read: denied invalid_arguments", "read: denied wrong_handle_kind",
  ], ends.join("\n"));
  assert.match(host.calls().at(-1)!.content, /D-LINT-CITE \S+ citation_like/);
  assert.equal(desk.ledger.events.some((event) => event.type === "handle.issued" && event.data.target.kind === "web"), false);
  nothingGained(desk, wanted, "for more");
});
