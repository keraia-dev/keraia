-- SPDX-License-Identifier: AGPL-3.0-only
import Keraia.Model.Claim
import Keraia.Model.Label
import Keraia.Model.Latex
import Runner.Fields

namespace Keraia.Runner
open Json

def anchor? (j : Json) : Option Anchor.Anchor :=
  match field j t!"exact" with
  | some part => return .exact (← text? part)
  | none => return .range (← text? (← field j t!"start")) (← text? (← field j t!"end"))

def misfit : Anchor.Reason → Json
  | .tooShort => .str t!"anchor_too_short"
  | .notFound => .str t!"anchor_not_found"
  | .ambiguous => .str t!"anchor_ambiguous"
  | .splitsWord => .str t!"anchor_splits_word"

def spanJson (s : Anchor.Span) : Json := .obj [(t!"start", .int s.start), (t!"end", .int s.stop)]

/-- `inside` lists the offsets at which a cut would split a word: the kernel's answer, not the model's. -/
def locateOp : Op := fun i => do
  let inside ← listOf nat? i t!"inside"
  return match Anchor.locate inside.contains (← text? (← field i t!"text")) (← anchor? (← field i t!"anchor")) with
    | .ok s => .obj [(t!"ok", .bool true), (t!"span", spanJson s)]
    | .error why => .obj [(t!"ok", .bool false), (t!"reason", misfit why)]

def table? (j : Json) : Option Latex.Table := do
  (← list? j).mapM fun
    | .arr [.str [c], .str piece] => some (c, piece)
    | _ => none

/-- Whether the table that ships satisfies the hypotheses of the theorems, and which rows do not. -/
def tableOp : Op := fun i => do
  let table ← table? (← field i t!"table")
  let bad := table.filter fun row => !Latex.closed row.2 || !Latex.bibOk [row]
  return .obj [(t!"ok", .bool (Latex.tableOk table && Latex.bibOk table)), (t!"bad", .arr (bad.map fun (c, piece) => .arr [.str [c], .str piece]))]

def escapeOp : Op := fun i => return ofText (Latex.escape (← table? (← field i t!"table")) (← bool? (← field i t!"wrap")) (← text? (← field i t!"text")))

/-! ## Histories and claims -/

def parent? (j : Json) : Option History.Parent := return { session := ← text? (← field j t!"session"), seq := ← nat? (← field j t!"seq") }

section
open Claim

def target? (j : Json) : Option Target :=
  match field j t!"fragment", field j t!"search" with
  | some id, _ => return .fragment (← text? id)
  | none, some id => return .search (← text? id)
  | none, none => some .other

def span? (j : Json) : Option Anchor.Span := return ⟨← nat? (← field j t!"start"), ← nat? (← field j t!"end")⟩

def marker? (j : Json) : Option Marker :=
  return { handle := ← text? (← field j t!"handle"), anchor := ← optional anchor? j t!"anchor", quotes := ← bool? (← field j t!"quotes") }

def line? (j : Json) : Option Line := return { markers := ← listOf marker? j t!"markers", traces := ← listOf text? j t!"traces" }

def evidence? (j : Json) : Option Evidence := return {
  fragment := ← text? (← field j t!"fragment"), anchor := ← optional anchor? j t!"anchor", quotes := ← bool? (← field j t!"quotes")
  span := ← optional span? j t!"span", quote := ← optional text? j t!"quote" }

def event? (j : Json) : Option Event := do
  let text (key : Text) := (field j key).bind text?
  match ← text t!"type" with
  | type =>
    if type = t!"branched" then return .branched (← parent? (← field j t!"parent"))
    if type = t!"started" then return .started (← optional parent? j t!"continues")
    if type = t!"issued" then return .issued (← text t!"handle") (← target? (← field j t!"target"))
    if type = t!"search" then return .search (← text t!"id") { registries := ← listOf text? j t!"registries", answered := ← listOf text? j t!"answered" }
    if type = t!"stored" then return .stored (← text t!"snapshot") (← text t!"source")
    if type = t!"extracted" then return .extracted (← text t!"snapshot") (← text t!"text")
    if type = t!"segmented" then return .segmented (← text t!"snapshot") (← text t!"text") (← listOf (fun row => return (← text? (← field row t!"id"), ← span? row)) j t!"table")
    if type = t!"claim" then return .claim (← line? j) (← listOf evidence? j t!"evidence") (← listOf text? j t!"searches")
    if type = t!"other" then return .other
    none

def entry? (j : Json) : Option Entry := return { session := ← optional text? j t!"session", event := ← event? j }

