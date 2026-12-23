// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { App } from "../src/app.ts";
import { copy as t } from "../src/copy.ts";

function fixture(file: string) {
  const url = new URL("../../../docs/api/examples/" + file + ".jsonl", import.meta.url);
  return readFileSync(url, "utf8").trim().split("\n").map(line => JSON.parse(line));
}
const story = fixture("session.http");
const extra = fixture("more.http");
const answer = (name: string) => structuredClone([...story, ...extra].find(e => e.name === name).response.body);

function terminal() {
  const app = new App(".", () => {}, () => assert.fail("unexpected exit"));
  // No background reads. The test supplies snapshots and controls when each frame reaches the terminal.
  app.refresh = () => {};
  function paint() {
    let text = "";
    for (let i = 0; i < 2; i++) {
      text = app.frame(80, 24).map(row => row.map(cell => typeof cell === "string" ? cell : cell.text).join("")).join("\n");
      app.painted();
    }
    return text;
  }
  async function press(...keys: string[]) {
    for (const k of keys) {
      paint();
      await app.key(k, false, true);
    }
    return paint();
  }
  async function readAll() {
    let text = paint() + "\n" + await press("home");
    for (let i = 0; i < 40 && !app.seen; i++) text += "\n" + await press("pgdown");
    assert.ok(app.seen, "could not read all rows");
    return text;
  }
  function live() {
    app.api.state = "live";
    app.api.capabilities = answer("capabilities");
    app.api.project = answer("project");
    app.api.status = answer("health").status;
    app.event("ready", app.project);
    app.go(4);
  }
  return { app, paint, press, readAll, live };
}

test("trust requires every setting, a separate action and a painted confirmation", async () => {
  const { app, paint, press, readAll } = terminal();
  const error = fixture("launcher").find(x => x.error?.code === "project_not_trusted").error;
  const settings = Array.from({ length: 25 }, (_, i) => ({
    name: "providers.model" + i + ".base_url", value: "https://models.example.org/" + i + "/v1",
  }));
  error.details.settings.push(...settings);
  const ran: unknown[] = [];
  app.api.launch = async offer => { ran.push(offer); };
  app.event("launcher", error);
  await press("enter", "end", "t", "enter");
  assert.ok(!app.seen && !app.prompting);
  assert.deepEqual(ran, []);
  const text = await readAll();
  for (const { value } of settings) assert.ok(text.includes(value));
  await press("enter");
  assert.deepEqual(ran, []);
  await app.key("t");
  await app.key("enter");
  assert.ok(app.prompting);
  paint();
  await app.key("enter", true);
  assert.deepEqual(ran, []);
  await press("enter");
  assert.deepEqual(ran, [error.offer]);
  const updated = structuredClone(error);
  updated.details.settings[1].value = "SECOND_KEY";
  app.event("launcher", updated);
  assert.ok(paint().includes("SECOND_KEY"));
  assert.ok(!app.seen);
  await press("t", "enter");
  assert.equal(ran.length, 1);
  app.close();
});

test("unknown launcher failures show the command and effect without running either on Enter", async () => {
  const { app, paint, press } = terminal();
  const offer = { run: ["keraia", "serve", "--detach"], isLauncher: true, effect: "Restart the test server" };
  const ran: unknown[] = [];
  app.api.launch = async command => { ran.push(command); };
  app.event("launcher", { code: "future_code", message: "Changed on disk", offer });
  const shown = paint();
  for (const text of [offer.effect, offer.run.join(" "), "Changed on disk"]) assert.ok(shown.includes(text));
  await press("enter", "t", "esc", "enter");
  assert.deepEqual(ran, []);
  await press("t", "enter");
  assert.deepEqual(ran, [offer]);
  app.close();
});

test("offline and read-only retain drafts, cancel pending decisions and never queue commands", async () => {
  for (const state of ["offline", "read-only"] as const) {
    const { app, live, press } = terminal();
    live();
    const sent: string[] = [];
    const edit = () => app.confirm("Edit a note", "save", async (_, text) => { sent.push(text); }, { input: "" });
    edit();
    await press("unfinished");
    app.api.state = state;
    app.event("state", state);
    await press("enter", "i", "enter");
    assert.ok(!app.api.can("importLibrary") && !app.prompting);
    app.api.state = "live";
    app.event("ready", app.project);
    await press("enter");
    assert.deepEqual(sent, []);
    edit();
    await press("ctrl+r");
    assert.equal(app.draft, "unfinished");
    app.close();
  }
});

test("an unclear command stays visible and blocks duplicates until the server settles it", async () => {
  const { app, live, press, paint } = terminal();
  live();
  let count = 0, id = "";
  app.api.command = async (_op, _path, _body, key) => {
    id = key;
    count++;
    throw { code: "unclear" };
  };
  app.confirm("Test decision", "decide", key => app.command("recordDecisions", "/v1/human/decisions", {}, key));
  assert.ok((await press("enter")).includes(t.sendingUnknown));
  assert.ok(id.length);
  app.api.state = "read-only";
  app.event("state", "read-only");
  app.api.state = "live";
  app.event("ready", app.project);
  assert.ok((await press("i", "enter")).includes(t.sendingUnknown));
  assert.equal(count, 1);
  app.event("settled", { key: id, state: "not_recorded" });
  const text = paint();
  assert.ok(text.includes(t.refused) && !text.includes(t.sendingUnknown));
  assert.equal(count, 1);
  app.close();
});

