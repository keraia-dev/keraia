// SPDX-License-Identifier: AGPL-3.0-only

// One line for a call of a tool. STREAM writes the same line into the event `tool.called` (../stream/summary.ts), and a test
// holds the two together: the conversation must not change its words when a client reads it again.

type Arguments = Readonly<Record<string, unknown>>;

/** Parsing more than this would hold up everybody for a line of text. */
const LARGEST = 1024 * 1024;

const said = (value: unknown): string => (typeof value === "string" ? value.replace(/\s+/g, " ").trim() : typeof value === "number" ? String(value) : "?");
const page = ({ page }: Arguments): string => (page === undefined ? "" : `, page ${said(page)}`);

const LINES: Readonly<Record<string, (args: Arguments) => string>> = {
  propose_plan({ outline }) {
    const sections = Array.isArray(outline) ? outline.length : 0;
    return `propose a plan with ${sections} section${sections === 1 ? "" : "s"}`;
  },
  search: ({ query }) => `search: ${said(query)}`,
  find: ({ query }) => `find: ${said(query)}`,
  web_search: ({ query }) => `search the web: ${said(query)}`,
  read: (args) => `read ${said(args["source"])}${page(args)}`,
  web_read: (args) => `read ${said(args["source"])}${page(args)}`,
  write_section: ({ section, mode }) => `${mode === "append" ? "add to" : "write"} section ${said(section)}`,
  revise: ({ claim, action }) => `${action === "retract" ? "retract" : "revise"} ${said(claim)}`,
  submit: () => "submit the document",
  escalate: ({ message }) => `ask the human: ${said(message)}`,
  ask_colleague: ({ purpose, question }) => `ask a colleague${purpose === "counter_evidence" ? " for counter-evidence" : purpose === "second_opinion" ? " for a second opinion" : ""}: ${said(question)}`,
  shell: ({ command }) => `run: ${said(command)}`,
  ws_read: ({ path }) => `read file ${said(path)}`,
  ws_write: ({ path }) => `write file ${said(path)}`,
  ws_edit: ({ path }) => `edit file ${said(path)}`,
};

/** `args` is the recorded JSON; for a tool nobody knows here, the line is the name of the tool. */
export function summaryOf(tool: string, args: string): string {
  const line = Object.hasOwn(LINES, tool) ? LINES[tool] : undefined;
  if (!line || args.length > LARGEST) return tool;
  try {
    const parsed: unknown = JSON.parse(args);
    return typeof parsed === "object" && parsed !== null ? line(parsed as Arguments) : tool;
  } catch {
    return tool;
  }
}