def historyOp : Op := fun i => do
  let known := sessions (← listOf entry? i t!"ledger")
  let viewer ← text? (← field i t!"viewer")
  return .arr ((← listOf (fun p => return { seq := ← nat? (← field p t!"seq"), session := ← optional text? p t!"session" }) i t!"places").map fun p => .bool (History.sees known viewer p))

def refusalJson (r : Refusal) : Json :=
  let (code, reason) := match r with
    | .unknownHandle => (t!"D-HANDLE", t!"unknown_handle")
    | .wrongKind => (t!"D-HANDLE", t!"wrong_handle_kind")
    | .notReadBefore => (t!"D-READ-ORDER", t!"not_read_before")
    | .webTrace => (t!"D-KIND", t!"web_trace")
    | .unansweredTrace => (t!"D-KIND", t!"missing_trace")
    | .inconsistent => (t!"ledger", t!"handle_reused")
  .arr [.str code, .str reason]

def anchorJson : Anchor.Anchor → Json
  | .exact part => .obj [(t!"exact", .str part)]
  | .range first last => .obj [(t!"start", .str first), (t!"end", .str last)]

def evidenceJson : Evidence × Option Unplaced → Json
  | (e, unplaced) =>
    let problem := fun | .noText => [.str t!"inconclusive", .str t!"text_unavailable"] | .cut => [.str t!"fail", .str t!"cut_sentence"] | .misfit why => [.str t!"fail", misfit why]
    object [(t!"fragment", some (.str e.fragment)), (t!"anchor", e.anchor.map anchorJson), (t!"quotes", some (.bool e.quotes)), (t!"span", e.span.map spanJson),
      (t!"quote", e.quote.map .str), (t!"problem", unplaced.map fun u => .arr (.str t!"D-ANCHOR" :: problem u))]

/-- `texts` holds the texts at hand by digest. -/
def texts? (i : Json) : Option (Text → Option Text) := do
  let texts ← listOf (fun row => return (← text? (← field row t!"text"), ← text? (← field row t!"is"))) i t!"texts"
  return fun digest => texts.lookup digest

/-- `inside` holds the offsets inside words by fragment. -/
def inside? (i : Json) : Option (Text → Nat → Bool) := do
  let inside ← listOf (fun row => return (← text? (← field row t!"fragment"), ← listOf nat? row t!"at")) i t!"inside"
  return fun id at_ => ((inside.lookup id).getD []).contains at_

/-- `whole` holds the places in fragments that are whole sentences, as far as a quotation of the case may stand there. -/
def whole? (i : Json) : Option (Text → Anchor.Span → Bool) := do
  let whole ← listOf (fun row => return (← text? (← field row t!"fragment"), ← span? row)) i t!"whole"
  return fun id s => whole.any fun (known, place) => known = id && place.start = s.start && place.stop = s.stop

def deriveOp : Op := fun i => do
  let ledger ← listOf entry? i t!"ledger"
  return match derive (← texts? i) (← inside? i) (← whole? i) ledger (← nat? (← field i t!"seq")) (← text? (← field i t!"viewer")) (← line? i) with
    | .error refusals => .obj [(t!"refused", .arr (refusals.map refusalJson))]
    | .ok d => .obj [(t!"evidence", .arr (d.evidence.map evidenceJson)), (t!"sources", .arr (d.evidence.map fun (e, _) => ((fragment? ledger e.fragment).map (.str ·.source)).getD .null)), (t!"traces", .arr (d.traces.map .str))]

/-- The entries that do not hold, and those that hold as far as this can be said without a text. A ledger is `checked` if the first list is empty. -/
def checkOp : Op := fun i => do
  let (texts, inside, whole, ledger) := (← texts? i, ← inside? i, ← whole? i, ← listOf entry? i t!"ledger")
  let holds := fun (e, seq) => entryHolds texts inside whole (ledger.take seq) seq e
  let positions (p : Entry × Nat → Bool) : Json := .arr ((ledger.zipIdx.filter p).map fun (_, seq) => .int seq)
  return .obj [(t!"wrong", positions (!holds ·)), (t!"open", positions fun (e, seq) => holds (e, seq) && isOpen texts (ledger.take seq) e)]
end

/-! ## Labels -/

section
open Label

def labels : List (Text × Label.Label) := [(t!"verified", .verified), (t!"rejected", .rejected), (t!"unverified", .unverified), (t!"accepted_unverified", .acceptedUnverified),
  (t!"authorial", .authorial), (t!"pending", .pending), (t!"none", .none)]
