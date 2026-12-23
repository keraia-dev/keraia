// SPDX-License-Identifier: AGPL-3.0-only

// `ws_read`, `ws_write` and `ws_edit`. Every write is recorded before it happens, so the ledger knows the content of a file
// of the agent before the file exists, and a crash in between cannot make it look like one of the person (WORK-04).

import { KERNEL_ACTOR, sha256 } from "@keraia/kernel/core";
import { EditError, type WorkFile, type WorkFolder, applyEdits, assertPlainPath } from "@keraia/kernel/workspace";
import { OneOf, Sha256, type SourceId, Strict, Type, type Ulid } from "@keraia/schema";
import { type Finish, type Tool, ToolDenied, ToolFailed } from "../../ports.ts";
import { type WorkDesk, alone, refusalOf } from "./desk.ts";
import { firstLook } from "./look.ts";
import { FILE_MARK, pageOf, textOf } from "./present.ts";
import { CHANGE_LIMITS } from "./versions.ts";

/** Characters of text that one call can write. */
const WRITTEN_CHARS = 1 << 20;
/** Texts with these endings are made by the build out of checked claims, and nowhere else. */
const BUILT = /\.(tex|bib|sty|cls|bbl)$/i;

const Path = (description: string) => Type.String({ minLength: 1, maxLength: 1024, description });
const Expected = Type.Unsafe<Sha256>({ ...Sha256, description: "The sha256 of the file as you have read it. If the file is another one by now, nothing is written." });

const READ = Strict({
  path: Path('Relative to the folder, for example "notes/draft.md".'),
  folder: Type.Optional({ ...OneOf("work", "library"), description: "`work`, the default, is yours. `library` holds the papers of the user: only its text files can be read here, for a PDF use `read`." }),
  offset: Type.Optional(Type.Integer({ minimum: 1, description: "The first line to show. Lines count from 1." })),
  limit: Type.Optional(Type.Integer({ minimum: 1, description: "The most lines to show." })),
});
const WRITE = Strict({
  path: Path("Relative to work/."),
  content: Type.String({ maxLength: WRITTEN_CHARS }),
  expect: Type.Optional(Type.Union([Expected, Type.Literal("absent")], { description: "Needed to replace a file: the sha256 of what you have read. Without it, or with `absent`, only a new file is written." })),
});
const EDIT = Strict({
  path: Path("Relative to work/."),
  expect: Expected,
  edits: Type.Array(Strict({ old: Type.String({ minLength: 1, description: "Exactly as it is in the file, with every space. It has to be there once." }), new: Type.String() }), { minItems: 1, maxItems: 100 }),
  replace_all: Type.Optional(Type.Boolean({ description: "Replace each `old` wherever it is." })),
});

function readFile(folder: WorkFolder, name: "work" | "library", path: string): WorkFile | undefined {
  try {
    assertPlainPath(path);
    return folder.read(path, CHANGE_LIMITS.fileBytes);
  } catch (error) {
    throw refusalOf(error, name);
  }
}

const readTool = ({ work, library }: WorkDesk): Tool => ({
  spec: { name: "ws_read", description: "Shows a text file of work/ or library/ and its sha256. What it shows is no source: it gives no handles, and no claim can cite it.", parameters: READ },
  async run({ arguments: given }) {
    const { path, folder = "work", offset = 1, limit = Infinity } = given as typeof READ.static;
    const file = readFile(folder === "work" ? work : library, folder, path);
    if (!file) throw new ToolDenied("path_forbidden", `There is no file ${JSON.stringify(`${folder}/${path}`)}.`);
    const text = textOf(file.bytes);
    if (text === undefined) throw new ToolDenied("path_forbidden", `${JSON.stringify(`${folder}/${path}`)} is not UTF-8 text.${folder === "library" ? " Papers are read with `read`." : " Look into it with a shell command."}`);
    const { lines, from, to, of, isCut } = pageOf(text, offset, limit);
    if (from > of) throw new ToolDenied("invalid_arguments", `The file has ${of} lines, so there is nothing from line ${from} on.`);
    const more = isCut ? ` Line ${from} is longer than a page, only its beginning is shown.` : to < of ? ` Go on with offset ${to + 1}.` : "";
    const content = `${FILE_MARK}\n${JSON.stringify(`${folder}/${path}`)}, ${file.sha256}, lines ${from} to ${to} of ${of}.${more}\n\n${lines}`;
    // A paper of the person, whether it was imported or not: an export must know that its text is in here.
    const sources: SourceId[] = folder === "library" ? [`file:${file.sha256}`] : [];
    return () => ({ content, output: { path, folder, sha256: file.sha256, bytes: file.bytes.length, from, to, of }, sources });
  },
});

