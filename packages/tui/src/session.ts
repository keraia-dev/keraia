// SPDX-License-Identifier: AGPL-3.0-only
import { clean, markedLines, wrap } from "./text.ts";
import { accent, beside, bold, dim, enc, pad, para, short, warn, type Hint, type Row, type Screen, type UI, type View } from "./ui.ts";
import { sessionCopy as t } from "./copy.ts";

const slug = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const validName = (s: string) => s.length <= 80 && slug.test(s);
const planFields = Object.keys(t.fields) as (keyof typeof t.fields)[];
const choices = new Set(["user", "restart", "provider_error", "step_limit"]);
const idOf = (a: any) => a?.plan ?? a?.escalation?.escalation ?? a?.invocation;
const path = (id: string) => "/v1/sessions/" + enc(id);
const page = (token: string) => token ? "?page=" + enc(token) : "";
const lookup = (map: Record<string, string>, key: string) => Object.hasOwn(map, key) ? map[key] : undefined;
const words = (s: string) => clean(s).replaceAll("_", " ");
const reason = (s: string) => words(s).replaceAll("anchor", t.quotedWords).replaceAll("handle", t.reference);

function field(plan: any, name: string): string {
  if (name === "question") return plan.question;
  if (name === "outline") return plan.outline.map((part: any) => part.section + " = " + part.title).join(" | ");
  const value = plan.scope[name];
  return Array.isArray(value) ? value.join(" | ") : String(value ?? "");
}

function change(plan: any, name: string, value: string) {
  const parts = value.split("|").map(s => s.trim()).filter(Boolean);
  if (name === "question") {
    if (!value.trim()) return t.blank;
    plan.question = value;
  } else if (name === "outline") {
    const outline = parts.map(s => {
      const at = s.indexOf("=");
      return { section: at > 0 ? s.slice(0, at).trim() : "", title: s.slice(at + 1).trim() };
    });
    if (!outline.length || outline.some(p => !validName(p.section) || !p.title) ||
        new Set(outline.map(p => p.section)).size !== outline.length) return t.badSection;
    plan.outline = outline;
  } else if (name === "yearFrom" || name === "yearTo") {
    if (!value) delete plan.scope[name];
    else if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) return t.badYear;
    else plan.scope[name] = Number(value);
  } else {
    if (name === "registries" && parts.some(s => !/^(web:)?[a-z0-9][a-z0-9_.-]*$/.test(s))) return t.badRegistry;
    plan.scope[name] = parts;
  }
  return undefined;
}

function edits(plan: any, original: any) {
  return Object.fromEntries(["question", "scope", "outline"].filter(k =>
    JSON.stringify(plan[k]) !== JSON.stringify(original[k])).map(k => [k, plan[k]]));
}

// Keep the warning in its own column when the start of a message scrolls out.
function work(content: any, width: number): Row[] {
  const rows = markedLines(content.text, content.marks ?? [], width - 27).map((line, i) => [
    dim(i === 0 ? t.work : t.continued), dim(" │ "),
    ...line.map(span => ({ text: span.text, color: "cyan", underline: span.marked })),
  ] as Row);
  if (content.truncated) rows.push([warn(t.excerpt)]);
  return rows;
}

function registryRows(search: any, w: number) {
  return para(search.registries.map((r: any) => clean(r.registry) + " · " + (r.count ?? t.noAnswer)).join("    "), w);
}