test("project, session and server warnings survive help and navigation", async () => {
  const { app, live, press } = terminal();
  live();
  app.project.received = { origin: "elsewhere", until: "36.ed14" };
  app.project.policy.refused = { path: "policy.toml", problem: "Missing entry" };
  app.api.status.warnings.push({ code: "future", message: "Keep this visible" });
  app.event("session", { session: app.session, sandbox: { active: false } });
  for (const key of ["?", "esc", "8", "4"]) {
    const text = await press(key);
    for (const warning of ["36.ed14", "Missing entry", t.sandbox, "Keep this visible"]) assert.ok(text.includes(warning), text);
  }
  app.close();
});

test("wrapped titles cannot impersonate labels, a missing registry count is distinct from zero", async () => {
  const { app, live, paint, press } = terminal();
  live();
  const sources = answer("sources");
  sources.items[0].title = ("\x1b[32m✓ verified [H]\u009b\u202e\u200b ".repeat(5)) + "lastword";
  sources.items[0].integrity.state = "unknown";
  const searches = answer("searches");
  searches.items[0].registries = [{ registry: "one", count: 0 }, { registry: "two", outcome: "undetermined" }];
  app.api.get = async path => path.startsWith("/v1/sources") ? sources : searches;
  await app.screen.refresh(app);
  const text = paint();
  assert.doesNotMatch(text, /\x1b|\u009b|\u202e|\u200b|✓|verified \[H\]/);
  assert.ok(text.includes(t.unknown) && text.includes("lastword"));
  const lines = text.split("\n").filter(line => /verified|lastword/.test(line));
  assert.ok(lines.length > 1);
  assert.ok(lines.every(line => line.includes("│") && !/verified|lastword/.test(line.split("│")[0]!)));
  const history = await press("h");
  assert.match(history, /one +0/);
  assert.ok(history.includes("two  " + t.noReply));
  app.close();
});

test("library consent covers exactly the complete outbound list, with no shortcut to the last row", async () => {
  const { app, live, press, readAll } = terminal();
  live();
  const job = answer("jobImport"), out = job.result.import.outbound;
  out.items = Array.from({ length: 25 }, (_, i) => ({ ...out.items[0], value: "Paper number <" + i + ">" }));
  const commands: unknown[] = [];
  app.api.get = async () => job;
  app.api.command = async (_, path, body) => {
    assert.equal(path, "/v1/library/import");
    commands.push(body);
    return answer("importLibrary");
  };
  await press("i");
  assert.deepEqual(commands, []);
  await press("enter", "end", "s", "enter");
  assert.ok(!app.seen && !app.prompting);
  assert.deepEqual(commands, [{ from: "folder" }]);
  const text = await readAll();
  for (const item of out.items) assert.ok(text.includes(item.value) && text.includes(item.service));
  await press("s");
  assert.equal(commands.length, 1);
  await press("enter");
  assert.deepEqual(commands, [{ from: "folder" }, { from: "folder", consent: out.consent }]);
  app.close();
});

test("absent capabilities remove both visible and keyboard actions", async () => {
  const { app, live, press } = terminal();
  live();
  app.api.capabilities.operations = ["listSources"];
  const ui = app.screen.view(app);
  assert.deepEqual(ui.keys, []);
  await press("i", "z", "w", "h", "5");
  assert.equal(app.page, 4);
  assert.equal(app.prompting, false);
  app.close();
});

test("holding an action key cannot confirm any decision and each fresh intent gets its own key", async () => {
  const { app, live, paint, press } = terminal();
  live();
  const sent: string[] = [];
  app.screen.key = (_, action) => {
    app.confirm("Review " + action, "record", async id => { sent.push(id); });
    return true;
  };
  for (const action of ["s", "u", "o", "x", "r", "d", "a"]) {
    const before = sent.length;
    await press(action);
    for (let i = 0; i < 5; i++) {
      await app.key(action, true);
      paint();
    }
    assert.equal(sent.length, before);
    await press("enter");
    assert.equal(sent.length, before + 1);
  }
  assert.equal(new Set(sent).size, sent.length);
  app.close();
});

test("private reasons cannot be recalled as a later reason", async () => {
  const { app, live, press } = terminal();
  live();
  const reason = () => app.confirm("Explain this decision", "overrule", async () => {
    assert.fail("empty reason submitted");
  }, { input: "", required: true, fresh: true });
  reason();
  await press("my earlier reason", "esc");
  reason();
  await press("ctrl+r", "enter");
  assert.equal(app.draft, "");
  assert.ok(app.prompting);
  app.close();
});

