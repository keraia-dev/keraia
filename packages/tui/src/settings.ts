// SPDX-License-Identifier: AGPL-3.0-only
import { clean } from "./text.ts";
import { accent, beside, bold, dim, pad, pane, para, type Row, type Screen, type UI, type View } from "./ui.ts";
import { settingsCopy as t } from "./copy.ts";

const roles = Object.keys(t.roleNames) as (keyof typeof t.roleNames)[];

function current(binding: any) {
  if (binding?.method === "none") return t.none;
  if (binding?.method === "minicheck") return binding.model;
  if (binding?.method !== "llm") return t.unknown;
  const place = binding.endpoint === "local" ? t.local : binding.endpoint === "remote" ? t.remote : t.unknown;
  return [binding.model, binding.provider, place].join(" · ");
}

export class Settings implements Screen {
  private role = 0;
  private choices = roles.map(() => -1);
  private previous = [...this.choices];

  enter() { this.previous = [...this.choices]; }
  async refresh() {}

  view(u: UI): View {
    const first = u.target?.first;
    const selected = roles[this.role]!;
    const left = Math.floor((u.width - 3) / 2);
    const right = u.width - left - 3;
    const roomy = u.height >= 14;
    const list: Row[] = [pane(t.roles, left, true)];
    const methods: Row[] = [pane(t.roleNames[selected][0] + " · " + t.method, right)];
    if (roomy) { list.push([]); methods.push([]); }
    let focus = 0;
    for (const [i, role] of roles.entries()) {
      const [name, description] = t.roleNames[role];
      const active = i === this.role;
      if (active) focus = list.length;
      const option = t.methods[this.choices[i]!]?.[0];
      list.push([...pad([active ? accent("› " + name) : "  " + name], 17), option ? bold(option) : dim(t.unchanged)]);
      list.push(["  ", dim(description)]);
      if (roomy) list.push([]);
    }
    for (const [i, [name, detail]] of t.methods.entries()) {
      const active = this.choices[this.role] === i;
      methods.push([active ? accent("› " + name) : "  " + name], ["  ", dim(detail)]);
      if (roomy) methods.push([]);
    }
    methods.push(pane(t.current, right), ...para(clean(current(u.project?.roles?.[selected])), right));
    return {
      title: first ? t.first : t.title,
      rows: beside(list, left + 3, methods), focus,
      keys: [["↑↓", t.role], ["←→", t.pick], ["Enter", first ? t.next : t.back], ["Esc", first ? t.skip : t.cancel]],
    };
  }

  key(u: UI, k: string) {
    const step = k === "up" || k === "left" ? -1 : 1;
    if (k === "up" || k === "down") this.role = (this.role + step + roles.length) % roles.length;
    else if (k === "left" || k === "right") {
      const count = t.methods.length + 1;
      this.choices[this.role] = (this.choices[this.role]! + 1 + step + count) % count - 1;
    } else if (k === "enter" || k === "esc") {
      if (k === "esc") this.choices = [...this.previous];
      u.go(u.target?.from ?? 1);
      return true;
    } else return false;
    u.reset();
    return true;
  }
}
