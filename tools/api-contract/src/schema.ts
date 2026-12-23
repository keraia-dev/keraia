// SPDX-License-Identifier: AGPL-3.0-only

// The contract against packages/schema, which is authoritative for the ledger: vocabularies, patterns, event types,
// and for each event view which fields it shows, leaves out, adds or replaces.

import * as ledger from "../../../packages/schema/src/index.ts";
import { Report, refName, schemas, viewSchema, viewTypes } from "./contract.ts";

const exported = ledger as unknown as Record<string, any>;
const EVENTS = ledger.EVENTS as Record<string, any>;
/** Only in the separate ledger of a bibliography check, never on the stream. */
const NOT_ON_STREAM = new Set(["bibliography.recorded"]);

/** The strings a schema allows, or null if it is no closed list. */
function values(schema: any): string[] | null {
  if (schema?.const !== undefined) return typeof schema.const === "string" ? [schema.const] : null;
  if (schema?.enum) return schema.enum;
  const members = schema?.anyOf?.map(values) ?? [];
  return members.length > 0 && members.every(Boolean) ? members.flat() : null;
}
const variants = (type: string): any[] => EVENTS[type].anyOf ?? [EVENTS[type]];
function fieldValues(type: string, field: string): string[] | null {
  const found = variants(type).map((v) => v.properties[field]).filter(Boolean).map(values);
  return found.length > 0 && found.every(Boolean) ? [...new Set(found.flat() as string[])] : null;
}
const same = (a: Iterable<string>, b: Iterable<string>): boolean => JSON.stringify([...new Set(a)].sort()) === JSON.stringify([...new Set(b)].sort());
const compare = (mine: string[] | undefined, theirs: string[] | null): string | null =>
  mine && theirs && same(mine, theirs) ? null : `has ${mine?.filter((x) => !theirs?.includes(x)).join(", ") || "nothing"} too much and lacks ${theirs?.filter((x) => !mine?.includes(x)).join(", ") || "nothing"}`;

/** Follows `x-keraia-schema`: the name of an export, or `EVENTS['type']` with an optional `.field`. */
function annotated(report: Report, name: string, schema: any): void {
  const source: string | undefined = schema?.["x-keraia-schema"];
  if (source) {
    const event = source.match(/^EVENTS\['([a-z_.]+)'\](?:\.(\w+))?$/);
    if (event?.[2]) report.test(name, compare(schema.enum, fieldValues(event[1]!, event[2])));
    else if (!event) {
      const theirs = exported[source];
      report.test(name, theirs === undefined && `${source} is not exported by packages/schema`);
      if (theirs && schema.enum) report.test(name, compare(schema.enum, values(theirs)));
      if (theirs && schema.pattern) report.test(name, schema.pattern !== theirs.pattern && `pattern differs from ${source}`);
      // What the API calls `plan` is the `id` of a Plan. More fields than in the ledger are allowed.
      const absent = Object.keys(theirs?.properties ?? {}).filter((field) => field !== "id" && schema.properties && !(field in schema.properties));
      report.test(name, absent.length > 0 && `lacks ${absent.join(", ")}`);
    }
  }
  for (const [key, child] of Object.entries(schema ?? {})) if (child !== null && typeof child === "object") annotated(report, Array.isArray(schema) ? name : `${name}.${key}`, child);
}

function eventView(report: Report, type: string): void {
  const { properties = {}, required = [], "x-keraia-omits": omits = [], "x-keraia-adds": adds = [] } = viewSchema(type);
  const all = variants(type);
  const theirs = new Set(all.flatMap((v) => Object.keys(v.properties)));
  const always = (field: string) => all.every((v) => v.required?.includes(field));
  for (const field of Object.keys(properties)) {
    if (adds.includes(field)) continue;
    report.test(`${type}.${field}`, !theirs.has(field) && "is neither in the ledger nor marked as added");
    if (!theirs.has(field)) continue;
    report.test(`${type}.${field}`, required.includes(field) !== always(field) && "is required in one of the two and optional in the other");
    const closed = fieldValues(type, field);
    const mine = properties[field].enum ?? schemas[refName(properties[field]) ?? ""]?.enum;
    if (closed && closed.length > 1) report.test(`${type}.${field}`, compare(mine, closed));
  }
  for (const field of adds) report.test(`${type}.${field}`, !(field in properties) && "is marked as added and missing");
  for (const field of omits) report.test(`${type}.${field}`, !theirs.has(field) && "is marked as left out and does not exist");
  for (const field of theirs) report.test(`${type}.${field}`, !(field in properties) && !omits.includes(field) && "is neither shown nor marked as left out");
}

export function checkSchema(report: Report): void {
  const types = (ledger.EVENT_TYPES as string[]).filter((type) => !NOT_ON_STREAM.has(type));
  report.test("event types", compare(viewTypes, types));
  for (const type of viewTypes.filter((type) => types.includes(type))) eventView(report, type);
  for (const [name, schema] of Object.entries(schemas)) annotated(report, name, schema);

  // Vocabularies the contract extends or takes a part of.
  const claim = exported.Claim.properties;
  const list = (name: string, mine: string[], theirs: string[] | null, extra: string[] = []) => report.test(name, compare(mine, theirs && [...theirs, ...extra]));
  list("ClaimLabel", schemas.ClaimLabel.enum, values(exported.Label), ["pending"]);
  list("ClaimLifecycle", schemas.ClaimLifecycle.enum, values(claim.state));
  list("DecisionView.decision", schemas.DecisionView.properties.decision.enum, values(exported.HumanDecision));
  list("EvidenceView.relation", schemas.EvidenceView.properties.relation.enum, values(exported.Evidence.properties.relation));
  list("Escalation.kind", schemas.Escalation.properties.kind.enum, fieldValues("escalation.raised", "kind"));
  list("ServiceMessage.origin", [...schemas.ServiceMessage.properties.origin.enum, "user"], fieldValues("input.received", "origin"));
  list("AuditSummary.trigger", schemas.AuditSummary.properties.trigger.enum, fieldValues("audit.started", "trigger"));
  list("Bundle.profile", schemas.Bundle.properties.profile.enum, fieldValues("bundle.exported", "profile"));
  list("IntegrityState.state", schemas.IntegrityState.properties.state.enum, values(exported.Source.properties.integrity.properties.state));
  // An address of one's own can speak every protocol that is neither the client of a vendor nor a test.
  const models: any = Object.values(exported.RecordedConfig.properties.models.patternProperties)[0];
  const address = schemas.RoleChoice.oneOf.find((one: any) => one.title === "AddressChoice");
  list("AddressChoice.provider", address.properties.provider.enum, values(models.properties.provider)?.filter((one: string) => !one.endsWith("-cli") && one !== "faux") ?? null);
  list("SourceLine.readVersion", schemas.SourceLine.properties.readVersion.enum, values(exported.Snapshot.properties.readVersion));
}
