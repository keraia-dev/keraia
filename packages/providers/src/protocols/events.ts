// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The data of every whole event of a stream of server-sent events, for a protocol without an SDK. An event counts with the
 * empty line that ends it: what stands after the last of them was cut off.
 */
export async function* eventData(body: AsyncIterable<Uint8Array>): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  let line = "";
  let data: string[] = [];
  let afterReturn = false;
  for await (const bytes of body) {
    let text = decoder.decode(bytes, { stream: true });
    // CR and LF are one end of a line, also when they arrive apart.
    if (afterReturn && text.startsWith("\n")) text = text.slice(1);
    else if (text === "") continue;
    afterReturn = text.endsWith("\r");
    const [first = "", ...others] = text.split(/\r\n|\n|\r/);
    line += first;
    for (const next of others) {
      if (line === "") {
        if (data.length > 0) yield data.join("\n");
        data = [];
      } else if (line === "data" || line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
      line = next;
    }
  }
}
