-- SPDX-License-Identifier: AGPL-3.0-only
import Keraia.Proof.Anchor
import Keraia.Proof.Claim
import Keraia.Proof.History
import Keraia.Proof.Json
import Keraia.Proof.Label
import Keraia.Proof.Latex
import Keraia.Proof.Ledger
import Keraia.Proof.Registry

/-!
What is proved. The statements are spelled out here and the proofs are elsewhere, so a reader needs
this file and `Keraia/Model`, and nothing in `Keraia/Proof`; `Check.lean` makes sure of that. Every group
has theorems saying that good input is accepted: a checker that refuses everything would satisfy the others.

These are theorems about the model. That the kernel behaves like the model is tested, not proved.
-/

namespace Keraia.Theorems

deriving instance DecidableEq for Except

/-! ## T1. Tampering with the ledger is detected, or it exhibits a collision of the hash function

`H` stands for SHA-256 and may be any function. `Collision H xs ys` says that two different strings,
both hashed when these two ledgers are read, have the same hash. -/

section
open Json Ledger

/-- Different values have different canonical texts, so a hash of the text speaks of the value. -/
theorem T1_encoding_injective {a b : Json} (h : a.encode = b.encode) : a = b := encode_injective h

/-- Two ledgers with the same head say the same at every position: `Same` covers the type and the document
of a line, and its event. Where one of them has a stub and the other the event, the stub names the digest of that event. -/
theorem T1_tamper_evident {H : Hash} {schema : Json → Bool} {a b : ByteArray} {xs ys : List Item} (ra : read H schema a = some xs) (rb : read H schema b = some ys)
    (h : head xs = head ys) : Collision H xs ys ∨ (xs.length = ys.length ∧ ∀ (i : Nat) x y, xs[i]? = some x → ys[i]? = some y → Same H x y) := tamper_evident ra rb h

/-- If the same lines are redacted, the files are equal byte by byte. -/
theorem T1_same_file {H : Hash} {schema : Json → Bool} {a b : ByteArray} {xs ys : List Item} (ra : read H schema a = some xs) (rb : read H schema b = some ys)
    (h : head xs = head ys) (stubs : xs.map Item.isStub = ys.map Item.isStub) : Collision H xs ys ∨ a = b := same_file ra rb h stubs

/-- A command is there as a whole. Every one of its positions is in the ledger, and whatever stands there and is not redacted belongs to it, under its number. -/
theorem T1_commands_are_whole {H : Hash} {schema : Json → Bool} {file : ByteArray} {xs : List Item} (r : read H schema file = some xs) {i : Nat} {x : Item} {e : Event} {c : Command}
    (hx : xs[i]? = some x) (visible : x.content = .event e) (hc : e.command = some c) :
    c.index < c.count ∧ c.index ≤ i ∧ i - c.index + c.count ≤ xs.length ∧
    ∀ k < c.count, ∀ y f, xs[i - c.index + k]? = some y → y.content = .event f → f.command = some { c with index := k } := commands_whole r hx visible hc

/-- Good input: what the kernel writes is read back, if every command is written as a whole. -/
theorem T1_good_ledger_accepted (H : Hash) (schema : Json → Bool) (es : List Draft) (some_ : es ≠ []) (short : es.length ≤ maxSafe) (canonical : ∀ e ∈ es, e.event.json.canonical = true)
    (valid : ∀ x ∈ sealAll H 0 (genesis H) es, schema x.json = true) (commands : whole (sealAll H 0 (genesis H) es) = true) :
    read H schema (write (sealAll H 0 (genesis H) es)) = some (sealAll H 0 (genesis H) es) := honest_accepted H schema es some_ short canonical valid commands

/-- Good input: any lines may be redacted afterwards, parts of a command included, and the head stays the same. -/
theorem T1_good_ledger_redacted {H : Hash} {schema stubs : Json → Bool} {file : ByteArray} {xs : List Item} (hidden : Item → Bool) (r : read H schema file = some xs)
    (valid : ∀ x ∈ redactWhere H hidden xs, stubs x.json = true) :
    read H stubs (write (redactWhere H hidden xs)) = some (redactWhere H hidden xs) ∧ head (redactWhere H hidden xs) = head xs := redacted_accepted hidden r valid

/-- An event of the project, and two events of a document that one command wrote. -/
def drafts : List Draft :=
  let event (command : Option Command) : Event := { actor := .str t!"kernel", command, data := .obj [(t!"n", .int 1)], id := .str t!"1", session := none, ts := .str t!"2026" }
  let command (index : Nat) : Command := { key := t!"k", fingerprint := t!"f", index, count := 2 }
  [⟨t!"project.initialized", none, event none⟩, ⟨t!"plan.recorded", some t!"d", event (some (command 0))⟩, ⟨t!"plan.confirmed", some t!"d", event (some (command 1))⟩]

/-- The conditions of `T1_good_ledger_accepted` can be met, with any hash function. -/
theorem T1_good_example (H : Hash) : read H (fun _ => true) (write (sealAll H 0 (genesis H) drafts)) = some (sealAll H 0 (genesis H) drafts) :=
  honest_accepted H _ drafts (by decide) (by decide) (by decide) (by simp) rfl

/-- If a command lost its last event, the ledger is refused, although every line of it is valid. -/
theorem T1_torn_command_refused : whole (sealAll (fun _ => []) 0 [] (drafts.take 2)) = false := by decide
end

/-! ## T2. Identity and retraction of a reference -/

section
open Registry

/-- "Verified" has a witness: a registry returned a record that agrees with the entry, or that of an article whose preprint on arXiv has the title and the
people of the entry, and a link says that the two are one work. -/
theorem T2_pass_has_witness {e : Entry} (h : identify e = .pass) : ∃ r, (r.agrees ∨ e.renamed r) ∧ e.has r := pass_has_witness h

