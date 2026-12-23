-- SPDX-License-Identifier: AGPL-3.0-only
import Keraia.Model.Label
import Keraia.Proof.Lookup

namespace Keraia.Label

theorem required_binding {k : Kind} (h : k ≠ .authorial) : ∀ code ∈ required k, code ∈ binding := by cases k <;> simp at h <;> decide

theorem verdict_cases {v : Verdict} (a : v ≠ .fail) (b : v ≠ .inconclusive) : v = .pass := by cases v <;> simp_all

theorem has_eq_none {i : Input} {code : Code} {v : Verdict} (h : i.has code v = none) {o : Outcome} (e : i.checks.lookup code = some o) : o.verdict ≠ v := by
  simp [Input.has, e] at h; exact h

theorem refusal_none {i : Input} (h : refusal i = none) :
    (∀ code ∈ binding, ∀ o, i.checks.lookup code = some o → o.verdict ≠ .fail) ∧ i.decision ≠ some .reject ∧ (∀ o ∈ standing i, o.verdict ≠ .fail) := by
  simp only [refusal] at h
  split at h; · cases h
  rename_i noFail
  split at h; · cases h
  rename_i notRejected
  split at h; · cases h
  rename_i noSourceFail
  exact ⟨fun code hc o e => has_eq_none (List.findSome?_eq_none_iff.mp noFail code hc) e, notRejected, fun o ho => by simpa using List.find?_eq_none.mp noSourceFail o ho⟩

theorem undecided_nil {i : Input} (h : undecided i = []) :
    (∀ code ∈ binding, ∀ o, i.checks.lookup code = some o → o.verdict ≠ .inconclusive) ∧ ∀ o ∈ standing i, o.verdict ≠ .inconclusive := by
  simp only [undecided, List.append_eq_nil_iff, List.filterMap_eq_nil_iff, List.filter_eq_nil_iff] at h
  exact ⟨fun code hc o e => has_eq_none (h.1 code hc) e, fun o ho => by simpa using h.2 o ho⟩

