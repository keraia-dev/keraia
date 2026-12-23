// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { DecimalString, Handle, Probability, SourceId, Timestamp, Ulid, check } from "../src/index.ts";

const accepts = (schema: Parameters<typeof check>[0], good: unknown[], bad: unknown[]) => {
  for (const value of good) assert.ok(check(schema, value).ok, `should accept ${JSON.stringify(value)}`);
  for (const value of bad) assert.ok(!check(schema, value).ok, `should reject ${JSON.stringify(value)}`);
};

describe("identifier patterns", () => {
  test("ulid", () => accepts(Ulid, ["01JE0000000000000000000000", "7ZZZZZZZZZZZZZZZZZZZZZZZZZ"], ["01je0000000000000000000000", "8ZZZZZZZZZZZZZZZZZZZZZZZZZ", "01JE000000000000000000000I", "", 1]));

  test("handle", () => accepts(Handle, ["s:7hq2w", "e:k3f9m", "q:00000", "c:zzzzz"], ["e:k3f9", "e:k3f9mm", "x:k3f9m", "e:K3F9M", "e:k3f9i", "e:k3f9l", "e:k3f9o", "e:k3f9u", "e:k3f9m\n"]));

  test("source ids name a work, never one version of it", () => accepts(
    SourceId,
    ["doi:10.18653/v1/2020.emnlp-main.550", "arxiv:2004.04906", "arxiv:math/0309136", "arxiv:cond-mat/9709238", "openalex:W2741809807", "dblp:conf/emnlp/KarpukhinOMLWEC20", "acl:2023.acl-long.1", "acl:P19-1001", `file:sha256:${"0".repeat(64)}`, "url:https://example.org/a?b=c"],
    ["doi:10.18653/V1/ABC", "10.18653/v1", "arxiv:2004.04906v3", "arXiv:2004.04906", "openalex:2741809807", "url:ftp://example.org", "url:https://example.org/a b", "work/draft.md", ""],
  ));

  test("decimal strings have one spelling and probabilities stay within 0..1", () => {
    accepts(DecimalString, ["0", "0.65", "12.5", "-3.0"], [".5", "01", "1.", "1e3", "", 0.5, "-0x1"]);
    accepts(Probability, ["0", "0.0000", "0.8612", "1", "1.000"], ["1.01", "-0.1", "2", "0,5"]);
  });

  test("timestamps are UTC with milliseconds", () => accepts(Timestamp, ["2026-12-03T10:15:02.113Z"], ["2026-12-03T10:15:02Z", "2026-12-03T10:15:02.113+00:00", "2026-13-03T10:15:02.113Z", "2026-12-03"]));
});