function entryRows(e: any, width: number, search?: any, plan?: any): Row[] {
  switch (e.kind) {
    case "user_message":
      return [[bold(e.received ? e.delivered ? t.received : t.undelivered : t.yourMessage),
        !e.received && !e.delivered ? dim("   " + t.unread) : ""], ...para(e.text, width)];
    case "agent_message":
      return [...work(e.content, width), ...(e.cut ? [[warn(t.cut)]] : [])];
    case "tool_call": {
      const task = lookup(t.tasks, e.tool) ?? t.role;
      const state = lookup(t.taskStates, e.state) ?? t.stateUnknown;
      const rows: Row[] = [[bold(task), dim("   " + state)], ...work(e.summary, width)];
      if (e.reason) rows.push(...para(reason(e.reason), width, warn));
      if (e.refs?.source) rows.push(...para(t.sources + "   " + e.refs.source, width));
      if (search) rows.push(...registryRows(search, width));
      if (e.exit != null) rows.push([dim(t.exit + "  " + e.exit)]);
      if (e.changed?.length) rows.push([dim(t.modified)], ...e.changed.flatMap((file: string) =>
        wrap(clean(file, "verbatim"), width).map(s => [s])));
      for (const d of e.diagnostics ?? []) {
        const label = t.line + " " + (d.line + 1) + "   ";
        if (d.accepted) rows.push([dim(label + t.accepted)]);
        else rows.push(...para(label + t.declined + "   " + d.problems.map((p: any) => reason(p.reason)).join(", "), width, warn));
      }
      return rows;
    }
    case "service_message":
      return para((lookup(t.system, e.origin) ?? t.service) + "   " + e.text, width, dim);
    case "epoch": return [[dim(t.epoch)]];
    case "plan":
      return [[bold(t.plan(e.version)), "   ", dim(lookup(t.planStates, e.state) ?? t.stateUnknown), plan?.received ? "   " + t.received : ""],
        ...(plan?.auto ? para(t.autoStarted, width) : [])];
    case "pause": return para(lookup(t.states, e.reason) ?? t.paused, width, dim);
    case "escalation": return work(e.escalation.message, width);
    default: return [[dim(t.other)]];
  }
}

export class Session implements Screen {
  private rendered = new WeakMap<object,{width:number;plan:any;delivered:boolean;rows:Row[]}>();
  private renderedEntry(entry:any, width:number){
    const cached=this.rendered.get(entry), plan=this.plans.get(entry.plan);
    if(cached && cached.width===width && cached.plan===plan && cached.delivered===entry.delivered)return cached.rows;
    const rows=entryRows(entry,width,undefined,plan);
    this.rendered.set(entry,{width,plan,delivered:entry.delivered,rows});
    return rows;
  }
  private current: any;
  private list: any;
  private index = 0;
  private entries: any[] = [];
  private older = "";
  private pages: string[] = [];
  private searches = new Map<string, any>();
  private plans = new Map<string, any>();
  private detail: any;
  private extended: any;
  private plan: any;
  private editing = false;
  private hidden = false;
  private fieldIndex = 0;
  private thinking = false;
  private option = -1;
  private live: any;
  private stopping = "";
  private settings: string[] = [];
  private message = "";
  private answered = "";
  private automatic = false;

  enter(u: UI) {
    if (u.target?.session) u.session = u.target.session;
    if (!u.session) u.session = u.project?.sessions?.[0]?.session ?? "";
    if (this.current?.session !== u.session) this.clear();
  }

  private clear() {
    this.current = this.list = this.detail = this.extended = this.plan = this.live = undefined;
    this.plans.clear();
    this.searches.clear();
    this.pages = [];
    this.entries = [];
    this.hidden = this.editing = this.thinking = this.automatic = false;
    this.settings = [];
    this.older = this.stopping = this.answered = "";
    this.index = this.fieldIndex = 0;
    this.option = -1;
  }

  private open(u: UI, s: any, keepDraft = false) {
    if (!keepDraft) this.message = "";
    this.clear();
    u.session = s.session;
    u.doc = s.document;
    this.automatic = !!s.autoConfirmPlan;
    u.reset();
    u.refresh();
  }

