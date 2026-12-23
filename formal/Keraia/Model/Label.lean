-- SPDX-License-Identifier: AGPL-3.0-only
import Keraia.Model.Text

/-!
The label of a claim: `label` of `packages/kernel/src/document/label.ts`, which of several recorded results it
rests on (`EVENTS.md`, "Several results of one check"), and the recursion over premises of `labelClaims` in
`status.ts`. Checks and reasons are named as in `vocabulary.ts`.
-/

namespace Keraia.Label

inductive Verdict where | pass | fail | inconclusive
deriving DecidableEq

structure Outcome where
  verdict : Verdict
  reason : Option Text
deriving DecidableEq

abbrev Code := Text

inductive Kind where | quote | paraphrase | absence | inference | authorial
deriving DecidableEq

inductive Access where | fullText | abstract | metadata
deriving DecidableEq

/-- `none` is the state of a retracted claim, `pending` that of one whose results are not all there. -/
inductive Label where | verified | rejected | unverified | acceptedUnverified | authorial | pending | none
deriving DecidableEq

inductive Premise where
  | labelled (l : Label)
  | retracted
  /-- Its current version was recorded after the inference. -/
  | revised
deriving DecidableEq

inductive Decision where | sign | reject | acceptUnverified | retract
deriving DecidableEq

/-- Whose word a label is: the kernel's, a model's or a person's. -/
inductive By where | D | M | H
deriving DecidableEq

/-! ## Required checks -/

/-- Invariants: nobody can lift a failure of these. -/
def binding : List Code := [
  t!"D-HANDLE", t!"D-READ-ORDER", t!"D-ANCHOR", t!"D-QUOTE-LEN", t!"D-EVIDENCE-SECTION", t!"D-NUM", t!"D-LINT-CITE", t!"D-LINT-QUOTE", t!"D-GLYPH", t!"D-KIND", t!"D-MOVE"]

def required (kind : Kind) : List Code :=
  let text := [t!"D-KIND", t!"D-LINT-CITE", t!"D-LINT-QUOTE", t!"D-GLYPH"]
  let bound := [t!"D-HANDLE", t!"D-READ-ORDER", t!"D-NUM"]
  match kind with
  | .authorial => text ++ [t!"D-NUM-AUTHORIAL"]
  | .quote | .paraphrase => text ++ bound ++ [t!"D-ANCHOR", t!"D-QUOTE-LEN", t!"D-EVIDENCE-SECTION", t!"D-MOVE"]
  | .absence | .inference => text ++ bound

/-- One snapshot that the claim cites, with the checks of its source. -/
structure Source where
  access : Access
  web : Bool
  /-- The snapshot is the registry's own record of the work. -/
  registry : Bool
  checks : List (Code × Outcome)
  /-- Checks a person lifted for this version and this result. -/
  overrides : List Code

def requiredOfSource (web registry : Bool) : List Code :=
  if web then [t!"D-WEB-ID"] else if registry then [t!"D-ID", t!"D-RETRACT"] else [t!"D-ID", t!"D-RETRACT", t!"D-SNAPSHOT-ID"]

structure Input where
  kind : Kind
  retracted : Bool
  checks : List (Code × Outcome)
  sources : List Source
  premises : List Premise
  /-- The last decision about exactly this version. -/
  decision : Option Decision
  /-- Whether an auditor is configured, so that a verdict will come. -/
  audited : Bool
  auditorVerdict : Option Outcome
  allowAbstract : Bool

/-- The claim is not a part of the document any more, by its state or by the word of a person. -/
def Input.withdrawn (i : Input) : Bool := i.retracted || i.decision = some .retract

structure Labelled where
  label : Label
  by_ : Option By := none
  reason : Option Text := none
  missing : List Code := []

/-! ## The function -/

def Input.has (i : Input) (code : Code) (v : Verdict) : Option Outcome := (i.checks.lookup code).filter (·.verdict = v)

/-- Source checks that no person lifted. -/
def Source.standing (s : Source) : List Outcome := (s.checks.filter fun (code, _) => !s.overrides.contains code).map Prod.snd

