// SPDX-License-Identifier: AGPL-3.0-only
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { basename, resolve } from "node:path";
import { copy as t } from "./copy.ts";
import { sessionCopy as s } from "./copy.ts";
import { clean, wrap } from "./text.ts";
import { accent, bad, beside, bold, dim, enc, pane, para, warn, type Hint, type Row, type Screen, type UI, type View } from "./ui.ts";

const literal = (text: string, width: number): Row[] =>
  wrap(clean(text, "verbatim", true), width).map(line => [line]);
const who = (name: string) => name === "interrupted_run" ? t.interrupted :
  Object.hasOwn(t.who, name) ? t.who[name]! : t.unknownWho;
const arrow = (active: boolean) => active ? accent("› ") : "  ";

export class Workspace implements Screen {
  private files: any[] = [];
  private partial = false;
  private index = 0;
  private file: any;
  private versions: any[] = [];
  private runs: any;
  private token = "";
  private content: string | undefined;

  private get items() {
    return this.file ? this.versions : this.runs?.items ?? this.files;
  }

  event(_u: UI, event: string) {
    if (event === "reset") Object.assign(this, new Workspace());
  }

  async refresh(u: UI) {
    if (this.runs && u.api.has("listShellRuns")) {
      const args = new URLSearchParams();
      if (u.session) args.set("session", u.session);
      if (this.token) args.set("page", this.token);
      this.runs = await u.api.get("/v1/workspace/runs" + (args.size ? "?" + args : ""));
    } else if (u.api.has("getWorkspace")) {
      const tree = await u.api.get("/v1/workspace");
      this.files = tree.files;
      this.partial = tree.truncated;
      if (this.file) {
        const active = this.files.find(item => item.path === this.file.path);
        if (!active || active.kind !== "file" || active.sha256 !== this.file.sha256) {
          this.file = this.content = undefined;
          this.versions = [];
          this.index = 0;
          u.cancel(t.changedFile);
          u.reset();
        } else if (u.api.has("getWorkspaceHistory")) {
          const history = await u.api.get("/v1/workspace/history?path=" + enc(this.file.path));
          this.versions = history.versions;
        }
      }
    }
    this.index = Math.min(this.index, Math.max(0, this.items.length - 1));
  }

  view(u: UI): View {
    const w = u.width;
    const rows: Row[] = [], keys: Hint[] = [];
    const chosen = this.items[this.index];
    let focus = 0;
    if (this.content !== undefined) {
      rows.push(...literal(this.content, w));
    } else if (this.runs) {
      rows.push(pane(t.runs, w), []);
      if (!chosen) rows.push([dim(t.noRuns)]);
      for (const [i, run] of this.items.entries()) {
        if (i === this.index) focus = rows.length;
        const state = run.exit != null ? t.exit + " " + run.exit : s.runStates[run.state] ?? t.fallback;
        rows.push(...beside([[arrow(i === this.index), dim(state)]], 16, para(run.command, w - 16, bold)));
        if (i !== this.index) continue;
        for (const path of run.changed) rows.push(...literal(path, w));
        if (run.changesOmitted) rows.push([warn(run.changesOmitted + " " + t.extra)]);
        if (run.leftovers) rows.push([warn(s.leftovers(run.leftovers))]);
        for (const name of ["stdout", "stderr"]) {
          if (run[name]?.preview) rows.push(...para(run[name].preview, w, dim));
        }
        if (run.truncated) rows.push([warn(t.cut)]);
        rows.push([]);
      }
      if (chosen?.stdout && u.api.has("getBlob")) keys.push(["o", t.output]);
      if (chosen?.stderr && u.api.has("getBlob")) keys.push(["e", t.errors]);
      if (this.runs.nextPage) keys.push(["]", t.next]);
    } else if (this.file) {
      rows.push(...literal(this.file.path, w), ...literal(this.file.sha256, w), [], pane(t.versions, w), []);
      if (!chosen) rows.push([dim(s.noVersions)]);
      for (const [i, v] of this.versions.entries()) {
        if (i === this.index) focus = rows.length;
        rows.push(...beside([[arrow(i === this.index), clean(v.at)]], 29,
          para((v.blob ? "" : s.deleted + " · ") + who(v.by), w - 29)));
      }
      if (chosen?.blob && u.api.has("getBlob")) keys.push(["Enter", t.contents]);
      if (chosen?.blob && u.api.can("restoreWorkspaceFile")) keys.push(["r", t.restore]);
    } else {
      if (!chosen) rows.push([dim(t.emptyFiles)]);
      for (const [i, file] of this.files.entries()) {
        if (i === this.index) focus = rows.length;
        const label = file.kind === "file" ? who(file.changedBy) : Object.hasOwn(t.who, file.kind) ? t.who[file.kind]! : t.who.other!;
        const n = Math.floor(w * 0.6);
        rows.push(...beside(beside([[arrow(i === this.index)]], 2, literal(file.path, n - 4)), n, para(label, w - n, dim)));
        if (file.kind === "file" && file.sha256) rows.push(...literal(file.sha256, w - 2).map(([text]) => ["  ", dim(text as string)]), []);
      }
      if (this.partial) rows.push([warn(t.partial)]);
      if (chosen?.kind === "file" && chosen.sha256 && u.api.has("getWorkspaceHistory")) keys.push(["Enter", t.versions]);
      if (u.api.has("listShellRuns")) keys.push(["c", t.runs]);
    }
    if (this.items.length > 1 && this.content === undefined) keys.unshift(["↑↓", t.move]);
    if (this.file || this.runs) keys.push(["Esc", t.back]);
    return {title: t.files, rows, keys, focus};
  }

