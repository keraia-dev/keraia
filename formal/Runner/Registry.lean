-- SPDX-License-Identifier: AGPL-3.0-only
import Keraia.Model.Registry
import Runner.Fields

namespace Keraia.Runner
open Json Registry

def outcome (o : Outcome) (reinstated : Bool := false) : Json :=
  let (verdict, reason) := match o with | .pass => (t!"pass", none) | .fail why => (t!"fail", some why) | .inconclusive why => (t!"inconclusive", some why)
  object [(t!"verdict", some (.str verdict)), (t!"reason", reason.map .str), (t!"reinstated", if reinstated then some (.bool true) else none)]

def fit? (j : Json) : Option Fit := do
  [(t!"match", .matches), (t!"unconfirmed", .unconfirmed), (t!"authors", .authors), (t!"year", .year), (t!"title", .title), (t!"other", .other)].lookup (← text? j)

def earlier? (j : Json) : Option Earlier :=
  match j with
  | .str s => if s = t!"notAsked" then some .notAsked else if s = t!"open" then some .open else none
  | .bool fits => some (.answered fits)
  | j => return .silent (← text? (← field j t!"silent"))

def notice? (j : Json) : Option Notice := do
  let effect ← [(t!"retracted", Effect.retracted), (t!"withdrawn", .withdrawn), (t!"reinstated", .reinstated), (t!"concern", .concern), (t!"correction", .correction), (t!"none", .none), (t!"unknown", .unknown)].lookup (← text? (← field j t!"effect"))
  return { effect, date := ← text? (← field j t!"date") }

def record? (j : Json) : Option Record := do
  let flag (key : Text) := (field j key).bind bool?
  return {
    registry := ← text? (← field j t!"registry"), ids := ← listOf text? j t!"ids", forms := ← listOf text? j t!"forms", fit := ← fit? (← field j t!"fit"), samePeople := ← flag t!"samePeople", otherPeople := ← flag t!"otherPeople", reordered := ← flag t!"reordered"
    yearFar := ← flag t!"yearFar", years := ← listOf nat? j t!"years", venues := ← listOf text? j t!"venues", isPlace := ← flag t!"isPlace", titles := ← listOf text? j t!"titles", authors := ← listOf text? j t!"authors", preprint := ← flag t!"preprint"
    close := ← flag t!"close", similar := ← flag t!"similar", earlier := ← earlier? (← field j t!"earlier"), score := ← nat? (← field j t!"score"), sameButOne := ← flag t!"sameButOne", notices := ← listOf notice? j t!"notices" }

def lookup? (j : Json) : Option Lookup :=
  match j with
  | .str s => if s = t!"absent" then some .absent else if s = t!"open" then some .open else none
  | j => match field j t!"found" with
    | some r => return .found (← record? r)
    | none => return .silent (← text? (← field j t!"silent"))

def agency? (j : Json) : Option Agency :=
  match j with
  | .str s => [(t!"open", Agency.open), (t!"missing", .missing), (t!"crossref", .crossref), (t!"datacite", .datacite), (t!"another", .another)].lookup s
  | j => return .silent (← text? (← field j t!"silent"))

/-- The DOI that has taken the place of another one has no successor itself: nobody asks for one. -/
def doi? (j : Json) (successor : Json → Option Successor := fun | .null => some .none | _ => none) : Option DoiAnswers := do
  let at_ (key : Text) := (field j key).bind lookup?
  return {
    id := ← text? (← field j t!"id"), arxiv := ← bool? (← field j t!"arxiv"), agency := ← agency? (← field j t!"agency"), crossref := ← at_ t!"crossref", datacite := ← at_ t!"datacite"
    csl := ← at_ t!"csl", history := ← at_ t!"history", successor := ← successor (← field j t!"successor") }

def successor? : Json → Option Successor
  | .null => some .none
  | .str s => if s = t!"open" then some .open else none
  | j => return .moved (resolve (← doi? j))
def stated? (j : Json) : Option DoiAnswers := doi? j successor?

def journal? : Json → Option Journal
  | .str s => if s = t!"open" then some .open else none
  | .bool known => some (.answered known)
  | j => return .silent (← text? (← field j t!"silent"))

def answer? : Json → Option (Option Registry.Answer)
  | .null => some none
  | j => do
    let why (key : Text) := (field j key).bind fun | .null => some none | s => some <$> text? s
    return some { silence := ← why t!"silence", complete := ← bool? (← field j t!"complete"), unread := ← why t!"unread", records := ← (← list? (← field j t!"records")).mapM record? }

def titles? (j : Json) : Option TitleAnswers := do
  return { first := ← answer? (← field j t!"first"), second := ← answer? (← field j t!"second"), narrows := ← bool? (← field j t!"narrows"), halves := ← listOf answer? j t!"halves", clean := ← bool? (← field j t!"clean") }

def identityOp : Op := fun i => do
  let flag (key : Text) := (field i key).bind bool?
  return outcome (identify {
    dois := ← listOf stated? i t!"dois", links := ← listOf (fun j => do (← list? j).mapM stated?) i t!"links", mentions := ← listOf stated? i t!"mentions", hasTitle := ← flag t!"hasTitle", hasAuthors := ← flag t!"hasAuthors", indexed := ← flag t!"indexed"
    inDblp := ← flag t!"inDblp", dblp := ← titles? (← field i t!"dblp"), openalex := ← titles? (← field i t!"openalex"), crossref := ← titles? (← field i t!"crossref"), arxiv := ← titles? (← field i t!"arxiv"), isPreprint := ← flag t!"isPreprint", journal := ← optional journal? i t!"journal" })

def notices? : Json → Option Notices
  | .str s => if s = t!"absent" then some .absent else if s = t!"open" then some .open else none
  | j => match field j t!"found" with
    | some ns => return .found (← (← list? ns).mapM notice?)
    | none => return .silent (← text? (← field j t!"silent"))

def noticesOf : Lookup → Notices
  | .found r => .found r.notices | .absent => .absent | .silent why => .silent why | .open => .open

/-- `own` is everything the registries say about the identifier, as for D-ID. -/
def form? (venue : Text) (j : Json) : Option Form := do
  let own := resolve (← stated? (← field j t!"own"))
  return { own := noticesOf own, openalex := ← notices? (← field j t!"openalex"), merged := ← bool? (← field j t!"merged"), inPlace := own.record?.any (·.venues.contains venue), sameWork := ← bool? (← field j t!"sameWork") }

def retractionOp : Op := fun i => do
  let form := form? (← text? (← field i t!"venue"))
  let answers : RetractionAnswers := {
    named := ← optional form i t!"named", inJournal := ← bool? (← field i t!"inJournal"), others := ← listOf form i t!"others", further := ← listOf form i t!"further", byKey := ← optional notices? i t!"byKey", title := ← optional titles? i t!"title" }
  return outcome (deriveRetraction answers) (reversal answers)

def registryOps : List (Text × Op) := [(t!"registry.identity", identityOp), (t!"registry.retraction", retractionOp)]

end Keraia.Runner