/** Records the new content, then writes it. `alone` holds everybody else off. */
async function write(desk: WorkDesk, { session, path, found, text, by, signal }: { session: Ulid; path: string; found: WorkFile | undefined; text: string; by: "ws_write" | "ws_edit"; signal: AbortSignal }): Promise<Finish> {
  const { ports, work, versions } = desk;
  if (!text.isWellFormed()) throw new ToolDenied("invalid_arguments", "The text contains half of a character (a lone surrogate).");
  const content = new TextEncoder().encode(text);
  const hash = sha256(content);
  await firstLook(desk, session);
  const before = found ? await versions.keep(path, found.bytes, found.sha256) : null;
  const blob = await versions.store(content, hash);
  signal.throwIfAborted();
  await ports.journal.record((tx) => tx.append({ type: "workspace.written", actor: KERNEL_ACTOR, session, data: { path, before, blob, by } }));
  await ports.steps.reach("work.recorded");
  try {
    work.write(path, content, found);
  } catch (error) {
    // The ledger names a content that the file does not have. The next look at the folder says so.
    const refusal = refusalOf(error, "work");
    throw refusal instanceof ToolDenied ? new ToolFailed("exception", refusal.content) : refusal;
  }
  return () => ({ content: `${found ? "Replaced" : "Wrote"} ${JSON.stringify(`work/${path}`)}: ${content.length} bytes, ${hash}. It is not a source.`, output: { path, sha256: hash, bytes: content.length } });
}

function assertDraft(path: string): void {
  if (BUILT.test(path)) throw new ToolDenied("path_forbidden", "Files of this kind are written only by the build, out of checked claims. Text for the document goes through `write_section`; keep notes and drafts in a .md file.");
}

const differs = (path: string, found: WorkFile | undefined) => new ToolDenied("content_changed", found
  ? `${JSON.stringify(`work/${path}`)} exists and its sha256 is ${found.sha256}. Nothing was written. Read it, and give this hash as \`expect\` if you still want to change it.`
  : `There is no file ${JSON.stringify(`work/${path}`)}. Nothing was written.`);

const writeTool = (desk: WorkDesk): Tool => ({
  spec: { name: "ws_write", description: "Writes a whole text file in work/, for notes, drafts, data and scripts. To replace a file, give the sha256 of what you have read. Nothing in work/ is a source or part of the document.", parameters: WRITE },
  run: ({ session, arguments: given, signal }) => alone(desk, signal, (signal) => {
    const { path, content: text, expect = "absent" } = given as typeof WRITE.static;
    assertDraft(path);
    const found = readFile(desk.work, "work", path);
    if ((found?.sha256 ?? "absent") !== expect) throw differs(path, found);
    return write(desk, { session, path, found, text, by: "ws_write", signal });
  }),
});

const editTool = (desk: WorkDesk): Tool => ({
  spec: { name: "ws_edit", description: "Changes parts of a text file in work/. Each `old` must be in the file exactly once, character by character. All edits refer to the file as it is now, and either all of them are made or none.", parameters: EDIT },
  run: ({ session, arguments: given, signal }) => alone(desk, signal, (signal) => {
    const { path, expect, edits, replace_all: all = false } = given as typeof EDIT.static;
    assertDraft(path);
    const found = readFile(desk.work, "work", path);
    if (found?.sha256 !== expect) throw differs(path, found);
    const text = textOf(found.bytes);
    if (text === undefined) throw new ToolDenied("path_forbidden", `${JSON.stringify(`work/${path}`)} is not UTF-8 text and cannot be edited.`);
    return write(desk, { session, path, found, text: edited(text, edits, all), by: "ws_edit", signal });
  }),
});

function edited(...[text, edits, all]: Parameters<typeof applyEdits>): string {
  try {
    return applyEdits(text, edits, all);
  } catch (error) {
    if (!(error instanceof EditError)) throw error;
    const which = `edits[${error.edit}]`;
    const why = {
      empty: `\`old\` of ${which} is empty or ends in the middle of a character.`,
      not_found: `\`old\` of ${which} is not in the file. Spaces, quotes and accents have to be exactly the same; read the file again.`,
      ambiguous: `\`old\` of ${which} is in the file ${error.count} times. Give more of the text around it, or set \`replace_all\`.`,
      overlap: `${which} changes a place that another edit changes, too. Make one edit out of the two.`,
      no_change: `${which} changes nothing.`,
    }[error.code];
    throw new ToolDenied("invalid_arguments", `Nothing was changed. ${why}`);
  }
}

export const fileTools = (desk: WorkDesk): Tool[] => [readTool(desk), writeTool(desk), editTool(desk)];
