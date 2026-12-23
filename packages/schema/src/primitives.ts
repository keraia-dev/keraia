// SPDX-License-Identifier: AGPL-3.0-only

import { type Static, type TObject, type TProperties, type TSchema, Type } from "@sinclair/typebox";

/** Every object in the contract is closed: an unknown key is an error, never ignored. */
export const Strict = <T extends TProperties>(properties: T): TObject<T> => Type.Object(properties, { additionalProperties: false });

/** A closed set of string values. Emitted as `anyOf` of constants, so the inferred type is the union. */
export const OneOf = <const T extends string>(...values: T[]) => Type.Union(values.map((value) => Type.Literal(value))) as unknown as TSchema & { static: T };

/** A map whose keys all match `key`. TypeBox leaves other keys open unless told otherwise. */
export const Dict = <T extends TSchema>(key: string, value: T) => Type.Record(Type.String({ pattern: key }), value, { additionalProperties: false });

/** Events are hashed over JCS, where floats are the most fragile part, so numbers are integers only. */
export const Count = Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER });
export type Count = Static<typeof Count>;

export const Text = Type.String({ minLength: 1 });

export const Ulid = Type.String({ pattern: "^[0-7][0-9A-HJKMNP-TV-Z]{25}$" });
export type Ulid = Static<typeof Ulid>;

export const Sha256 = Type.Unsafe<`sha256:${string}`>(Type.String({ pattern: "^sha256:[0-9a-f]{64}$" }));
export type Sha256 = Static<typeof Sha256>;

/**
 * Random, and assigned by the kernel. It is public even where the document is confidential,
 * so it is neither the slug nor a ULID, which would tell when the work began.
 */
export const DocumentId = Type.String({ pattern: "^[0-9a-f]{32}$" });
export type DocumentId = Static<typeof DocumentId>;

/** `s:` source or candidate, `e:` fragment, `q:` search trace, `c:` claim. */
export const HandlePrefix = OneOf("s", "e", "q", "c");
export type HandlePrefix = Static<typeof HandlePrefix>;
export const Handle = Type.Unsafe<`${HandlePrefix}:${string}`>(Type.String({ pattern: "^[seqc]:[0-9a-hjkmnp-tv-z]{5}$" }));
export type Handle = Static<typeof Handle>;

export const Timestamp = Type.String({ pattern: "^\\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\\d|3[01])T([01]\\d|2[0-3]):[0-5]\\d:[0-5]\\d\\.\\d{3}Z$" });
export type Timestamp = Static<typeof Timestamp>;

export const DecimalString = Type.String({ pattern: "^-?(0|[1-9]\\d*)(\\.\\d+)?$" });
export type DecimalString = Static<typeof DecimalString>;
export const Probability = Type.String({ pattern: "^(0(\\.\\d+)?|1(\\.0+)?)$" });
export type Probability = Static<typeof Probability>;

/** Versioned algorithm name, for example `D-NUM@1`. */
export const AlgorithmId = Type.String({ pattern: "^[A-Za-z][A-Za-z0-9._-]*@[1-9]\\d*$" });
export type AlgorithmId = Static<typeof AlgorithmId>;

/** Documents and sections are addressed by slugs, which also name directories and files in `out/`. */
export const Slug = Type.String({ pattern: "^[a-z0-9]+(-[a-z0-9]+)*$", maxLength: 80 });
export type Slug = Static<typeof Slug>;

/**
 * Canonical ID of a work. DOIs are lower case and arXiv IDs carry no version:
 * which version was actually read is recorded by the snapshot (`readAs`).
 */
export const SourceId = Type.String({
  pattern: "^(doi:10\\.[0-9]{4,9}/[^\\sA-Z]+"
    + "|arxiv:([0-9]{4}\\.[0-9]{4,5}|[a-z-]+(\\.[A-Z]{2})?/[0-9]{7})"
    + "|openalex:W[0-9]+|dblp:[^\\s]+|acl:[A-Za-z0-9.-]+|s2:[0-9a-f]{40}"
    + "|file:sha256:[0-9a-f]{64}|url:https?://[^\\s]+)$",
});
export type SourceId = Static<typeof SourceId>;

/** What exactly was read: `arxiv:…vN`, `doi:…`, `file:sha256:…` or `url:<finalUrl>@<fetchedAt>`. */
export const ReadAs = Type.String({ pattern: "^(arxiv|doi|openalex|dblp|acl|file|url):[^\\s]+$" });
export type ReadAs = Static<typeof ReadAs>;

/**
 * Registry names are open (adapters add them), but their spelling is not.
 * Web search providers are written `web:<provider>`.
 */
export const RegistryName = Type.String({ pattern: "^(web:)?[a-z0-9][a-z0-9_.-]*$" });
export type RegistryName = Static<typeof RegistryName>;

/** `colleague`: another model that the generator asks. What it says is never evidence, and it writes nothing. */
export const Role = OneOf("generator", "colleague", "extractor", "checker", "auditor");
export type Role = Static<typeof Role>;

/** For models, `model` and `family` are the ones the provider's response named, not the configured ones. */
export const Actor = Type.Union([
  Strict({ kind: Type.Literal("kernel"), version: Text }),
  Strict({ kind: Type.Literal("model"), role: Role, provider: Text, model: Text, family: Text }),
  Strict({ kind: Type.Literal("human"), username: Text, display: Type.Optional(Text) }),
  Strict({ kind: Type.Literal("tool"), name: Text, version: Text }),
]);
export type Actor = Static<typeof Actor>;

/**
 * Classes whose content can be short and secret. Whoever has only the hash of "yes, delete it" finds the
 * text by trying, so these blobs begin with a random salt that is part of the hash (EVENTS.md, "Blobs").
 */
export const SALTED_CLASSES = ["chat", "work", "model_traffic"] as const;
export type SaltedClass = (typeof SALTED_CLASSES)[number];

/**
 * Export decides what enters a bundle by the class of a blob, so every reference carries one.
 * Classes that can contain source text must also name the sources: without them
 * nobody could decide whether the blob may be redistributed.
 */
export const BlobRef = Type.Union([
  Strict({ sha256: Sha256, class: OneOf("public", "chat", "work") }),
  Strict({ sha256: Sha256, class: Type.Literal("source_text"), sources: Type.Array(SourceId, { minItems: 1 }) }),
  Strict({ sha256: Sha256, class: Type.Literal("model_traffic"), sources: Type.Array(SourceId) }),
]);
export type BlobRef = Static<typeof BlobRef>;
export type BlobClass = BlobRef["class"];
/** A blob reference without the hash: what the writer has to say about the bytes. */
export type BlobLabel = BlobRef extends infer R ? (R extends BlobRef ? Omit<R, "sha256"> : never) : never;

export const LedgerPosition = Strict({ seq: Count, hash: Sha256 });
export type LedgerPosition = Static<typeof LedgerPosition>;