  async refresh(u: UI) {
    if (!u.session || !u.api.has("getSession")) return;
    const id = u.session;
    const s = await u.api.get(path(id));
    if (u.session !== id || u.page !== 1) return;
    u.doc = s.document;
    if (this.current && this.current.session !== s.session) this.clear();
    const old = this.current?.awaiting;
    const a = s.awaiting;
    if (idOf(old) !== idOf(a)) {
      if (old && this.answered !== idOf(old)) {
        const why = a?.kind === "plan" ? t.replaced : t.closed;
        if (u.prompting) {
          u.cancel(why);
        } else u.note(why);
      }
      this.answered = "";
      this.plan = this.detail = this.extended = undefined;
      this.option = -1;
      this.hidden = this.editing = this.thinking = false;
      this.fieldIndex = 0;
      this.pages = [];
      u.reset();
    }
    this.current = s;
    if (this.stopping && s.turn !== this.stopping) this.stopping = "";
    if (!this.live || !s.live || this.live.call !== s.live.call || this.live.attempt !== s.live.attempt || this.live.length <= s.live.length) {
      this.live = s.live && structuredClone(s.live);
    }
    if (a?.kind === "plan" && !this.plan && u.api.has("getPlan")) {
      const p = await u.api.get("/v1/plans/" + enc(a.plan));
      if (idOf(this.current?.awaiting) !== a.plan) return;
      this.plans.set(a.plan, p);
      this.plan = structuredClone(p);
      u.reset();
    }
    if (!u.api.has("listSessionItems")) return;
    const token = this.pages.at(-1) ?? "";
    const result = await u.api.get(path(id) + "/items" + page(token));
    if (u.session !== id || (this.pages.at(-1) ?? "") !== token) return;
    this.entries = result.items.toReversed();
    this.older = result.nextPage ?? "";
    this.automatic = !!s.autoConfirmPlan && !a?.plan && !this.entries.some(e => e.kind === "plan") && !this.older;
    const lookups = this.entries.filter(e => e.kind === "tool_call" && e.refs?.trace);
    if (u.api.has("getSearch")) {
      for (const e of lookups) {
        const trace = e.refs.trace;
        if (!this.searches.has(trace)) this.searches.set(trace, await u.api.get("/v1/searches/" + enc(trace)));
      }
    }
    for (const entry of this.entries) {
      if (entry.kind !== "plan" || entry.state !== "confirmed" || !u.api.has("getPlan") || this.plans.get(entry.plan)?.state === entry.state) continue;
      this.plans.set(entry.plan, await u.api.get("/v1/plans/" + enc(entry.plan)));
    }
    for (const id of this.searches.keys()) if (!lookups.some(e => e.refs.trace === id)) this.searches.delete(id);
    for (const id of this.plans.keys()) if (id !== a?.plan && !this.entries.some(e => e.plan === id)) this.plans.delete(id);
  }

  event(u: UI, event: string, data: any) {
    if (event === "reset") {
      this.live = undefined;
      if (data.reason !== "instance") this.clear();
      if (data.reason === "history") this.message = "";
      return;
    }
    if (event === "settled" && data.state === "not_recorded") this.answered = "";
    if (data?.session !== u.session || !this.current) return;
    if (event === "session") {
      for (const prop of ["state", "turn", "steps", "pausedFor", "waiting"]) this.current[prop] = data[prop];
      if (data.turn !== this.stopping) this.stopping = "";
    }
    if (event === "delta") {
      if (data.offset === 0) this.live = { call: data.call, attempt: data.attempt, length: 0, content: {text: "", marks: []} };
      const live = this.live;
      if (!live || live.call !== data.call || live.attempt !== data.attempt || data.offset !== live.length) {
        if (this.live !== null) u.refresh();
        this.live = null;
        return;
      }
      live.content.text += data.text;
      live.length += Array.from(data.text).length;
    }
    if (event !== "ledger") return;
    if (["model.responded", "assistant.visible"].includes(data.type) && data.data.call === this.live?.call) this.live = null;
    if (data.type === "exec.completed" && data.data.leftovers) u.note(t.leftovers(data.data.leftovers));
    if (data.type === "plan.confirmed") this.automatic = false;
    if (data.type === "model.requested") {
      for (const e of this.entries) if (e.kind === "user_message" && data.data.inputs?.includes(e.input)) e.delivered = true;
    }
  }