  async key(u: UI, k: string) {
    const chosen = this.items[this.index];
    if (k === "esc" && (this.file || this.runs)) {
      if (this.content !== undefined) this.content = undefined;
      else {
        this.runs = this.file = undefined;
        this.token = "";
        this.index = 0;
        u.refresh();
      }
    } else if (this.content !== undefined) return false;
    else if (k === "up" || k === "down") {
      this.index = Math.max(0, Math.min(this.items.length - 1, this.index + (k === "up" ? -1 : 1)));
    } else if (this.runs) {
      const output = k === "o" ? chosen?.stdout : k === "e" ? chosen?.stderr : null;
      if (output && u.api.has("getBlob")) this.content = new TextDecoder().decode(await u.api.blob(output.blob));
      else if (k === "]" && this.runs.nextPage) {
        this.token = this.runs.nextPage;
        this.index = 0;
        await this.refresh(u);
      } else return false;
    } else if (this.file) {
      if (!chosen?.blob) return false;
      if (k === "enter" && u.api.has("getBlob")) this.content = new TextDecoder().decode(await u.api.blob(chosen.blob));
      else if (k === "r" && u.api.can("restoreWorkspaceFile")) {
        const file = this.file;
        const body = {path: file.path, blob: chosen.blob, expected: file.sha256};
        u.confirm(t.restoreAsk(clean(file.path, "verbatim"), clean(chosen.at)), t.restore, async key => {
          if (file !== this.file) return;
          try {
            await u.command("restoreWorkspaceFile", "/v1/workspace/restore", body, key);
            this.file = undefined;
            this.index = 0;
          } catch (e: any) {
            if (e.code === "content_changed") u.refresh();
            throw e;
          }
        });
      } else return false;
    } else if (k === "c" && u.api.has("listShellRuns")) {
      this.runs = {items: []};
      this.index = 0;
      await this.refresh(u);
    } else if (k === "enter" && chosen?.kind === "file" && chosen.sha256 && u.api.has("getWorkspaceHistory")) {
      this.file = chosen;
      this.index = 0;
      await this.refresh(u);
    } else return false;
    u.reset();
    return true;
  }
}

async function readBibliography(u: UI, path: string) {
  const name = basename(path);
  if (!/\.(bib|tex|json)$/.test(name) || path.includes("\0")) throw new Error(t.invalidFile);
  const file = await open(resolve(u.api.root, path), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || !stat.size) throw new Error(t.invalidFile);
    const limit = u.api.capabilities.limits.bibliographyBytes;
    if (stat.size > limit) throw new Error(t.large);
    const bytes = Buffer.alloc(stat.size + 1);
    const {bytesRead} = await file.read(bytes, 0, bytes.length, 0);
    if (bytesRead !== stat.size) throw new Error(t.changedFile);
    const content = new TextDecoder("utf-8", {fatal: true}).decode(bytes.subarray(0, bytesRead));
    if (!content.trim()) throw new Error(t.invalidFile);
    return {name, content};
  } finally { await file.close(); }
}