def standing (i : Input) : List Outcome := i.sources.flatMap (·.standing)

def rejected (by_ : By) (reason : Option Text) : Labelled := { label := .rejected, by_ := some by_, reason }
def unverified (reason : Option Text := none) : Labelled := { label := .unverified, reason }
def verified (by_ : By) : Labelled := { label := .verified, by_ := some by_ }

/-- What rejects a claim whatever else is known: a failed invariant, a person, a failed source check, a premise that does not hold. -/
def refusal (i : Input) : Option Labelled :=
  match binding.findSome? (i.has · .fail) with
  | some o => some (rejected .D o.reason)
  | none =>
  if i.decision = some .reject then some (rejected .H none) else
  match (standing i).find? (·.verdict = .fail) with
  | some o => some (rejected .D o.reason)
  | none =>
  if i.kind ≠ .inference then none
  else if .labelled .rejected ∈ i.premises then some (rejected .D (some t!"premise_rejected"))
  else if .retracted ∈ i.premises then some (rejected .D (some t!"inactive_premise"))
  else if .revised ∈ i.premises then some (rejected .D (some t!"premise_revised"))
  else none

/-- Results that say neither yes nor no. -/
def undecided (i : Input) : List Outcome := binding.filterMap (i.has · .inconclusive) ++ (standing i).filter (·.verdict = .inconclusive)

/-- Results that are not there. -/
def missing (i : Input) : List Code :=
  (required i.kind).filter (fun code => (i.checks.lookup code).isNone)
  ++ i.sources.flatMap (fun s => (requiredOfSource s.web s.registry).filter fun code => (s.checks.lookup code).isNone)
  ++ (if i.kind = .inference ∧ (i.premises = [] ∨ .labelled .pending ∈ i.premises) then [t!"premise"] else [])
  ++ (if (i.kind = .quote ∨ i.kind = .paraphrase) ∧ i.sources = [] then [t!"D-ID"] else [])

/-- Why no reader of the source could have confirmed a paraphrase: there was no full text. -/
def poor (i : Input) : Option Text :=
  if i.sources.any (·.access = .metadata) then some t!"metadata_only"
  else if i.sources.any (·.access = .abstract) && !i.allowAbstract then some t!"abstract_only"
  else none

/-- What the claim would be if nothing were missing, and what this branch misses itself. -/
def branch (i : Input) : Labelled × List Code :=
  if i.kind = .authorial then ({ label := .authorial }, []) else
  match undecided i with
  | o :: _ => (unverified o.reason, [])
  | [] =>
    match i.kind with
    | .inference =>
      if i.premises.any (· ≠ .labelled .verified) then (unverified (some t!"premise_unverified"), [])
      else (if i.decision = some .sign then verified .H else unverified, [])
    | .paraphrase =>
      match poor i, i.auditorVerdict with
      | some why, _ => (unverified (some why), [])
      | none, verdict =>
        if i.decision = some .sign then (verified .H, []) else
        match verdict with
        | some ⟨.fail, reason⟩ => (rejected .M reason, [])
        | some ⟨.pass, _⟩ => (verified .M, [])
        | some ⟨.inconclusive, reason⟩ => (unverified reason, [])
        | none => (unverified, if i.audited then [t!"M-SUPPORT-AUDIT"] else [])
    | _ => (verified .D, [])

def label (i : Input) : Labelled :=
  if i.withdrawn then { label := .none } else
  match refusal i with
  | some r => r
  | none =>
    let (base, more) := branch i
    if base.label = .rejected then base
    else if missing i ++ more ≠ [] then { label := .pending, missing := missing i ++ more }
    else if base.label = .unverified ∧ i.decision = some .acceptUnverified then { label := .acceptedUnverified }
    else base

/-! ## Which of several results counts -/

/-- A recorded result. Checks are repeated, and the ledger keeps every result. -/
structure Result where
  code : Code
  outcome : Outcome
  /-- A pass of D-RETRACT that rests on a notice of reinstatement. -/
  reinstated : Bool := false
  /-- A person changed the glossary since. -/
  oldGlossary : Bool := false
  /-- It was recorded in a session that is bound to another policy. -/
  otherPolicy : Bool := false