  private form(u: UI, a: any): View {
    const rows: Row[] = [], keys: Hint[] = [], sticky: Row[] = [];
    if (this.answered) return {title: t.session, rows:[[dim(t.updating)]], keys};
    const w = u.width;
    let title = t.session;
    let focus: number | undefined;
    if (a.kind === "plan" && this.plan) {
      const p = this.plan;
      title = t.plan(p.version);
      sticky.push([accent(t.work), p.received ? dim("   " + t.received) : ""]);
      for (const [i, name] of planFields.entries()) {
        if (["registries", "include", "outline"].includes(name)) rows.push([]);
        const text = name === "outline" ? p.outline.map((v: any) => v.title).join("\n") : field(p, name);
        const gap = name === "yearFrom" || name === "yearTo" ? t.unrestricted : t.none;
        const selected = this.editing && this.fieldIndex === i;
        if (selected) focus = rows.length;
        const changed = field(p, name) !== field(this.plans.get(p.plan), name);
        const left = [[selected ? accent("› ") : "  ", selected || changed ? accent(t.fields[name]) : dim(t.fields[name])]];
        rows.push(...beside(left, 17, para(text || gap, w - 17, name === "question" ? bold : undefined)));
      }
      if (this.thinking) rows.push([], ...para(t.thinking, w));
      if (this.editing) {
        keys.push(["↑↓", t.choose], ["Enter", t.change], ["Esc", t.showPlan]);
      } else if (u.api.can("confirmPlan")) {
        if (u.seen) keys.push(["p", t.approve]);
        else rows.push([], [dim(t.readPlan)]);
        keys.push(["f", t.year], ["e", t.edit]);
      }
    } else if (a.kind === "query") {
      rows.push(...work(a.query, w), [], ...para(t.query(a.provider), w, bold));
      if (u.api.can("decideQuery")) {
        if (u.seen) keys.push(["s", t.allow]);
        keys.push(["d", t.deny]);
      }
    } else if (a.kind === "escalation") {
      const e = a.escalation;
      rows.push(...work(e.message, w), []);
      for (const [i, option] of e.options.entries()) {
        if (this.option === i) focus = rows.length;
        rows.push(...beside([[this.option === i ? accent("› ") : "  ", dim(String(i + 1))]], 5, work(option, w - 5)));
      }
      if (u.api.can("answerEscalation")) {
        if (e.options.length) keys.push(["↑↓", t.chooseAnswer]);
        keys.push(["a", this.option < 0 ? t.freeText : t.option]);
      }
    } else {
      rows.push([dim(t.paused)]);
    }
    if (!this.editing) {
      if (u.api.can("sendInput")) keys.push(["i", t.message]);
      keys.push(["Esc", t.hide]);
    }
    return { title, rows, keys, sticky, ...(focus !== undefined && {focus}) };
  }

  private conversation(u: UI): View {
    const rows: Row[] = [], keys: Hint[] = [];
    const w = u.width;
    const s = this.current;
    if (!s) return { title: t.session, rows: [[dim(u.api.has("getSession") ? t.loading : t.unavailable)]], keys };
    if (this.detail) {
      const e = this.detail;
      const search = this.searches.get(e.refs?.trace);
      rows.push(...entryRows(e, w, search, this.plans.get(e.plan)));
      if (search) {
        rows.push([], [bold(t.search)]);
        if (!search.results.length) rows.push([dim(t.noResult)]);
        for (const r of search.results) {
          rows.push(...para([r.title, r.host, r.year].filter(Boolean).join("  ·  "), w));
        }
      }
      const content = e.content ?? e.summary ?? e.escalation?.message;
      if (this.extended) rows.push([], [bold(t.full)], ...work(this.extended, w));
      else if (content?.truncated && content.blob && u.api.has("getBlob")) keys.push(["v", t.whole]);
      if (e.kind === "user_message" && e.received && !e.delivered && u.api.can("sendInput")) keys.push(["i", t.copy]);
      keys.push(["Esc", t.back]);
      return {title: t.session, rows, keys};
    }
    let focus = 0;
    for (const [i, e] of this.entries.entries()) {
      const selected = i === this.entries.length - 1 - this.index;
      if (selected) focus = rows.length;
      if (e.kind === "tool_call") {
        const state = lookup(t.taskStates, e.state) ?? t.stateUnknown;
        const room = w - 31 - state.length;
        const summary = e.summary;
        const first = markedLines(summary.text, summary.marks ?? [], room - 1)[0] ?? [];
        const excerpt = summary.truncated || first.map(part => part.text).join("") !== clean(summary.text);
        const line = first.map(part => ({text: part.text, color: "cyan", underline: part.marked}));
        rows.push([selected ? accent("› ") : "  ", dim(t.work), dim(" │ "),
          ...pad([...line, excerpt ? "…" : ""], room), dim("  " + state)]);
        const next = this.searches.get(e.refs?.trace);
        if (next) rows.push(...registryRows(next, w));
        if (e.reason) rows.push(...para(reason(e.reason), w, warn));
      } else {
        const details = this.renderedEntry(e,w-2);
        rows.push(...beside([[selected ? accent("›") : " "]], 2, details));
      }
      rows.push([]);
    }
    if (!this.pages.length) {
      if (this.live?.content?.text) rows.push(...work(this.live.content, w));
      if (s.state === "idle" && !this.entries.some(e => e.kind !== "epoch")) rows.push([bold(t.emptyConversation)]);
      if (this.stopping) {
        rows.push([warn(t.stopping)]);
        if (u.project.jobs?.length) rows.push([dim(t.jobs)]);
      }
      if (this.settings.length) {
        rows.push(...para(t.changed, w, warn), ...para(this.settings.join(", "), w));
      } else if (s.state === "ended") rows.push(...para(t.ended, w));
      else if (s.state === "paused") rows.push(...para(lookup(t.states, s.pausedFor) ?? t.paused, w));
      if (s.awaiting) keys.push(["p", s.awaiting.kind === "plan" ? t.showPlan : t.answer]);
      if (this.canWrite(u)) {
        keys.push(["i", s.state === "running" ? t.queue : t.message]);
        if (s.state === "running") keys.push(["m", t.steer]);
      }
      if (s.turn && !this.stopping && u.api.can("abortTurn")) keys.push(["x", t.stop]);
      if (s.state === "paused" && choices.has(s.pausedFor) && u.api.can("resumeSession")) keys.push(["r", t.resume]);
      if (u.api.can("createSession")) keys.push(["c", t.continue]);
    }
    if (this.entries.length) keys.push(["↑↓", t.choose], ["Enter", t.details]);
    if (this.older) keys.push(["[", t.older]);
    if (this.pages.length) keys.push(["]", t.newer]);
    if (this.entries.length && u.api.can("branchSession")) keys.push(["b", t.branch]);
    return { title: t.session, rows, keys, ...(this.automatic && {sticky: [[warn(t.autoPending)]]}), ...(this.index ? { focus } : { bottom: true }) };
  }