/-- And so has every identifier of the entry: its own registry has a record of it. That record is the work, or that of the volume in which the entry places
the work. Or it is a form of the work that the entry has under another identifier, because a registry links the two, or they have one title and the same
authors. Or it differs in a field, not in the work: then another registry has the work as the entry describes it, and not as one that is registered apart. If
its title is only similar, that record has to be linked to it, or the title is that of its preprint on arXiv. -/
theorem T2_pass_every_identifier {e : Entry} (h : identify e = .pass) : ∀ d ∈ e.identifiers, ∃ r, resolve d = .found r ∧
    (r.agrees ∨ r.isVolume = true ∨ (∃ d' ∈ e.identifiers, ∃ r', resolve d' = .found r' ∧ r'.agrees ∧ (linked r' r = true ∨ oneWork r' r = true)) ∨
      (r.fit ≠ .other ∧ sibling (hits e.titles.records) r = false ∧ ((∃ t ∈ e.everybody, ∃ r', t.has r' ∧ r'.fit = .matches ∧ (r.close = true → linked r' r = true)) ∨ e.renamed r))) := pass_every_identifier h

/-- An entry without a title says too little to compare a record with. So the records under its identifiers have to show themselves that they are those of one
work: any two of them are tied to one and the same record of the entry, by a link or by the title. -/
theorem T2_untitled_is_one_work {e : Entry} (h : identify e = .pass) (untitled : e.hasTitle = false) {d d' : DoiAnswers} (hd : d ∈ e.identifiers) (hd' : d' ∈ e.identifiers)
    {r r' : Record} (found : resolve d = .found r) (fit : r.fit = .matches) (found' : resolve d' = .found r') (fit' : r'.fit = .matches) :
    ∃ d₀ ∈ e.identifiers, ∃ first, resolve d₀ = .found first ∧ r.tied first ∧ r'.tied first := untitled_is_one_work h untitled hd hd' found fit found' fit'

/-- If only the title says which work it is, a copy in a repository, which only OpenAlex has, is not enough while somebody who would know the article is
silent, or sent only a part of his list: he might know that it was retracted. A preprint on arXiv is enough, also if only its first version fits,
or if it only shows that an article is cited under its first title. -/
theorem T2_copy_needs_answers {e : Entry} (h : identify e = .pass) (volumes : ∀ d ∈ e.identifiers, ∃ r, resolve d = .found r ∧ r.isVolume = true) :
    (∃ r, e.has r ∧ ((r.fit = .matches ∧ r.isCopy = false) ∨ r.earlier = .answered true ∨ e.renamed r)) ∨ ∀ t ∈ e.judges, t.answered := copy_needs_answers h volumes

/-- "Wrong" has a reason. Either an identifier is one that its authority does not know, and no registry has a record under it. Or its record does not
fit, now or in its first version, and is clearly another work, or the other registries have answered in full and do not know the work either. Or no
identifier says anything about the work itself, and no registry has it, although these registries together would know it and have the journal, or one of
them has the work itself with another year or other authors. -/
theorem T2_fail_has_evidence {e : Entry} {why : Reason} (h : identify e = .fail why) :
    (∃ d ∈ e.identifiers, d.missing ∧ ∀ r ∈ e.titles.records, d.id ∉ r.ids) ∨
    (∃ d ∈ e.identifiers, ∃ r, resolve d = .found r ∧ r.fit ≠ .matches ∧ r.isVolume = false ∧ r.earlier ≠ .answered true ∧ (e.another r ∨ ∀ t ∈ e.witnesses, t.saysNo)) ∨
    ((∀ d ∈ e.identifiers, ∃ r, resolve d = .found r ∧ r.isVolume = true) ∧ (e.covered ∨ ∃ r, r.sameButOne = true ∧ r.fit ≠ .matches ∧ e.has r) ∧ ∀ t ∈ e.judges, t.saysNo) :=
  fail_has_evidence h

/-- Whoever is told that the authors are wrong has other people in the entry than a registry, or DBLP and another registry have them in another order, and both
in the same. One list is not enough: publishers mix them up, too. -/
theorem T2_order_takes_two {e : Entry} (h : identify e = .fail t!"author_mismatch") : (∃ r, e.has r ∧ r.fit = .authors ∧ r.reordered = false) ∨ e.orderAgreed := order_takes_two h

/-- "There is no such work" takes more: the registries index such works and have the journal, everybody who would know the work answered in full, also when
asked for each half of the title, and all that they sent are clearly other works. -/
theorem T2_not_found_was_looked_for {e : Entry} (h : identify e = .fail t!"not_found") : e.covered ∧
    ∀ t ∈ e.judges, (∃ a, (t.first = some a ∨ t.second = some a) ∧ a.nothingLike) ∧ ∀ half ∈ t.halves, ∃ a, half = some a ∧ a.nothingLike := not_found_was_looked_for h

/-- An outage is never a verdict on the work. -/
theorem T2_outage_inconclusive {e : Entry} (h : e.outage) : ∃ why, identify e = .inconclusive why := outage_is_inconclusive h

/-- A retraction in force, among the notices that the agency of the cited form holds, fails the work. Silence of OpenAlex changes nothing. -/
theorem T2_known_retraction_fails {a : RetractionAnswers} {c : Form} (cited : a.cited = some c) (asked : a.unfinished = false)
    {n : Notice} (hn : n ∈ standing c.own.list) (over : ends n = true) : ∃ why, deriveRetraction a = .fail why := known_retraction_fails cited asked hn over

/-- The other way round, a failed check names a retraction in force that this agency holds. A notice on another form of the work, or
in OpenAlex alone, never fails it. -/
theorem T2_retraction_has_notice {a : RetractionAnswers} {why : Reason} (h : deriveRetraction a = .fail why) :
    ∃ c, a.cited = some c ∧ ∃ n ∈ standing c.own.list, ends n = true := retraction_fail_has_notice h

/-- A pass that ends an earlier retraction rests on a notice of the same agency that says so. That a retraction is gone from the answer is not enough. -/
theorem T2_reversal_has_notice {a : RetractionAnswers} (h : reversal a = true) :
    deriveRetraction a = .pass ∧ ∃ c, a.cited = some c ∧ ∃ n ∈ c.own.list, n.effect = .reinstated := reversal_has_notice h

/-- "Not retracted" takes an answer from everybody who is `needed`, and none of them knows a retraction in force of the cited form. These are its agency
and OpenAlex. If an entry names a journal but only the identifier of a preprint, and no article was found, they are also all who could know the article.
Where nothing but the title leads to a record, the search for it takes an answer without any gap: what is missing might be the work that was retracted. -/
theorem T2_clean_needs_answers {a : RetractionAnswers} (h : deriveRetraction a = .pass) : (∀ n ∈ a.needed, n.answered) ∧
    ((∃ c, a.cited = some c ∧ (∀ n ∈ standing c.own.list, ends n = false) ∧ (c.merged = false → ∀ n ∈ c.openalex.list, ends n = false)) ∨
    (a.cited = none ∧ (∃ notices, a.known notices ∧ ∀ n ∈ notices, ends n = false) ∧
      ((∀ o ∈ a.others, o.openalex.found? = none) → a.byKey = none → ∀ t, a.title = some t → t.answered))) := clean_needs_answers h

theorem T2_retraction_outage_inconclusive {a : RetractionAnswers} (h : a.outage) : ∃ why, deriveRetraction a = .inconclusive why := retraction_outage h

def record : Record := { registry := t!"crossref", ids := [t!"doi:10.1000/one"], fit := .matches, samePeople := true }
/-- The registry answered and has nothing. -/
def nothing : TitleAnswers := { first := some { silence := none, complete := true, records := [] }, second := none, narrows := true }
def just (r : Record) : TitleAnswers := { nothing with first := some { silence := none, complete := true, records := [r] } }
def doi (crossref : Lookup) : DoiAnswers := { id := t!"doi:10.1000/one", arxiv := false, agency := .crossref, crossref, datacite := .absent, csl := .absent, history := .absent }
/-- The directory of agencies does not know this one. -/
def denied : DoiAnswers := { doi .absent with id := t!"doi:10.1000/one/meta", agency := .missing }
def byTitle : Entry :=
  { dois := [], hasTitle := true, hasAuthors := true, indexed := true, inDblp := false, dblp := just record, openalex := nothing, crossref := nothing, arxiv := nothing }
def byDoi : Entry := { byTitle with dois := [doi (.found record)], dblp := nothing }
/-- The record of the volume in which the entry places the work. -/
def volume : Record := { registry := t!"crossref", ids := [t!"doi:10.1000/book"], fit := .other, isPlace := true }

/-- Good input: a reference that its registry confirms passes, by its title, by an identifier, by the address of a page to whose DOI something was
appended, by an identifier that a note mentions, by the DOI that a journal gave up when it moved, and by its title if the identifier is that of the volume. -/
theorem T2_good_reference : ∀ e ∈ [byTitle, byDoi, { byDoi with dois := [{ doi .absent with successor := .moved (.found record) }] }, { byDoi with dois := [], links := [[denied, doi (.found record)]] }, { byDoi with dois := [], mentions := [doi (.found record)] },
    { byTitle with dois := [doi (.found volume)] }], identify e = .pass := by decide

def form (own openalex : Notices) : Form := { own, openalex, merged := false, inPlace := false }
def cited (f : Form) : RetractionAnswers := { named := some f, inJournal := false, others := [], further := [], title := none }
def retracted : Notices := .found [⟨.retracted, t!"2020-01-01"⟩]

/-- Good input: a work without notices is clean, a retraction that was taken back does not count, and the retraction of an article is not one of its preprint. -/
theorem T2_good_work : deriveRetraction (cited (form (.found []) (.found []))) = .pass ∧
    deriveRetraction (cited (form (.found [⟨.retracted, t!"2020-01-01"⟩, ⟨.reinstated, t!"2021-01-01"⟩]) (.found []))) = .pass ∧
    deriveRetraction { cited (form (.found []) (.found [])) with others := [form retracted (.found [])] } = .pass := by decide

/-- The failures that the theorems above allow do occur. -/
theorem T2_bad_references : identify { byDoi with dois := [denied] } = .fail t!"identifier_not_found" ∧
    deriveRetraction (cited (form retracted (.silent t!"offline"))) = .fail t!"retracted" := by decide

/-- An entry with a slip in its title, which hides the work from everybody who wants all the words. Half of the title is enough to find it, and so nobody
says that it does not exist. Neither does anybody if the list for that half was cut off. -/
theorem T2_bad_slip :
    let entry (half : Answer) : Entry := { byTitle with dblp := { nothing with halves := [nothing.first, some half] } }
    identify (entry { silence := none, complete := true, records := [{ record with fit := .unconfirmed }] }) = .inconclusive ambiguous ∧
    identify (entry { silence := none, complete := false, records := [] }) = .inconclusive ambiguous ∧ identify (entry { silence := none, complete := true, records := [] }) = .fail t!"not_found" := by decide

/-- DBLP and Crossref do not know the work, and OpenAlex is silent. Where DBLP has all papers, that is enough. Anywhere else nobody can say that there is
no such work. -/
theorem T2_bad_silence :
    let entry (inDblp : Bool) : Entry := { byTitle with inDblp, dblp := nothing, openalex := { nothing with first := some { silence := some t!"offline", complete := false, records := [] } } }
    identify (entry true) = .fail t!"not_found" ∧ identify (entry false) = .inconclusive t!"offline" := by decide

/-- Nobody knows the work, and the registries were asked whether they have its journal. Without it their "no" says nothing. -/
theorem T2_bad_journal :
    let entry (journal : Journal) : Entry := { byTitle with dblp := nothing, journal := some journal }
    identify (entry (.answered true)) = .fail t!"not_found" ∧ identify (entry (.answered false)) = .inconclusive t!"no_independent_record" ∧
    identify (entry (.silent t!"offline")) = .inconclusive t!"offline" := by decide

/-- The only record that is found is that of a preprint, and by now it has other authors than the entry. If its first version had those of the entry, that is the
work, and if arXiv does not answer, nobody can say that it is not. -/
theorem T2_bad_first_version :
    let entry (earlier : Earlier) : Entry := { byTitle with dblp := nothing, openalex := just { record with ids := [t!"arxiv:1"], fit := .authors, samePeople := false, earlier } }
    identify (entry (.answered true)) = .pass ∧ identify (entry (.answered false)) = .fail t!"author_mismatch" ∧
    identify (entry (.silent t!"timeout")) = .inconclusive t!"timeout" := by decide

/-- A copy that only OpenAlex has. If the others say that they do not know the work, it is enough; if Crossref is silent, it is not. -/
theorem T2_bad_copy :
    let entry (crossref : TitleAnswers) : Entry := { byTitle with crossref, dblp := nothing, openalex := just { record with registry := t!"openalex", ids := [t!"openalex:W1"] } }
    identify (entry nothing) = .pass ∧ identify (entry { nothing with first := some { silence := some t!"timeout", complete := false, records := [] } }) = .inconclusive t!"timeout" := by decide

/-- The right people in another order. If DBLP alone has them so, or two that copy from publishers, nobody can say who is wrong, nor if DBLP and another registry
have an order of their own each, or the other one has that of arXiv, from which DBLP copies. If these two have the same, it is the entry. -/
theorem T2_bad_order :
    let other (registry : Text) (authors : List Text := [t!"b", t!"a"]) (id : Text := t!"openalex:W1") : TitleAnswers := just { record with registry, authors, ids := [id], fit := .authors, reordered := true }
    let entry : Entry := { byTitle with dblp := other t!"dblp" }
    identify entry = .inconclusive ambiguous ∧ identify { entry with openalex := other t!"openalex" } = .fail t!"author_mismatch" ∧
    identify { entry with openalex := other t!"openalex" [t!"c", t!"a", t!"b"] } = .inconclusive ambiguous ∧
    identify { entry with openalex := other t!"openalex" (id := t!"arxiv:1") } = .inconclusive ambiguous ∧
    identify { entry with dblp := nothing, crossref := other t!"crossref", openalex := other t!"openalex" } = .inconclusive ambiguous := by decide

/-- An entry with two identifiers. The record of the first one has another year, and DBLP has the work as the entry describes it. -/
def twoIdentifiers (second : Lookup) : Entry := { byTitle with dois := [doi (.found { record with fit := .year }), doi second] }

/-- The first identifier alone would pass. A second one that belongs to another work fails the entry, and one that nobody answers for leaves it open. -/
theorem T2_bad_second_identifier : identify (twoIdentifiers (.found record)) = .pass ∧
    identify (twoIdentifiers (.found { record with ids := [t!"doi:10.1000/two"], fit := .other, samePeople := false })) = .fail t!"identifier_conflict" ∧
    identify (twoIdentifiers (.silent t!"offline")) = .inconclusive t!"offline" := by decide

/-- A preprint got a new title before it appeared in a journal, and the entry has the first title and both identifiers. Now both records have one title and the
same authors, so the article is the work, too. An article by others is not. -/
theorem T2_bad_new_title :
    let preprint : Record := { record with ids := [t!"doi:10.48550/arxiv.1"], fit := .other, titles := [t!"b"], authors := [t!"x"] }
    let entry (article : Record) : Entry := { byTitle with dblp := nothing, dois := [doi (.found { preprint with earlier := .answered true }), doi (.found article)] }
    identify (entry { preprint with ids := [t!"doi:10.1000/two"] }) = .pass ∧
    identify (entry { preprint with ids := [t!"doi:10.1000/two"], authors := [t!"y"], samePeople := false }) = .fail t!"identifier_conflict" := by decide

/-- Nothing but two identifiers and the authors. If the records have two titles and no registry links them, nobody can say that they are those of one work. -/
theorem T2_bad_untitled :
    let one : Record := { record with titles := [t!"a"] }
    let entry (second : Record) : Entry := { byTitle with hasTitle := false, dois := [doi (.found one), doi (.found { second with ids := [t!"doi:10.1000/two"] })] }
    identify (entry one) = .pass ∧ identify (entry { one with titles := [t!"b"] }) = .inconclusive ambiguous ∧
    identify (entry { one with titles := [t!"b"], forms := [t!"doi:10.1000/one"] }) = .pass := by decide

/-- Nearly the claimed title under the identifier, and the title itself under another one: the identifier is that of `Part II`. So it is if both are
preprints on arXiv. Without an identifier of its own the other record may be the same work, spelled in another way, but only a link says so. -/
theorem T2_bad_sibling :
    let entry (title : Record) : Entry := { byTitle with dois := [doi (.found { record with fit := .title, close := true })], dblp := just title }
    identify (entry { record with ids := [t!"doi:10.1000/two"] }) = .fail t!"identifier_conflict" ∧ identify (entry { record with ids := [t!"dblp:x"] }) = .inconclusive ambiguous ∧
    identify (entry { record with ids := [t!"dblp:x"], forms := [t!"doi:10.1000/one"] }) = .pass ∧
    identify { byTitle with dois := [doi (.found { record with ids := [t!"arxiv:1"], fit := .title, close := true, preprint := true })], dblp := just { record with ids := [t!"arxiv:2"] } } = .fail t!"identifier_conflict" := by decide

/-- An article under the title that its preprint had, found by its identifier or by the title. If arXiv links the two, the entry is right, also if the preprint
is of another year. Without the link, or while arXiv is silent, the result is open. If arXiv does not know the title, it is wrong. -/
theorem T2_bad_first_title :
    let article : Record := { record with fit := .title, close := true }
    let first (r : Record) : TitleAnswers := just { r with registry := t!"arxiv", ids := [t!"arxiv:1"], fit := .year }
    let silent : TitleAnswers := { nothing with first := some { silence := some t!"timeout", complete := false, records := [] } }
    ∀ entry ∈ [fun arxiv : TitleAnswers => { byTitle with dois := [doi (.found article)], dblp := nothing, arxiv }, fun arxiv => { byTitle with dblp := just article, arxiv }],
      identify (entry (first { record with forms := [t!"doi:10.1000/one"] })) = .pass ∧ identify (entry (first record)) = .inconclusive ambiguous ∧
      identify (entry silent) = .inconclusive t!"timeout" ∧ identify (entry nothing) = .fail t!"title_mismatch" := by decide

/-- Only the title leads to a record, and OpenAlex has one without a notice. That is enough if it is all, also if one of the authors differs, but not if it
is by a namesake. If a second one could not be fetched, or the list was cut off, the work that was retracted may be missing. -/
theorem T2_bad_gap :
    let other : Record := { record with fit := .authors, samePeople := false }
    let entry (one : Record) (complete : Bool := true) (unread : Option Reason := none) : RetractionAnswers :=
      { named := none, inJournal := false, others := [], further := [], title := some { nothing with first := some { silence := none, complete, unread, records := [one] }, narrows := false } }
    deriveRetraction (entry record) = .pass ∧ deriveRetraction (entry other) = .pass ∧ deriveRetraction (entry { other with otherPeople := true }) = .inconclusive t!"no_identifier" ∧
    deriveRetraction (entry record (unread := some t!"timeout")) = .inconclusive t!"timeout" ∧ deriveRetraction (entry other (complete := false)) = .inconclusive ambiguous := by decide

/-- An entry that names a journal and the identifier of a preprint cites the article. If that one was retracted, the entry fails, and if its registry is
silent, nobody can say that it was not. A link to another work in the same journal, or a record that names the journal itself, changes nothing. -/
theorem T2_bad_article :
    let entry (article : Form) : RetractionAnswers := { cited (form (.found []) (.found [])) with inJournal := true, further := [article] }
    let article : Form := { form retracted (.found []) with inPlace := true }
    deriveRetraction (entry article) = .fail t!"retracted" ∧ deriveRetraction (entry (form (.silent t!"offline") (.found []))) = .inconclusive t!"offline" ∧
    deriveRetraction (entry { article with sameWork := false }) = .pass ∧
    deriveRetraction { entry article with named := some { form (.found []) (.found []) with inPlace := true } } = .pass := by decide
end

/-! ## T3. A quotation is a slice of a stored text, and the anchor fits nowhere else -/

section
open Anchor

/-- The place of an anchor in one part reads like the anchor, up to whitespace, and no other place does. -/
theorem T3_exact {inside : Nat → Bool} {text a : Text} {s : Span} (h : locate inside text (.exact a) = .ok s) :
    s.start < s.stop ∧ s.stop ≤ text.length ∧ folded (slice text s) = tidy a ∧ ∀ t : Span, t.stop ≤ text.length → folded (slice text t) = tidy a → t = s := locate_exact h

/-- With two parts the first fits nowhere else, and the end is the first place after it where the second fits. -/
theorem T3_range {inside : Nat → Bool} {text a b : Text} {s : Span} (h : locate inside text (.range a b) = .ok s) :
    ∃ m n, s.start < m ∧ m ≤ n ∧ n < s.stop ∧ s.stop ≤ text.length ∧
      folded (slice text ⟨s.start, m⟩) = tidy a ∧ (∀ t : Span, t.stop ≤ text.length → folded (slice text t) = tidy a → t = ⟨s.start, m⟩) ∧
      folded (slice text ⟨n, s.stop⟩) = tidy b ∧ (∀ t : Span, m ≤ t.start → t.stop ≤ text.length → folded (slice text t) = tidy b → n ≤ t.start) := locate_range h

/-- The words are in the text, one after another and unchanged. -/
theorem T3_slice_is_infix (t : Text) (s : Span) : slice t s <:+: t := slice_infix t s

/-- Good input: an anchor that is long enough and fits exactly one place is found, unless a cut there would split a word. -/
theorem T3_found {inside : Nat → Bool} {text a : Text} {s : Span} (long : tooShort (tidy a) = false) (within : s.stop ≤ text.length) (reads : folded (slice text s) = tidy a)
    (only : ∀ t : Span, t.stop ≤ text.length → folded (slice text t) = tidy a → t = s) (clean : inside s.start = false ∧ inside s.stop = false) :
    locate inside text (.exact a) = .ok s := locate_finds long within reads only clean

/-- Good input: an anchor whose whitespace differs from that of the text. -/
theorem T3_good_anchor : locate (fun _ => false) t!"We find that recall\n  improves by 9%." (.exact t!"recall improves by") = .ok ⟨13, 33⟩ := by decide
end

section
open Claim

/-- In a ledger that passes the check, every piece of evidence is a fragment of a text that was taken from the stored bytes of the source that it
names, all of it recorded before the claim. Without an anchor it has no words. With one it has a place in the fragment, and words
as long as that place that agree with the anchor. If the text is at hand, the place is the one `T3_exact` and `T3_range` speak of, the
words are what stands there, and if the marker quotes, the place is one of whole sentences. Whoever sees the claim reported as compared in full, and not as open, knows that the texts of all its places were at hand. -/
theorem T3_words_of_a_source {read : Text → Option Text} {inside : Text → Nat → Bool} {whole : Text → Anchor.Span → Bool} {l : Claim.Ledger} (h : checked read inside whole l = true)
    {seq : Nat} {session : Option Text} {line : Line} {evidence : List Evidence} {traces : List Text} (claim : l[seq]? = some ⟨session, .claim line evidence traces⟩)
    {i : Nat} {m : Marker} {e : Evidence} (hm : line.markers[i]? = some m) (he : evidence[i]? = some e) :
    ∃ f, fragment? (l.take seq) e.fragment = some f ∧ f.recorded (l.take seq) e.fragment ∧ (m.anchor = none → e.span = none ∧ e.quote = none) ∧
      ∀ a, m.anchor = some a → (isOpen read (l.take seq) ⟨session, .claim line evidence traces⟩ = false → ∃ text, read f.text = some text) ∧ ∃ span, e.span = some span ∧ f.span.start ≤ span.start ∧ span.start < span.stop ∧ span.stop ≤ f.span.stop ∧
        (∃ words, e.quote = some words ∧ words.length = span.stop - span.start ∧ Anchor.agrees words a = true) ∧
        ∀ text, read f.text = some text → (m.quotes = true → whole e.fragment ⟨span.start - f.span.start, span.stop - f.span.start⟩ = true) ∧
          Anchor.locate (inside e.fragment) (Anchor.slice text f.span) a = .ok ⟨span.start - f.span.start, span.stop - f.span.start⟩ ∧
          ∀ words, e.quote = some words → words = Anchor.slice text span := words_from_source h claim hm he
end

/-! ## T4. No citation without a handle that was issued earlier in the same history -/

section
open Claim
open History (Sees Sessions Place sees)

/-- The loop in the kernel decides the rule for sessions and branches as it is written down, `Sees`. -/
theorem T4_history {ss : Sessions} {viewer : Text} {place : Place} : sees ss viewer place = true ↔ Sees ss viewer place := History.sees_iff

/-- In a ledger that passes the check, every claim has a session, every marker has its piece of evidence, and the handle of the marker was
issued for that very fragment: before the claim, and in the history of the session as it was then. -/
theorem T4_no_citation_without_handle {read : Text → Option Text} {inside : Text → Nat → Bool} {whole : Text → Anchor.Span → Bool} {l : Claim.Ledger} (h : checked read inside whole l = true)
    {seq : Nat} {session : Option Text} {line : Line} {evidence : List Evidence} {traces : List Text} (claim : l[seq]? = some ⟨session, .claim line evidence traces⟩) :
    ∃ viewer, session = some viewer ∧ evidence.length = line.markers.length ∧
      ∀ (i : Nat) m e, line.markers[i]? = some m → evidence[i]? = some e → Issued (l.take seq) viewer m.handle (.fragment e.fragment) := citation_issued h claim

/-- A statement that nothing was found names searches whose handles were issued before it, in the history of its session. The ledger holds
every one of these searches. It went to registries only, and at least one of them answered. -/
theorem T4_no_absence_without_search {read : Text → Option Text} {inside : Text → Nat → Bool} {whole : Text → Anchor.Span → Bool} {l : Claim.Ledger} (h : checked read inside whole l = true)
    {seq : Nat} {session : Option Text} {line : Line} {evidence : List Evidence} {traces : List Text} (claim : l[seq]? = some ⟨session, .claim line evidence traces⟩) :
    ∃ viewer, session = some viewer ∧ traces.length = line.traces.length ∧ ∀ (i : Nat) handle id, line.traces[i]? = some handle → traces[i]? = some id →
      Issued (l.take seq) viewer handle (.search id) ∧ ∃ s, Records (l.take seq) (.search id s) ∧ (∀ r ∈ s.registries, web r = false) ∧ s.answered ≠ [] := absence_searched h claim

/-- Good input: a ledger that passes with the texts still passes when some of them are left out, as a bundle does with texts it must not share. -/
theorem T4_good_without_texts {read fewer : Text → Option Text} {inside : Text → Nat → Bool} {whole : Text → Anchor.Span → Bool} {l : Claim.Ledger} (sub : ∀ digest text, fewer digest = some text → read digest = some text)
    (h : checked read inside whole l = true) : checked fewer inside whole l = true := checked_fewer sub h

def text : Text := t!"We find that recall improves by 9%."
def quotation : Line := { markers := [{ handle := t!"e:1", anchor := some (.exact t!"recall improves by"), quotes := true }], traces := [] }
def quoted : Evidence := { fragment := t!"f", anchor := some (.exact t!"recall improves by"), quotes := true, span := some ⟨13, 31⟩, quote := some t!"recall improves by" }
def citation : Line := { markers := [{ handle := t!"e:1", anchor := none, quotes := false }], traces := [] }
def absence : Line := { markers := [], traces := [t!"q:1"] }

/-- Session `a` reads a source and searches; session `b` continues it, quotes the source, cites it, and says what was not found. -/
def ledger : Claim.Ledger := [
  ⟨some t!"a", .started none⟩, ⟨some t!"a", .stored t!"bytes" t!"doi:10.1000/one"⟩, ⟨some t!"a", .extracted t!"bytes" t!"digest"⟩,
  ⟨some t!"a", .segmented t!"bytes" t!"digest" [(t!"f", ⟨3, 35⟩)]⟩, ⟨some t!"a", .issued t!"e:1" (.fragment t!"f")⟩,
  ⟨some t!"a", .search t!"t" { registries := [t!"openalex", t!"dblp"], answered := [t!"dblp"] }⟩, ⟨some t!"a", .issued t!"q:1" (.search t!"t")⟩,
  ⟨some t!"b", .started (some ⟨t!"a", 6⟩)⟩, ⟨some t!"b", .claim quotation [quoted] []⟩,
  ⟨some t!"b", .claim citation [{ fragment := t!"f", anchor := none, quotes := false, span := none, quote := none }] []⟩, ⟨some t!"b", .claim absence [] [t!"t"]⟩]
def reader (digest : Text) : Option Text := if digest = t!"digest" then some text else none

/-- Good input, for all the theorems above. -/
theorem T4_good_ledger : checked reader (fun _ _ => false) (fun _ _ => true) ledger = true := by decide +kernel

/-- The same ledger with one thing wrong. -/
def damaged : List Claim.Ledger := [
  -- the session left before the source was read
  ledger.set 7 ⟨some t!"b", .started (some ⟨t!"a", 3⟩)⟩,
  -- the quotation belongs to no session, so it has no history
  ledger.set 8 ⟨none, .claim quotation [quoted] []⟩,
  -- a word of the quotation was changed, and its place was moved
  ledger.set 8 ⟨some t!"b", .claim quotation [{ quoted with quote := some t!"recall declines by" }] []⟩,
  ledger.set 8 ⟨some t!"b", .claim quotation [{ quoted with span := some ⟨14, 32⟩ }] []⟩,
  -- the text was taken from the bytes of another source
  ledger.set 2 ⟨some t!"a", .extracted t!"others" t!"digest"⟩,
  -- the search was never recorded, or went to the web, or nobody answered it
  ledger.set 5 ⟨some t!"a", .other⟩,
  ledger.set 5 ⟨some t!"a", .search t!"t" { registries := [t!"openalex", t!"web:x"], answered := [t!"openalex"] }⟩,
  ledger.set 5 ⟨some t!"a", .search t!"t" { registries := [t!"openalex"], answered := [] }⟩]

theorem T4_bad_ledgers : ∀ l ∈ damaged, checked reader (fun _ _ => false) (fun _ _ => true) l = false := by decide +kernel

/-- The words are those of the source, but they are no whole sentence. -/
theorem T4_bad_cut : checked reader (fun _ _ => false) (fun _ _ => false) ledger = false := by decide +kernel

/-- Without the text a moved place cannot be seen, but other words are. -/
theorem T4_bad_ledgers_without_text : damaged.map (checked (fun _ => none) (fun _ _ => false) fun _ _ => true) = [false, false, false, true, false, false, false, false] := by decide +kernel
end

/-! ## T5. No verified label without the required checks -/

section
open Label

/-- What `verified` stands for. Of every required check the result that counts is a pass. A person can lift a check of a source by naming
this very result, but none of the claim. -/
theorem T5_verified_has_checks {claims : List Claim} {c : Claim} (h : (labelOf claims c).label = .verified) :
    c.record.withdrawn = false ∧ c.record.decision ≠ some .reject ∧ c.record.kind ≠ .authorial ∧
    (∀ code ∈ required c.record.kind, ∃ o, counting c.record.results code = some o ∧ o.verdict = .pass) ∧
    (∀ s ∈ c.record.sources, ∀ code ∈ requiredOfSource s.web s.registry, ∃ o, counting s.results code = some o ∧ (o.verdict = .pass ∨ (code, o) ∈ s.overrides)) ∧
    (c.record.kind = .quote ∨ c.record.kind = .paraphrase → c.record.sources ≠ []) :=
  have e := verified_is_earned h
  ⟨e.active, e.notRejected, e.statement, e.checks, e.sources, e.evidence⟩

/-- A paraphrase also needs a text that could support it, and the word of a person or of the auditor. The auditor's word is its first answer
that is no technical failure, and an audit has come to its end since. -/
theorem T5_verified_paraphrase {claims : List Claim} {c : Claim} (h : (labelOf claims c).label = .verified) (k : c.record.kind = .paraphrase) :
    (∀ s ∈ c.record.sources, s.access = .fullText ∨ (s.access = .abstract ∧ c.record.allowAbstract = true)) ∧
    (c.record.decision = some .sign ∨ c.record.audited = true ∧ ∃ before a later, c.record.answers = before ++ a :: later ∧
      (∀ x ∈ before, x.outcome.technical = true) ∧ a.outcome.verdict = .pass ∧ a.settled = true) := (verified_is_earned h).paraphrase k

/-- An inference is verified only with a person's signature, and only if every premise is verified, active and older. -/
theorem T5_verified_inference {claims : List Claim} {c : Claim} (h : (labelOf claims c).label = .verified) (k : c.record.kind = .inference) :
    c.premises ≠ [] ∧ c.record.decision = some .sign ∧
      ∀ id ∈ c.premises, ∃ p, claims.find? (·.id = id) = some p ∧ p.seq < c.seq ∧ p.record.withdrawn = false ∧ (labelOf claims p).label = .verified := premise_verified h k

/-- So the reasons of a verified claim end at claims that rest on sources or searches, never on each other in a ring. -/
theorem T5_founded {claims : List Claim} {c : Claim} (h : (labelOf claims c).label = .verified) : Founded claims c := verified_is_founded h

/-- A failed check of the claim rejects it, whatever anybody decided. -/
theorem T5_invariant_rejects {claims : List Claim} {c : Claim} (active : c.record.withdrawn = false) {code : Code} (hc : code ∈ binding) {o : Outcome}
    (e : counting c.record.results code = some o) (failed : o.verdict = .fail) : (labelOf claims c).label = .rejected := failed_check_rejects active hc e failed

/-- A failed check of a source rejects the claim unless a person lifted exactly this result. -/
theorem T5_source_rejects {claims : List Claim} {c : Claim} (active : c.record.withdrawn = false) {s : SourceRecord} (hs : s ∈ c.record.sources) {code : Code} (hc : code ∈ s.codes) {o : Outcome}
    (e : counting s.results code = some o) (failed : o.verdict = .fail) (kept : (code, o) ∉ s.overrides) : (labelOf claims c).label = .rejected := failed_source_rejects active hs hc e failed kept

/-- A retraction, once it is recorded, rejects every claim that cites the work, whatever later checks say: until one of them says that it was
reversed, or a person lifts the one that counts. -/
theorem T5_retraction_stays {claims : List Claim} {c : Claim} (active : c.record.withdrawn = false) {s : SourceRecord} (hs : s ∈ c.record.sources) (cited : s.web = false)
    {before later : List Result} {r : Result} (results : s.results = before ++ r :: later) (code : r.code = retraction) (over : r.outcome.over = true)
    (noReversal : ∀ x ∈ later, x.code = retraction → x.reverses = false) (kept : ∀ o, counting s.results retraction = some o → (retraction, o) ∉ s.overrides) :
    (labelOf claims c).label = .rejected := retraction_stays active hs cited results code over noReversal kept

/-- Asking the same auditor again changes nothing: its first answer counts, as if it had never said anything else. Only a failure for a technical
reason is no answer. -/
theorem T5_first_verdict_counts {claims : List Claim} {c : Claim} {before later : List Answer} {a : Answer} (failed : ∀ x ∈ before, x.outcome.technical = true) (answer : a.outcome.technical = false) :
    labelOf claims { c with record := { c.record with answers := before ++ a :: later } } = labelOf claims { c with record := { c.record with answers := [a] } } := asking_again failed answer

/-- If the auditor said no, a paraphrase is verified only by a signature that names this very verdict. -/
theorem T5_signature_names_the_verdict {claims : List Claim} {c : Claim} (h : (labelOf claims c).label = .verified) (k : c.record.kind = .paraphrase) (audited : c.record.audited = true)
    {before later : List Answer} {a : Answer} (answers : c.record.answers = before ++ a :: later) (failed : ∀ x ∈ before, x.outcome.technical = true)
    (answer : a.outcome.technical = false) (no : a.outcome.verdict = .fail) : c.record.decision = some .sign ∧ c.record.against = some a.check :=
  signature_names h k audited answers failed answer no

def fine : Outcome := { verdict := .pass, reason := none }
def failed (why : Text) : Outcome := { verdict := .fail, reason := some why }
def unknown (why : Text) : Outcome := { verdict := .inconclusive, reason := some why }
def passed (codes : List Code) : List Result := codes.map ({ code := ·, outcome := fine })
def yes : Answer := { check := t!"2", outcome := fine, settled := true }
def no : Answer := { check := t!"1", outcome := failed t!"not_supported", settled := true }
def paper : SourceRecord := { access := .fullText, web := false, registry := false, results := passed (requiredOfSource false false), overrides := [] }
def recorded (kind : Kind) (sources : List SourceRecord) : Record :=
  { kind, retracted := false, results := passed (required kind), sources, decision := none, against := none, audited := true, answers := [], allowAbstract := false }
def argument : List Claim := [
  { id := t!"1", seq := 1, record := recorded .quote [paper], premises := [] }, { id := t!"2", seq := 2, record := { recorded .paraphrase [paper] with answers := [yes] }, premises := [] },
  { id := t!"3", seq := 3, record := recorded .absence [], premises := [] }, { id := t!"4", seq := 4, record := { recorded .inference [] with decision := some .sign }, premises := [t!"1", t!"2", t!"3"] }]

/-- Good input: a quotation, a paraphrase that the auditor confirms, a statement of absence, and a signed inference from the three. -/
theorem T5_good_argument : argument.map (labelOf argument · |>.label) = [.verified, .verified, .verified, .verified] := by decide +kernel

/-- The label of a claim without premises. -/
def alone (r : Record) : Label := (labelOf [] { id := [], seq := 0, record := r, premises := [] }).label
/-- A quotation of a paper about which more was recorded later. -/
def quoting (later : List Result) (overrides : List (Code × Outcome) := []) : Record := recorded .quote [{ paper with results := paper.results ++ later, overrides }]
def paraphrase (answers : List Answer) (decision : Option Decision := none) (against : Option Text := none) : Record := { recorded .paraphrase [paper] with answers, decision, against }
def notice : Result := { code := retraction, outcome := failed t!"retracted" }
/-- The glossary changed after the checks, and those that the list names were repeated. -/
def glossary (repeated : List Code) : Record := { quoting [] with results := (recorded .quote []).results.map ({ · with oldGlossary := true }) ++ passed repeated }

/-- Good input: records that are not smooth and still end well. -/
theorem T5_good_repetitions : ∀ r ∈ [
    -- a registry was offline for a while
    quoting [{ code := t!"D-ID", outcome := unknown t!"offline" }, { code := t!"D-ID", outcome := fine }],
    -- a retraction was reversed, or a person lifted it
    quoting [notice, { code := retraction, outcome := fine, reinstated := true }], quoting [notice] [(retraction, failed t!"retracted")],
    -- only the checks that read the glossary have to be repeated
    glossary [t!"D-NUM"],
    -- the auditor was asked again after a technical failure, or a person overruled its verdict by name
    paraphrase [{ no with outcome := unknown t!"timeout" }, yes], paraphrase [no] (some .sign) (some no.check)], alone r = .verified := by decide +kernel

/-- None of these is verified: a retraction is followed by a pass that says nothing of a reversal, or only an earlier result was lifted; a check is
older than the glossary; the auditor takes back its "no", or its audit is not over; the signature names no verdict, or another one. -/
theorem T5_bad_repetitions : [
    quoting [notice, { code := retraction, outcome := fine }], quoting [notice] [(retraction, unknown t!"offline")], glossary [],
    paraphrase [no, yes], paraphrase [{ yes with settled := false }], paraphrase [no] (some .sign), paraphrase [no] (some .sign) (some yes.check)].map alone
      = [.rejected, .rejected, .pending, .rejected, .pending, .rejected, .rejected] := by decide +kernel
end

/-! ## T6. Text of a model or of a source puts no command into the document except the listed ones -/

section
open Latex

/-- Wherever escaped text stands between two pieces of a template, TeX reads the same tokens before and after
it as without it, all tokens in between are harmless, and groups are closed as they were opened. -/
theorem T6_escaped_is_inert {table : Table} (ok : tableOk table = true) (wrap : Bool) (t before after : Text) (complete : (run .text before).2 = .text) :
    read (before ++ escape table wrap t ++ after) = read before ++ read (escape table wrap t) ++ read after ∧
    (∀ token ∈ read (escape table wrap t), harmless token = true) ∧ ∀ d, depth d (read (escape table wrap t)) = some d := escaped_is_inert ok wrap t before after complete

/-- In particular every command in it is on the list. -/
theorem T6_only_listed_commands {table : Table} (ok : tableOk table = true) (wrap : Bool) (t name : Text) (h : .command name ∈ read (escape table wrap t)) : name ∈ allowedCommands := by
  have := (escaped_is_inert ok wrap t [] [] rfl).2.1 _ h
  simpa [harmless] using this

/-- In a file for BibTeX, which counts braces even after a backslash, escaped text closes what it opens and nothing else:
it cannot end the field it stands in. -/
theorem T6_field_stays_closed {table : Table} (ok : bibOk table = true) (t : Text) (d : Nat) : braces d (escape table true t) = some d := escape_level ok t d

/-- The list does not hold what could run code, read files or define anything. -/
theorem T6_list_is_harmless : ∀ name ∈ [t!"write", t!"input", t!"include", t!"openin", t!"openout", t!"read", t!"immediate", t!"special", t!"directlua", t!"def", t!"edef", t!"gdef", t!"let",
    t!"csname", t!"catcode", t!"cite", t!"href", t!"url", t!"end", t!"begin", t!"par", t!"newcommand", t!"usepackage"], name ∉ allowedCommands := by decide

def table : Table := [
  ('\\', t!"\\textbackslash{}"), ('{', t!"\\{"), ('}', t!"\\}"), ('$', t!"\\$"), ('&', t!"\\&"), ('#', t!"\\#"), ('^', t!"\\textasciicircum{}"), ('_', t!"\\_"), ('%', t!"\\%"), ('ø', t!"\\o{}")]

/-- Good input: such a table exists, plain text stays as it is, and special characters are still readable. -/
theorem T6_good_text : tableOk table = true ∧ bibOk table = true ∧ escape table false t!"Recall improves, by 9." = t!"Recall improves, by 9." ∧
    escape table false t!"50% of \\cite{x}" = t!"50\\% of \\textbackslash{}cite\\{x\\}" := by decide +kernel
end

end Keraia.Theorems