/-- Checks that read the glossary, and those that read the policy. -/
def ofGlossary : List Code := [t!"D-NUM", t!"D-NUM-AUTHORIAL", t!"D-NUM-RUN"]
def ofPolicy : List Code := ofGlossary ++ [t!"D-QUOTE-LEN", t!"D-ACCESS"]

/-- It was computed from other inputs than there are now. -/
def Result.outdated (r : Result) : Bool := (r.oldGlossary && ofGlossary.contains r.code) || (r.otherPolicy && ofPolicy.contains r.code)

def retraction : Code := t!"D-RETRACT"

/-- The work was retracted or withdrawn, by the word of the agency that would know. -/
def Outcome.over (o : Outcome) : Bool := o.verdict = .fail && (o.reason = some t!"retracted" || o.reason = some t!"withdrawn")
def Result.reverses (r : Result) : Bool := r.outcome.verdict = .pass && r.reinstated

/-- The last result counts. But a retraction stays in force until a notice says that it was reversed: a registry that suddenly returns
an empty list does not undo it. -/
def next (known : Option Outcome) (r : Result) : Option Outcome :=
  if r.code = retraction && known.any (·.over) && !r.reverses && !r.outcome.over then known else some r.outcome

/-- The result of a check that counts, out of all results in the order of the ledger. An outdated one counts as missing. -/
def counting (results : List Result) (code : Code) : Option Outcome := (results.filter fun r => r.code = code && !r.outdated).foldl next none

def tally (codes : List Code) (results : List Result) : List (Code × Outcome) := codes.filterMap fun code => (counting results code).map (code, ·)

/-- A decision to lift a check answers one observed result. If a repeated check says something else, the person has to look again. -/
def lifted (checks decisions : List (Code × Outcome)) : List Code := (decisions.filter fun (code, seen) => checks.lookup code = some seen).map Prod.fst

/-- Reasons that say nothing about the claim: whoever was asked could not answer. -/
def Outcome.technical (o : Outcome) : Bool :=
  o.reason.any [t!"offline", t!"timeout", t!"worker_unavailable", t!"checker_error", t!"malformed_output", t!"provider_refusal", t!"provider_error", t!"model_mismatch"].contains

/-- What the auditor said about one version, each time it was asked. -/
structure Answer where
  /-- The ID of the check. -/
  check : Text
  outcome : Outcome
  /-- An audit by this auditor came to its end since. Until then nobody knows whether it notices altered claims. -/
  settled : Bool
deriving DecidableEq

/-- The first answer counts that is no technical failure. Otherwise one could ask until the answer pleases. A pass has to wait for the end
of the audit. Where no auditor is configured, nobody's answer counts. -/
def answerOf (audited : Bool) (answers : List Answer) : Option Answer :=
  ((answers.find? (!·.outcome.technical)).or answers.getLast?).filter fun a => audited && (a.outcome.verdict ≠ .pass || a.settled)

/-- A signature answers what the person saw. `against` is the verdict that it overrules, and it overrules no other one. -/
def inForce (decision : Option Decision) (against : Option Text) (answer : Option Answer) : Option Decision :=
  if decision = some .sign && answer.any fun a => a.outcome.verdict = .fail && against ≠ some a.check then none else decision

/-! ## What was recorded -/

/-- One snapshot that a claim cites, with every result about its source. -/
structure SourceRecord where
  access : Access
  web : Bool
  registry : Bool
  results : List Result
  /-- Decisions of people about this version to lift a check, each with the result that they saw. -/
  overrides : List (Code × Outcome)

/-- The checks that are looked at. That the file is this work need not be checked of a registry's own record, but if it was, the result counts. -/
def SourceRecord.codes (s : SourceRecord) : List Code := if s.web then [t!"D-WEB-ID"] else [t!"D-ID", t!"D-RETRACT", t!"D-SNAPSHOT-ID"]