def kinds : List (Text × Kind) := [(t!"quote", .quote), (t!"paraphrase", .paraphrase), (t!"absence", .absence), (t!"inference", .inference), (t!"authorial", .authorial)]
def decisions : List (Text × Decision) := [(t!"sign", .sign), (t!"reject", .reject), (t!"accept_unverified", .acceptUnverified), (t!"retract", .retract)]
def accesses : List (Text × Access) := [(t!"full_text", .fullText), (t!"abstract", .abstract), (t!"metadata", .metadata)]

def outcome? (j : Json) : Option Label.Outcome := return {
  verdict := ← word? [(t!"pass", .pass), (t!"fail", .fail), (t!"inconclusive", .inconclusive)] (← field j t!"verdict"), reason := ← optional text? j t!"reason" }

def flag? (j : Json) (key : Text) : Option Bool := do bool? (← field j key)

def labelled (l : Labelled) : Json := object [
  (t!"label", (labels.find? (·.2 = l.label)).map (.str ·.1)), (t!"by", l.by_.map fun | .D => .str t!"D" | .M => .str t!"M" | .H => .str t!"H"), (t!"reason", l.reason.map .str),
  (t!"missing", if l.missing.isEmpty then none else some (.arr (l.missing.map .str)))]

/-- The result of every check that counts. -/
def outcomes? : Json → Option (List (Code × Label.Outcome))
  | .obj rows => rows.mapM fun (code, x) => return (code, ← outcome? x)
  | _ => none

def source? (j : Json) : Option Source := return {
  access := ← word? accesses (← field j t!"access"), web := ← flag? j t!"web", registry := ← flag? j t!"registry", checks := ← outcomes? (← field j t!"checks"), overrides := ← listOf text? j t!"overrides" }

def premise? (j : Json) : Option Premise := do
  let s ← text? j
  if s = t!"retracted" then return .retracted
  if s = t!"revised" then return .revised
  return .labelled (← labels.lookup s)

/-- The fields of `LabelInput`, with the same names. -/
def input? (j : Json) : Option Input := return {
  kind := ← word? kinds (← field j t!"kind"), retracted := ← flag? j t!"retracted", checks := ← outcomes? (← field j t!"checks"), sources := ← listOf source? j t!"sources"
  premises := ← listOf premise? j t!"premises", decision := ← optional (word? decisions) j t!"decision", audited := (← text? (← field j t!"auditor")) = t!"required"
  auditorVerdict := ← optional outcome? j t!"auditorVerdict", allowAbstract := ← flag? j t!"allowAbstract" }

def labelOp : Op := fun i => return labelled (label (← input? i))

def result? (j : Json) : Option Result := return {
  code := ← text? (← field j t!"code"), outcome := ← outcome? j, reinstated := ← flag? j t!"reinstated", oldGlossary := ← flag? j t!"oldGlossary", otherPolicy := ← flag? j t!"otherPolicy" }

def sourceRecord? (j : Json) : Option SourceRecord := return {
  access := ← word? accesses (← field j t!"access"), web := ← flag? j t!"web", registry := ← flag? j t!"registry", results := ← listOf result? j t!"results"
  overrides := ← listOf (fun o => return (← text? (← field o t!"code"), ← outcome? o)) j t!"overrides" }

def claim? (j : Json) : Option Claim := return {
  id := ← text? (← field j t!"id"), seq := ← nat? (← field j t!"seq"), premises := ← listOf text? j t!"premises"
  record := {
    kind := ← word? kinds (← field j t!"kind"), retracted := ← flag? j t!"retracted", results := ← listOf result? j t!"results", sources := ← listOf sourceRecord? j t!"sources"
    decision := ← optional (word? decisions) j t!"decision", against := ← optional text? j t!"against", audited := ← flag? j t!"audited", allowAbstract := ← flag? j t!"allowAbstract"
    answers := ← listOf (fun a => return { check := ← text? (← field a t!"check"), outcome := ← outcome? a, settled := ← flag? a t!"settled" }) j t!"answers" } }

/-- The labels of all claims of a document, in the order given. -/
def labelsOp : Op := fun i => do
  let claims ← listOf claim? i t!"claims"
  return .arr (claims.map fun c => labelled (labelOf claims c))
end

def documentOps : List (Text × Op) := [
  (t!"anchor.locate", locateOp), (t!"latex.table", tableOp), (t!"latex.escape", escapeOp), (t!"history.has", historyOp), (t!"claim.derive", deriveOp), (t!"ledger.check", checkOp),
  (t!"claim.label", labelOp), (t!"document.labels", labelsOp)]

end Keraia.Runner