  view(u: UI): View {
    if (this.list) {
      const rows: Row[] = this.list.items.map((s: any, i: number) => [
        i === this.index ? accent("› ") : "  ", dim(clean(s.startedAt).slice(0, 16).replace("T", " ") + "   "),
        short(clean(s.document), u.width - 40), "   ", dim(clean(s.state)),
      ]);
      const keys: Hint[] = [];
      if (rows.length) keys.push(["↑↓", t.choose], ["Enter", t.open]);
      else rows.push([dim(t.empty)]);
      if (this.list.nextPage) keys.push(["]", t.next]);
      keys.push(["Esc", t.back]);
      return { title: t.list, rows, keys, focus: this.index };
    }
    if (!this.hidden && this.current?.awaiting) return this.form(u, this.current.awaiting);
    const view = u.session ? this.conversation(u) : {
      title: t.session, rows: [[bold(t.start)], [], ...para(t.intro, u.width), ...para(t.firstPlan, u.width, dim)], keys: [] as Hint[],
    };
    if (!this.detail) {
      if (u.api.can("createSession")) view.keys.push(["n", t.new], ["N", t.automatic]);
      if (u.api.has("listSessions") && u.api.has("getSession")) view.keys.push(["l", t.list]);
    }
    return view;
  }

  private canWrite(u: UI) {
    const s = this.current;
    return !!s && ["running", "idle", "paused"].includes(s.state) && s.pausedFor !== "context_too_small" &&
      !this.settings.length && u.api.can("sendInput");
  }

  private async send(u: UI, op: string, endpoint: string, body: any, key: string) {
    const answering = ["confirmPlan", "answerEscalation", "decideQuery"].includes(op);
    if (answering) this.answered = idOf(this.current?.awaiting);
    try {
      return await u.command(op, endpoint, body, key);
    } catch (error: any) {
      if (answering) this.answered = "";
      if (error.code === "settings_changed") {
        this.hidden = true;
        this.settings = error.details?.changed ?? [];
        u.cancel(t.changed);
      } else if (["plan_superseded", "plan_already_confirmed", "already_answered"].includes(error.code)) {
        u.cancel(error.code === "plan_superseded" ? t.replaced : t.closed);
        u.refresh();
      } else if (error.code === "session_active" && error.details?.session) {
        u.cancel(t.active);
        this.open(u, error.details.session);
      } else throw error;
    }
  }