/-- What counts of it. -/
def SourceRecord.source (s : SourceRecord) : Source :=
  let checks := tally s.codes s.results
  { access := s.access, web := s.web, registry := s.registry, checks, overrides := lifted checks s.overrides }

/-- Everything that was recorded about one version of a claim, each kind of thing in the order of the ledger. -/
structure Record where
  kind : Kind
  retracted : Bool
  results : List Result
  sources : List SourceRecord
  /-- The last decision about exactly this version. -/
  decision : Option Decision
  /-- The ID of the verdict that this decision overrules. -/
  against : Option Text
  audited : Bool
  answers : List Answer
  allowAbstract : Bool

/-- What counts of it. The states of the premises are not recorded but computed. -/
def Record.input (r : Record) : Input :=
  let answer := answerOf r.audited r.answers
  { kind := r.kind, retracted := r.retracted, checks := tally (binding ++ required r.kind) r.results, sources := r.sources.map (·.source), premises := [],
    decision := inForce r.decision r.against answer, audited := r.audited, auditorVerdict := answer.map (·.outcome), allowAbstract := r.allowAbstract }

def Record.withdrawn (r : Record) : Bool := r.retracted || r.decision = some .retract

/-! ## A document -/

/-- A claim of a document. `seq` is the position of its current version in the ledger. -/
structure Claim where
  id : Text
  seq : Nat
  record : Record
  premises : List Text

/-- Labels go backwards in the ledger: a premise that is not older than the claim is not looked into. -/
def labelOf (claims : List Claim) (c : Claim) : Labelled :=
  let state (id : Text) : Premise :=
    match claims.find? (fun p => p.id = id) with
    | none => .retracted
    | some p =>
      if p.record.withdrawn then .retracted
      else if _older : c.seq ≤ p.seq then .revised
      else .labelled (labelOf claims p).label
  label { c.record.input with premises := c.premises.map state }
termination_by c.seq
decreasing_by omega

/-! ### What the theorems speak about -/

/-- Everything a `verified` stands for. -/
structure Earned (r : Record) : Prop where
  active : r.withdrawn = false
  notRejected : r.decision ≠ some .reject
  statement : r.kind ≠ .authorial
  /-- Of every required check of the claim the result that counts is a pass. No decision of a person stands in for it. -/
  checks : ∀ code ∈ required r.kind, ∃ o, counting r.results code = some o ∧ o.verdict = .pass
  /-- So it is for every required check of each source, or a person saw this very result and lifted it. -/
  sources : ∀ s ∈ r.sources, ∀ code ∈ requiredOfSource s.web s.registry, ∃ o, counting s.results code = some o ∧ (o.verdict = .pass ∨ (code, o) ∈ s.overrides)
  evidence : r.kind = .quote ∨ r.kind = .paraphrase → r.sources ≠ []
  paraphrase : r.kind = .paraphrase →
    (∀ s ∈ r.sources, s.access = .fullText ∨ (s.access = .abstract ∧ r.allowAbstract = true)) ∧
    (r.decision = some .sign ∨ r.audited = true ∧ ∃ before a later, r.answers = before ++ a :: later ∧ (∀ x ∈ before, x.outcome.technical = true) ∧ a.outcome.verdict = .pass ∧ a.settled = true)

/-- A verified claim whose reasons end somewhere: at claims that rest on sources or searches and not on other claims. -/
inductive Founded (claims : List Claim) : Claim → Prop
  | direct {c : Claim} : c.record.kind ≠ .inference → Earned c.record → Founded claims c
  | inferred {c : Claim} (premise : Text → Claim) : c.record.kind = .inference → c.record.decision = some .sign → c.premises ≠ [] →
      (∀ code ∈ required .inference, ∃ o, counting c.record.results code = some o ∧ o.verdict = .pass) →
      (∀ id ∈ c.premises, claims.find? (·.id = id) = some (premise id) ∧ (premise id).seq < c.seq ∧ (premise id).record.withdrawn = false) →
      (∀ id ∈ c.premises, Founded claims (premise id)) → Founded claims c

end Keraia.Label