function verdict(value?: string) {
  return value === "pass" ? t.ok : value === "fail" ? t.fail : value === "inconclusive" ? t.inconclusive :
    value === "pending" ? s.pending : t.unknown;
}

export class Bibliography implements Screen {
  private file: {name:string; content:string} | undefined;
  private job: any;

  event(u: UI, event: string, data: any) {
    if (event === "reset") {
      this.job = undefined;
      if (data.reason === "history") this.file = undefined;
    }
    if (event === "job" && data.job === this.job?.job && data.revision > this.job.revision) {
      this.job = data;
      if (!["running", "queued"].includes(data.state)) u.refresh();
    }
  }

  async refresh(u: UI) {
    const id = this.job?.job;
    if (!id || !u.api.has("getJob")) return;
    const job = await u.api.get("/v1/jobs/" + enc(id));
    if (id === this.job?.job && job.revision >= (this.job.revision ?? 0)) this.job = job;
  }

  view(u: UI): View {
    const w = u.width;
    const rows: Row[] = [], keys: Hint[] = [];
    const report = this.job?.result?.bibliography;
    if (report) {
      rows.push(...literal(report.name, w), [], pane(t.checkSource, w), []);
      if (!report.entries.length) rows.push([dim(t.emptyBib)]);
      for (const entry of report.entries) {
        const title = clean(entry.key) + "   " + clean(entry.title);
        const state = verdict(entry.verdict);
        const style = entry.verdict === "fail" ? bad : entry.verdict === "pass" ? bold : warn;
        rows.push(...beside([[style(state)]], 25, para(title, w - 25)));
        const identity = entry.identity?.reason === "title_mismatch" ? t.mismatch : verdict(entry.identity?.state);
        rows.push(...para(t.identity + " · " + identity + "    " + t.integrity + " · " + verdict(entry.integrity?.state), w, dim));
        if (entry.newerVersion) rows.push(...para(t.newer + "   " + entry.newerVersion, w));
        rows.push([]);
      }
      if (report.missingKeys.length) rows.push([bold(t.missingKeys)], ...para(report.missingKeys.join(", "), w, warn));
      if (report.bundle) rows.push(...literal(report.bundle.file, w));
    } else if (this.job) {
      rows.push([bold(t.jobState[this.job.state] ?? t.fallback)]);
      if (this.job.error) rows.push(...para(this.job.error.message, w, warn));
      if (this.job.progress) {
        const p = this.job.progress;
        rows.push(...para(p.phase + "   " + p.done + (p.total == null ? "" : "/" + p.total), w));
      }
    } else if (this.file) {
      rows.push(...literal(this.file.name, w), [], ...literal(this.file.content, w));
    } else rows.push(...para(t.intro, w));
    if (!u.api.has("checkBibliography")) rows.push([dim(t.unavailableCheck)]);
    else if (!["running", "queued"].includes(this.job?.state)) {
      keys.push(["f", t.file]);
      if (this.file && u.api.can("checkBibliography")) keys.push(["l", t.local], ["o", t.online]);
    }
    return {title: t.bib, rows, keys};
  }

  async key(u: UI, k: string) {
    if (!u.api.has("checkBibliography") || ["running", "queued"].includes(this.job?.state)) return false;
    if (k === "f") {
      u.ask(t.path, t.file, "", async value => {
        try {
          this.file = await readBibliography(u, value);
          this.job = undefined;
          u.reset();
        } catch (e: any) {
          if (e.code === "ENOENT" || e.code === "EACCES") u.error(e);
          else u.note([t.large, t.changedFile].includes(e.message) ? e.message : t.invalidFile);
        }
      });
    } else if ((k === "o" || k === "l") && this.file && u.api.can("checkBibliography")) {
      const online = k === "o", file = this.file;
      u.confirm(t.checkFile(clean(file.name, "verbatim"), online), online ? t.online : t.local, async key => {
        const result = await u.command("checkBibliography", "/v1/bibliographies/check", {...file, consentOnline: online, bundle: true}, key);
        this.job = result.job;
        u.reset();
        await this.refresh(u);
      });
    } else return false;
    return true;
  }
}