  private write(u: UI, input: string, steer = false) {
    const s = this.current;
    const waiting = s.awaiting?.kind;
    const after = waiting === "query" || waiting === "escalation";
    const queued = !steer && s.state === "running";
    let line = (steer ? t.direct : queued ? t.sendLater : t.sendNow)(s.document);
    if (after) line += " " + t.questionFirst;
    if (waiting === "plan") line += " " + t.unrelated;
    const limit = u.api.capabilities.limits.inputTextBytes;
    u.confirm(line, steer ? t.steer : queued ? t.queue : t.send, async (key, text) => {
      this.message = text;
      const r = await this.send(u, "sendInput", path(s.session) + "/input", { text, mode: steer ? "steer" : "queue" }, key);
      if (!r) return;
      this.message = "";
      if (waiting === "plan" && this.current?.awaiting?.plan === s.awaiting.plan) this.thinking = true;
      if (r.blockedBy) u.note(t.questionFirst);
    }, { input, multiline: true, required: true, validate: text => new TextEncoder().encode(text).length > limit ? t.tooLong(limit) : undefined });
  }

  private edit(u: UI, name: keyof typeof t.fields) {
    const p = this.plan;
    const label = t.fields[name];
    const hint = name === "outline" ? t.sections : Array.isArray(p.scope[name]) ? t.split : "";
    u.confirm(label + (hint ? " · " + hint : ""), t.apply, async (_, text) => {
      if (this.plan !== p) return;
      change(p, name, text);
      u.reset();
    }, {input: field(p, name), validate: text => change(structuredClone(p), name, text)});
  }

  private formKey(u: UI, a: any, k: string) {
    const p = this.plan;
    const delta = k === "up" ? -1 : k === "down" ? 1 : 0;
    if (k === "esc") {
      if (this.editing) this.editing = false;
      else this.hidden = true;
      u.reset();
    } else if (a.kind === "plan" && p && this.editing) {
      if (delta) this.fieldIndex = Math.max(0, Math.min(planFields.length - 1, this.fieldIndex + delta));
      else if (k === "enter") this.edit(u, planFields[this.fieldIndex]!);
      else return false;
    } else if (k === "i" && this.canWrite(u)) this.write(u, this.message);
    else if (a.kind === "plan" && p && u.api.can("confirmPlan") && k === "e") this.editing = true;
    else if (a.kind === "plan" && p && u.api.can("confirmPlan") && k === "f") this.edit(u, "yearFrom");
    else if (a.kind === "plan" && p && u.api.can("confirmPlan") && k === "p") {
      if (!u.seen) u.note(t.readPlan);
      else if (p.scope.yearFrom > p.scope.yearTo) u.note(t.yearOrder);
      else {
        const body = edits(p, this.plans.get(p.plan));
        u.confirm(t.beforePlan(p.version, p.document), t.approve, async key => {
          if (this.plan === p) await this.send(u, "confirmPlan", "/v1/plans/" + enc(p.plan) + "/confirm", body, key);
        });
      }
    } else if (a.kind === "query" && u.api.can("decideQuery") && (k === "d" || k === "s" && u.seen)) {
      const send = k === "s";
      const endpoint = path(u.session) + "/queries/" + enc(a.invocation);
      u.confirm((send ? t.consent : t.decline)(a.provider), send ? t.allow : t.deny, async key => {
        if (idOf(this.current?.awaiting) === idOf(a)) await this.send(u, "decideQuery", endpoint, {send}, key);
      });
    } else if (a.kind === "escalation" && u.api.can("answerEscalation") && (k === "a" || delta)) {
      const e = a.escalation;
      if (delta) this.option = Math.max(-1, Math.min(e.options.length - 1, this.option + delta));
      else {
        const option = this.option;
        const line = option < 0 ? t.sendAnswer : t.optionNumber(option + 1) + " · " + t.sendAnswer;
        u.confirm(line, t.answer, async (key, text) => {
          if (idOf(this.current?.awaiting) !== idOf(a)) return;
          await this.send(u, "answerEscalation", "/v1/escalations/" + enc(e.escalation) + "/answer",
            {text, ...(option >= 0 && {option})}, key);
        }, {input: "", required: true, multiline: true});
      }
    } else if (this.canWrite(u) && (k.length === 1 || /^yes$/i.test(k))) this.write(u, k);
    else return false;
    return true;
  }