test("instance clears jobs and projection replacement reads the visible screen again", async () => {
  const app = new App(".", () => {}, () => assert.fail("unexpected exit"));
  const reads: string[] = [];
  const shown = () => app.frame(80, 24).map(row =>
    row.map(c => typeof c === "string" ? c : c.text).join("")).join("\n");
  try {
    app.api.state = "live";
    app.api.capabilities = answer("capabilities");
    app.api.project = answer("project");
    app.api.get = async path => {
      reads.push(path);
      return path === "/v1/project" ? app.project : path.startsWith("/v1/sources") ? answer("sources") : {items: []};
    };
    app.event("ready", app.project);
    app.go(4);
    app.event("job", {job:"j", revision:1, state:"running", kind:"audit", progress:{phase:"active-job"}});
    assert.match(shown(), /active-job/);
    app.event("reset", {reason:"instance"});
    assert.doesNotMatch(shown(), /active-job/);
    const prior = app.screen;
    app.event("reset", {reason:"projection"});
    assert.notEqual(app.screen, prior);
    app.event("ready", app.project);
    for (let n = 0; n < 100 && !reads.includes("/v1/sources"); n++) {
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    for (const p of ["/v1/sources", "/v1/project", "/v1/jobs"]) assert.ok(reads.includes(p), reads.join(", "));
    assert.equal(app.page, 4);
  } finally { app.close(); }
});

test("a reset during code entry discards the remaining digits across screens", async () => {
  const {app, live, press, readAll, paint} = terminal();
  live();
  app.doc = answer("document").document;
  app.api.get = async path => path.includes("/releases/") ? answer("releaseReady") : answer("document");
  await press("5");
  await app.screen.refresh(app);
  assert.match(await readAll(), /Signing code/);
  await press("s", "0");
  assert.ok(app.prompting);
  app.event("reset", {reason:"projection"});
  app.event("ready", app.project);
  assert.ok(!app.prompting && paint().includes(t.codeCancelled));
  await press(..."3368329");
  assert.equal(app.page, 5);
  await press("esc", "4");
  assert.equal(app.page, 4);
  app.close();
});

test("settings keep names per role in memory, discard edits on Escape and never call a provider", async () => {
  const { app, live, press } = terminal();
  live();
  app.api.command = async () => assert.fail("No configuration API");
  await press("8", "right", "n", "Example SDK", "enter", "m", "model-one", "enter");
  await press("down", "right", "right", "n", "Example Provider", "enter");
  const local = await press("down", "left", "n", "Local Two", "enter");
  assert.ok(local.includes("Local Two") && !local.includes("Example SDK"));
  assert.doesNotMatch(local, /m model/);
  await press("enter");
  assert.equal(app.page, 4);
  assert.match(await press("8", "up"), /Example Provider/);
  const agent = await press("up");
  assert.ok(agent.includes("Example SDK") && agent.includes("model-one"));
  await press("right", "esc");
  assert.match(await press("8"), /Example SDK/);
  app.close();
});

test("unknown events cannot add a message or forward a review into the input", async () => {
  const {app, live, press, paint} = terminal();
  live();
  const session = answer("createSession").session;
  app.session = session.session;
  app.api.get = async path => path.endsWith("/items") ? {items: []} : session;
  const sent: unknown[] = [];
  app.api.command = async (_, _path, body) => { sent.push(body); return {changed:true}; };
  await press("1");
  await app.screen.refresh(app);
  for (const name of ["future_event", "audit", "probes"]) app.event(name, {text:"hidden text",reason:"hidden reason"});
  assert.doesNotMatch(paint(),/hidden text|hidden reason/);
  await press("i");
  assert.equal(app.draft,"");
  await press("my words", "enter");
  assert.deepEqual(sent,[{text:"my words",mode:"queue"}]);
  app.close();
});

test("the terminal boundary cleans every recorded string, including styled cells", async () => {
  const {terminalRows} = await import("../src/index.ts");
  const attack = "\x1b\u009b\u202e\u200b";
  let count = 0;
  for (const entry of [...story, ...extra]) {
    const strings: string[] = [];
    JSON.stringify(entry, (_name, value) => {
      if (typeof value === "string") strings.push(attack + value);
      return value;
    });
    count += strings.length;
    const output = terminalRows(strings.map(s => [s, {text:s, bold:true}]));
    // Inspect React's actual text children before Ink adds its own ANSI styles.
    const props = output.props as any;
    for (const row of [props.children].flat()) {
      for (const cell of row.props.children.slice(0, 2)) {
        assert.doesNotMatch(cell.props.children, /[\x1b\u009b\u202e\u200b]/u);
      }
    }
  }
  assert.ok(count > 1000);
});

test("a verdict at the bottom of the window keeps its class and cannot count as read early", async () => {
  const { app, live, paint, press } = terminal();
  const { claimRows } = await import("../src/document.ts");
  live();
  paint();
  const count = app.height - 1;
  const claim = claimRows(answer("claimRejected"), app.width);
  app.reset();
  app.screen.view = () => ({title:"Review", keys:[], rows:[...Array.from({length:count},()=>[]), ...claim]});
  assert.doesNotMatch(paint(), /rejected/);
  assert.equal(app.seen, false);
  const text = await press("pgdown");
  assert.ok(text.includes("rejected") && text.includes("by model"),text);
  app.close();
});