theorem poor_none {i : Input} (h : poor i = none) : ∀ s ∈ i.sources, s.access = .fullText ∨ (s.access = .abstract ∧ i.allowAbstract = true) := by
  simp only [poor] at h
  split at h; · cases h
  rename_i noMetadata
  split at h; · cases h
  rename_i noAbstract
  intro s hs
  have a : s.access ≠ .metadata := fun e => noMetadata (List.any_eq_true.mpr ⟨s, hs, by simp [e]⟩)
  simp only [Bool.and_eq_true, List.any_eq_true, decide_eq_true_eq, Bool.not_eq_true', not_and, Bool.not_eq_false, forall_exists_index, and_imp] at noAbstract
  cases e : s.access with
  | fullText => exact .inl rfl
  | abstract => exact .inr ⟨rfl, noAbstract s hs e⟩
  | metadata => exact absurd e a

theorem branch_verified {i : Input} (h : (branch i).1.label = .verified) :
    i.kind ≠ .authorial ∧ undecided i = [] ∧
    (i.kind = .paraphrase → poor i = none ∧ (i.decision = some .sign ∨ ∃ o, i.auditorVerdict = some o ∧ o.verdict = .pass)) ∧
    (i.kind = .inference → (∀ p ∈ i.premises, p = .labelled .verified) ∧ i.decision = some .sign) := by
  simp only [branch] at h
  split at h; · simp at h
  rename_i statement
  split at h; · simp [unverified] at h
  rename_i decided
  refine ⟨statement, decided, fun k => ?_, fun k => ?_⟩
  · simp only [k] at h
    split at h
    · simp [unverified] at h
    · rename_i p
      refine ⟨p, ?_⟩
      split at h
      · rename_i s; exact .inl s
      · split at h <;> simp_all [unverified, rejected]
  · simp only [k] at h
    split at h
    · simp [unverified] at h
    · rename_i all
      split at h
      · rename_i s; exact ⟨by simpa using all, s⟩
      · simp [unverified] at h

theorem label_verified {i : Input} (h : (label i).label = .verified) :
    i.withdrawn = false ∧ refusal i = none ∧ missing i = [] ∧ (branch i).1.label = .verified := by
  simp only [label] at h
  split at h; · simp at h
  rename_i active
  split at h
  · -- a refusal is never `verified`
    rename_i r e
    simp only [refusal] at e
    repeat' split at e
    all_goals first | (cases e; simp [rejected] at h) | cases e
  · rename_i none_
    split at h; · simp_all
    split at h; · simp at h
    rename_i nothing
    split at h; · simp at h
    simp only [ne_eq, Decidable.not_not, List.append_eq_nil_iff] at nothing
    exact ⟨by simpa using active, none_, nothing.1, h⟩

theorem missing_nil {i : Input} (h : missing i = []) :
    (∀ code ∈ required i.kind, ∃ o, i.checks.lookup code = some o) ∧ (∀ s ∈ i.sources, ∀ code ∈ requiredOfSource s.web s.registry, ∃ o, s.checks.lookup code = some o) ∧
    (i.kind = .inference → i.premises ≠ []) ∧ (i.kind = .quote ∨ i.kind = .paraphrase → i.sources ≠ []) := by
  simp only [missing, List.append_eq_nil_iff, List.filter_eq_nil_iff, List.flatMap_eq_nil_iff] at h
  obtain ⟨⟨⟨own, sources⟩, premises⟩, evidence⟩ := h
  refine ⟨fun c hc => ?_, fun s hs c hc => ?_, fun k e => ?_, fun k e => ?_⟩
  · have := own c hc; exact Option.isSome_iff_exists.mp (by simpa [Option.isSome_iff_ne_none] using this)
  · have := sources s hs c hc; exact Option.isSome_iff_exists.mp (by simpa [Option.isSome_iff_ne_none] using this)
  · simp [k, e] at premises
  · simp [k, e] at evidence

/-- `Earned`, seen from the results that count. -/
structure Supported (i : Input) : Prop where
  active : i.withdrawn = false
  notRejected : i.decision ≠ some .reject
  statement : i.kind ≠ .authorial
  checks : ∀ code ∈ required i.kind, ∃ o, i.checks.lookup code = some o ∧ o.verdict = .pass
  sources : ∀ s ∈ i.sources, ∀ code ∈ requiredOfSource s.web s.registry, ∃ o, s.checks.lookup code = some o ∧ (o.verdict = .pass ∨ code ∈ s.overrides)
  evidence : i.kind = .quote ∨ i.kind = .paraphrase → i.sources ≠ []
  paraphrase : i.kind = .paraphrase →
    (∀ s ∈ i.sources, s.access = .fullText ∨ (s.access = .abstract ∧ i.allowAbstract = true)) ∧
    (i.decision = some .sign ∨ ∃ o, i.auditorVerdict = some o ∧ o.verdict = .pass)
  inference : i.kind = .inference → i.premises ≠ [] ∧ (∀ p ∈ i.premises, p = .labelled .verified) ∧ i.decision = some .sign

theorem verified_is_supported {i : Input} (h : (label i).label = .verified) : Supported i := by
  have ⟨active, noRefusal, complete, base⟩ := label_verified h
  have ⟨noFail, notRejected, noSourceFail⟩ := refusal_none noRefusal
  have ⟨statement, decided, paraphrase, inference⟩ := branch_verified base
  have ⟨noDoubt, noSourceDoubt⟩ := undecided_nil decided
  have ⟨own, sources, premises, evidence⟩ := missing_nil complete
  exact {
    active, notRejected, statement, evidence
    checks := fun code hc => have ⟨o, e⟩ := own code hc
      have b := required_binding statement code hc
      ⟨o, e, verdict_cases (noFail code b o e) (noDoubt code b o e)⟩
    sources := fun s hs code hc => by
      have ⟨o, e⟩ := sources s hs code hc
      refine ⟨o, e, ?_⟩
      by_cases lifted : code ∈ s.overrides
      · exact .inr lifted
      · have mem : o ∈ standing i := List.mem_flatMap.mpr ⟨s, hs, List.mem_map.mpr ⟨(code, o), List.mem_filter.mpr ⟨mem_of_lookup e, by simpa using lifted⟩, rfl⟩⟩
        exact .inl (verdict_cases (noSourceFail o mem) (noSourceDoubt o mem))
    paraphrase := fun k => ⟨poor_none (paraphrase k).1, (paraphrase k).2⟩
    inference := fun k => ⟨premises k, inference k⟩ }

/-! ## What no decision can change -/

theorem label_of_refusal {i : Input} {r : Labelled} (active : i.withdrawn = false) (h : refusal i = some r) : label i = r := by simp [label, active, h]

/-- A failed invariant rejects the claim, whatever anybody decided. -/
theorem invariant_rejects {i : Input} (active : i.withdrawn = false) {code : Code} (hc : code ∈ binding) {o : Outcome} (e : i.checks.lookup code = some o)
    (failed : o.verdict = .fail) : (label i).label = .rejected := by
  cases f : binding.findSome? (i.has · .fail) with
  | none => exact absurd failed (has_eq_none (List.findSome?_eq_none_iff.mp f code hc) e)
  | some r => rw [label_of_refusal active (r := rejected .D r.reason) (by simp [refusal, f])]; rfl

/-- So does a failed source check that nobody lifted, such as a retraction. -/
theorem source_rejects {i : Input} (active : i.withdrawn = false) {s : Source} (hs : s ∈ i.sources) {code : Code} {o : Outcome} (e : s.checks.lookup code = some o)
    (failed : o.verdict = .fail) (kept : code ∉ s.overrides) : (label i).label = .rejected := by
  have mem : o ∈ standing i := List.mem_flatMap.mpr ⟨s, hs, List.mem_map.mpr ⟨(code, o), List.mem_filter.mpr ⟨mem_of_lookup e, by simpa using kept⟩, rfl⟩⟩
  have some_ : ∃ r, refusal i = some r ∧ r.label = .rejected := by
    simp only [refusal]
    split; · exact ⟨_, rfl, rfl⟩
    split; · exact ⟨_, rfl, rfl⟩
    split; · exact ⟨_, rfl, rfl⟩
    rename_i none_
    exact absurd failed (by simpa using List.find?_eq_none.mp none_ o mem)
  have ⟨r, h, l⟩ := some_
  rw [label_of_refusal active h, l]

/-! ## Several results of one check -/

theorem retraction_kept {known : Outcome} (over : known.over = true) (later : List Result) (code : ∀ r ∈ later, r.code = retraction) (noReversal : ∀ r ∈ later, r.reverses = false) :
    ∃ o, later.foldl next (some known) = some o ∧ o.over = true := by
  induction later generalizing known with
  | nil => exact ⟨known, rfl, over⟩
  | cons r later ih =>
    have rest := fun (o : Outcome) (h : o.over = true) => ih h (fun x hx => code x (.tail _ hx)) fun x hx => noReversal x (.tail _ hx)
    simp only [List.foldl_cons, next, code r (.head _), noReversal r (.head _), Option.any_some, over]
    cases again : r.outcome.over
    · simpa using rest known over
    · simpa using rest r.outcome again

theorem retraction_counts {before later : List Result} {r : Result} (code : r.code = retraction) (over : r.outcome.over = true)
    (noReversal : ∀ x ∈ later, x.code = retraction → x.reverses = false) : ∃ o, counting (before ++ r :: later) retraction = some o ∧ o.over = true := by
  have present : r.outdated = false := by
    have : retraction ∉ ofGlossary ∧ retraction ∉ ofPolicy := by decide
    simp [Result.outdated, code, this]
  have taken : (r.code = retraction && !r.outdated) = true := by simp [code, present]
  simp only [counting, List.filter_append, List.filter_cons, taken, ite_true, List.foldl_append, List.foldl_cons]
  have now : ∀ known, next known r = some r.outcome := fun known => by simp [next, over]
  rw [now]
  exact retraction_kept over _ (fun x hx => by have := (List.mem_filter.mp hx).2; simp at this; exact this.1)
    fun x hx => noReversal x (List.mem_filter.mp hx).1 (by have := (List.mem_filter.mp hx).2; simp at this; exact this.1)

theorem lookup_tally {codes : List Code} {results : List Result} {code : Code} (h : code ∈ codes) : (tally codes results).lookup code = counting results code := by
  induction codes with
  | nil => cases h
  | cons c codes ih =>
    simp only [tally, List.filterMap_cons]
    cases e : counting results c with
    | none =>
      simp only [Option.map_none]
      by_cases same : code = c
      · subst same
        rw [e]
        by_cases again : code ∈ codes
        · exact (ih again).trans e
        · refine List.lookup_eq_none_iff.mpr fun row mem => ?_
          have ⟨c', hc, he⟩ := List.mem_filterMap.mp mem
          have ⟨o, _, eq⟩ := Option.map_eq_some_iff.mp he
          subst eq
          exact bne_iff_ne.mpr fun eq => again (eq ▸ hc)
      · exact ih ((List.mem_cons.mp h).resolve_left same)
    | some o =>
      simp only [Option.map_some, List.lookup_cons]
      by_cases same : code = c
      · subst same; simp [e]
      · have : (code == c) = false := by simpa using same
        simp only [this]
        exact ih ((List.mem_cons.mp h).resolve_left same)

theorem first_answer {audited : Bool} {before later : List Answer} {a : Answer} (failed : ∀ x ∈ before, x.outcome.technical = true) (answer : a.outcome.technical = false) :
    answerOf audited (before ++ a :: later) = answerOf audited [a] := by
  have : (before ++ a :: later).find? (!·.outcome.technical) = some a := by
    rw [List.find?_append, List.find?_eq_none.mpr (fun x hx => by simp [failed x hx])]
    simp [answer]
  simp [answerOf, this, answer]

/-! ## Records -/

theorem inForce_some {decision : Option Decision} {against : Option Text} {answer : Option Answer} {d : Decision} (h : inForce decision against answer = some d) : decision = some d := by
  simp only [inForce] at h
  split at h
  · cases h
  · exact h

theorem inForce_other {decision : Option Decision} {against : Option Text} {answer : Option Answer} (h : decision ≠ some .sign) : inForce decision against answer = decision := by
  simp [inForce, h]

theorem withdrawn_input (r : Record) : r.input.withdrawn = r.withdrawn := by
  have : r.input.decision = some .retract ↔ r.decision = some .retract := by
    by_cases h : r.decision = some .sign
    · simp only [Record.input, inForce, h]; split <;> simp
    · simp only [Record.input, inForce_other h]
  simp only [Input.withdrawn, Record.withdrawn, this]; rfl

theorem answerOf_some {audited : Bool} {answers : List Answer} {a : Answer} (h : answerOf audited answers = some a) :
    audited = true ∧ (a.outcome.verdict = .pass → a.settled = true) ∧ ∃ before later, answers = before ++ a :: later ∧ ∀ x ∈ before, x.outcome.technical = true := by
  have ⟨found, ok⟩ := Option.filter_eq_some_iff.mp h
  have ⟨on, settled⟩ := Bool.and_eq_true_iff.mp ok
  refine ⟨on, fun pass => by simpa [pass] using settled, ?_⟩
  cases e : answers.find? (!·.outcome.technical) with
  | some b =>
    rw [e] at found; cases found
    have ⟨_, before, later, eq, failed⟩ := List.find?_eq_some_iff_append.mp e
    exact ⟨before, later, eq, fun x hx => by simpa using failed x hx⟩
  | none =>
    rw [e] at found
    have ⟨before, eq⟩ := List.getLast?_eq_some_iff.mp found
    exact ⟨before, [], eq, fun x hx => by simpa using List.find?_eq_none.mp e x (eq ▸ List.mem_append_left _ hx)⟩

theorem counts_source {s : SourceRecord} {code : Code} (h : code ∈ s.codes) : s.source.checks.lookup code = counting s.results code := lookup_tally h

theorem required_looked_at {s : SourceRecord} {code : Code} (h : code ∈ requiredOfSource s.web s.registry) : code ∈ s.codes := by
  revert h
  simp only [requiredOfSource, SourceRecord.codes]
  cases s.web <;> cases s.registry <;> simp <;> intro h <;> rcases h with h | h <;> simp [h]

/-- A check is lifted only by a decision that names the result that counts. -/
theorem lifted_names {s : SourceRecord} {code : Code} (h : code ∈ s.source.overrides) (looked : code ∈ s.codes) : ∃ o, counting s.results code = some o ∧ (code, o) ∈ s.overrides := by
  obtain ⟨⟨c, seen⟩, found, rfl⟩ := List.mem_map.mp h
  have ⟨mem, same⟩ := List.mem_filter.mp found
  simp only [decide_eq_true_eq] at same
  exact ⟨seen, (counts_source looked).symm.trans same, mem⟩

theorem supported_of_verified {claims : List Claim} {c : Claim} (h : (labelOf claims c).label = .verified) : ∃ premises, Supported { c.record.input with premises } := by
  unfold labelOf at h
  exact ⟨_, verified_is_supported h⟩

/-- What a verified claim of any kind has. -/
theorem verified_is_earned {claims : List Claim} {c : Claim} (h : (labelOf claims c).label = .verified) : Earned c.record := by
  have ⟨_, e⟩ := supported_of_verified h
  exact {
    active := (withdrawn_input _).symm.trans e.active
    notRejected := fun reject => e.notRejected (by simp only [Record.input]; rw [inForce_other (by simp [reject]), reject])
    statement := e.statement
    checks := fun code hc => have ⟨o, eq, pass⟩ := e.checks code hc
      ⟨o, (lookup_tally (List.mem_append_right _ hc)).symm.trans eq, pass⟩
    sources := fun s hs code hc => by
      have ⟨o, eq, ok⟩ := e.sources s.source (List.mem_map_of_mem hs) code hc
      have looked := required_looked_at hc
      have counts := (counts_source looked).symm.trans eq
      refine ⟨o, counts, ok.imp_right fun lifted => ?_⟩
      have ⟨o', same, named⟩ := lifted_names lifted looked
      rw [counts] at same; cases same; exact named
    evidence := fun k none_ => e.evidence k (by simp [Record.input, none_])
    paraphrase := fun k => by
      have ⟨texts, word⟩ := e.paraphrase k
      refine ⟨fun s hs => texts s.source (List.mem_map_of_mem hs), word.imp inForce_some fun ⟨o, eq, pass⟩ => ?_⟩
      obtain ⟨a, ha, rfl⟩ := Option.map_eq_some_iff.mp eq
      have ⟨on, settled, before, later, eq, failed⟩ := answerOf_some ha
      exact ⟨on, before, a, later, eq, failed, pass, settled pass⟩ }

/-- A failed invariant rejects the claim, whatever anybody decided. -/
theorem failed_check_rejects {claims : List Claim} {c : Claim} (active : c.record.withdrawn = false) {code : Code} (hc : code ∈ binding) {o : Outcome}
    (e : counting c.record.results code = some o) (failed : o.verdict = .fail) : (labelOf claims c).label = .rejected := by
  unfold labelOf
  exact invariant_rejects ((withdrawn_input _).trans active) hc ((lookup_tally (List.mem_append_left _ hc)).trans e) failed

/-- So does a failed source check, unless a person lifted this very result. -/
theorem failed_source_rejects {claims : List Claim} {c : Claim} (active : c.record.withdrawn = false) {s : SourceRecord} (hs : s ∈ c.record.sources) {code : Code} (hc : code ∈ s.codes) {o : Outcome}
    (e : counting s.results code = some o) (failed : o.verdict = .fail) (kept : (code, o) ∉ s.overrides) : (labelOf claims c).label = .rejected := by
  unfold labelOf
  refine source_rejects ((withdrawn_input _).trans active) (List.mem_map_of_mem hs) ((counts_source hc).trans e) failed fun lifted => ?_
  have ⟨o', same, named⟩ := lifted_names lifted hc
  rw [e] at same; cases same; exact kept named

/-- A retraction rejects every claim that cites the work, whatever later checks say, until one says that it was reversed, or a person lifts it. -/
theorem retraction_stays {claims : List Claim} {c : Claim} (active : c.record.withdrawn = false) {s : SourceRecord} (hs : s ∈ c.record.sources) (cited : s.web = false) {before later : List Result} {r : Result}
    (results : s.results = before ++ r :: later) (code : r.code = retraction) (over : r.outcome.over = true)
    (noReversal : ∀ x ∈ later, x.code = retraction → x.reverses = false) (kept : ∀ o, counting s.results retraction = some o → (retraction, o) ∉ s.overrides) : (labelOf claims c).label = .rejected := by
  have ⟨o, counts, still⟩ := retraction_counts (before := before) code over noReversal
  refine failed_source_rejects active hs (code := retraction) (by simp [SourceRecord.codes, cited, retraction]) (results ▸ counts) ?_ (kept o (results ▸ counts))
  simp only [Outcome.over, Bool.and_eq_true, decide_eq_true_eq] at still
  exact still.1

/-- Nothing that the auditor says after its first answer changes a label. -/
theorem asking_again {claims : List Claim} {c : Claim} {before later : List Answer} {a : Answer} (failed : ∀ x ∈ before, x.outcome.technical = true) (answer : a.outcome.technical = false) :
    labelOf claims { c with record := { c.record with answers := before ++ a :: later } } = labelOf claims { c with record := { c.record with answers := [a] } } := by
  have : ({ c.record with answers := before ++ a :: later } : Record).input = ({ c.record with answers := [a] } : Record).input := by simp only [Record.input, first_answer failed answer]
  unfold labelOf
  simp only [this]

/-- Where the first answer was no, a paraphrase is verified only by a signature against that very answer. -/
theorem signature_names {claims : List Claim} {c : Claim} (h : (labelOf claims c).label = .verified) (k : c.record.kind = .paraphrase) (audited : c.record.audited = true)
    {before later : List Answer} {a : Answer} (answers : c.record.answers = before ++ a :: later) (failed : ∀ x ∈ before, x.outcome.technical = true)
    (answer : a.outcome.technical = false) (no : a.outcome.verdict = .fail) : c.record.decision = some .sign ∧ c.record.against = some a.check := by
  have ⟨_, e⟩ := supported_of_verified h
  have counts : answerOf c.record.audited c.record.answers = some a := by rw [audited, answers, first_answer failed answer]; simp [answerOf, answer, no]
  rcases (e.paraphrase k).2 with signed | ⟨o, eq, pass⟩
  · have sign := inForce_some signed
    refine ⟨sign, ?_⟩
    simp only [Record.input, inForce, counts, Option.any_some, no, sign] at signed
    split at signed
    · cases signed
    · rename_i held; simpa using held
  · simp only [Record.input, counts, Option.map_some, Option.some.injEq] at eq
    subst eq; rw [no] at pass; cases pass

/-! ## Premises -/

/-- What the state of a premise says about the premise. -/
theorem premise_verified {claims : List Claim} {c : Claim} (h : (labelOf claims c).label = .verified) (k : c.record.kind = .inference) :
    c.premises ≠ [] ∧ c.record.decision = some .sign ∧
      ∀ id ∈ c.premises, ∃ p, claims.find? (·.id = id) = some p ∧ p.seq < c.seq ∧ p.record.withdrawn = false ∧ (labelOf claims p).label = .verified := by
  unfold labelOf at h
  have ⟨some_, all, signed⟩ := (verified_is_supported h).inference k
  refine ⟨by simpa using some_, inForce_some signed, fun id mem => ?_⟩
  have := all _ (List.mem_map_of_mem mem)
  split at this
  · cases this
  · rename_i p found
    split at this; · cases this
    split at this; · cases this
    rename_i older
    simp only [Premise.labelled.injEq] at this
    exact ⟨p, found, by omega, (verified_is_earned this).active, this⟩

theorem verified_is_founded {claims : List Claim} {c : Claim} (h : (labelOf claims c).label = .verified) : Founded claims c := by
  generalize e : c.seq = n
  induction n using Nat.strongRecOn generalizing c with
  | ind n ih =>
    by_cases k : c.record.kind = .inference
    · have ⟨some_, signed, all⟩ := premise_verified h k
      have pick : ∀ id, id ∈ c.premises → claims.find? (·.id = id) = some ((claims.find? (·.id = id)).getD c) ∧ ((claims.find? (·.id = id)).getD c).seq < c.seq ∧
          ((claims.find? (·.id = id)).getD c).record.withdrawn = false ∧ (labelOf claims ((claims.find? (·.id = id)).getD c)).label = .verified := by
        intro id mem
        have ⟨p, found, rest⟩ := all id mem
        simp only [found, Option.getD_some, true_and]
        exact rest
      exact .inferred (fun id => (claims.find? (·.id = id)).getD c) k signed some_ (k ▸ (verified_is_earned h).checks) (fun id mem => ⟨(pick id mem).1, (pick id mem).2.1, (pick id mem).2.2.1⟩)
        (fun id mem => ih _ (e ▸ (pick id mem).2.1) (pick id mem).2.2.2 rfl)
    · exact .direct k (verified_is_earned h)

end Keraia.Label