  async key(u: UI, k: string): Promise<boolean> {
    const s = this.current;
    const delta = k === "up" ? -1 : k === "down" ? 1 : 0;
    if ((k === "ctrl+x" || !u.prompting && k === "x" && !this.list && !this.detail) && s?.turn && !this.stopping && u.api.can("abortTurn")) {
      this.stopping = s.turn;
      u.draw();
      try {
        const result = await this.send(u, "abortTurn", path(s.session) + "/abort", {turn: s.turn}, crypto.randomUUID());
        if (!result?.changed) this.stopping = "";
      } catch (e) { this.stopping = ""; throw e; }
    } else if (u.prompting) return false;
    else if (this.list) {
      if (delta) this.index = Math.max(0, Math.min(this.list.items.length - 1, this.index + delta));
      else if (k === "enter" && this.list.items[this.index]) this.open(u, this.list.items[this.index]);
      else if (k === "esc") { this.list = undefined; this.index = 0; u.reset(); }
      else if (k === "]" && this.list.nextPage) {
        this.list = await u.api.get("/v1/sessions" + page(this.list.nextPage));
        this.index = 0;
        u.reset();
      } else return false;
    } else if (!this.hidden && s?.awaiting) return this.answered ? true : this.formKey(u, s.awaiting, k);
    else if (this.detail) {
      const e = this.detail;
      const content = e.content ?? e.summary ?? e.escalation?.message;
      if (k === "esc") { this.detail = this.extended = undefined; u.reset(); }
      else if (k === "v" && content?.truncated && content.blob && u.api.has("getBlob")) {
        const raw = await u.api.blob(content.blob);
        this.extended = {...content, text: new TextDecoder().decode(raw), truncated: false};
      } else if (k === "i" && e.kind === "user_message" && e.received && !e.delivered && this.canWrite(u)) this.write(u, e.text);
      else return false;
    } else if ((k === "n" || k === "N") && u.api.can("createSession")) {
      const auto = k === "N";
      u.confirm(t.name + "\n" + (auto ? t.automaticCost : t.create), t.new, async (key, document) => {
        const result = await this.send(u, "createSession", "/v1/sessions", {document, ...(auto && {autoConfirmPlan: true})}, key);
        if (result?.session) this.open(u, result.session);
      }, {input: "", required: true, validate: text => validName(text) ? undefined : t.badName});
    } else if (k === "l" && u.api.has("listSessions") && u.api.has("getSession")) {
      this.list = await u.api.get("/v1/sessions");
      this.index = 0;
      u.reset();
    } else if (!s) return false;
    else if ((k === "[" && this.older) || (k === "]" && this.pages.length)) {
      if (k === "[") this.pages.push(this.older);
      else this.pages.pop();
      this.index = 0;
      u.reset();
      u.refresh();
    } else if (delta && this.entries.length) {
      this.index = Math.max(0, Math.min(this.entries.length - 1, this.index - delta));
    } else if (k === "enter" && this.entries.length) {
      this.detail = this.entries.at(-1 - this.index);
      u.reset();
    } else if (k === "b" && this.entries.length && u.api.can("branchSession")) {
      const entry = this.entries.at(-1 - this.index);
      u.confirm(t.event + "\n" + t.fromEvent(s.document), t.branch, async (key, text) => {
        const result = await this.send(u, "branchSession", path(s.session) + "/branch", {from: Number(text)}, key);
        if (result?.session) this.open(u, result.session);
      }, {input: String(entry.seq), validate: value => /^\d+$/.test(value) && Number.isSafeInteger(Number(value)) ? undefined : t.invalidEvent});
    } else if (this.pages.length) return false;
    else if (k === "p" && s.awaiting) { this.hidden = false; u.reset(); }
    else if (k === "c" && u.api.can("createSession")) {
      u.confirm(t.startFrom(s.document, s.state !== "ended"), t.continue, async key => {
        const result = await this.send(u, "createSession", "/v1/sessions", {document: s.document, continues: s.session}, key);
        if (result?.session) this.open(u, result.session, true);
      });
    } else if (k === "r" && s.state === "paused" && choices.has(s.pausedFor) && u.api.can("resumeSession")) {
      u.confirm(t.resumeNow(s.document), t.resume, async key => { await this.send(u, "resumeSession", path(s.session) + "/resume", {}, key); });
    } else if ((k === "i" || k === "m" && s.state === "running") && this.canWrite(u)) this.write(u, this.message, k === "m");
    else return false;
    return true;
  }
}
