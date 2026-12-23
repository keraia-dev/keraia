-- SPDX-License-Identifier: AGPL-3.0-only
import Keraia.Model.Anchor

namespace Keraia.Anchor

/-! ## Folding a text in pieces -/

/-- Whether the text, continued after `after`, ends in whitespace. -/
def endsSpace (after : Bool) : Text → Bool
  | [] => after
  | c :: r => endsSpace (isSpace c) r

theorem collapse_append (a b : Text) : (start : Nat) → (after : Bool) →
    collapse start after (a ++ b) = collapse start after a ++ collapse (start + a.length) (endsSpace after a) b := by
  induction a with
  | nil => intros; rfl
  | cons c a ih =>
    intro start after
    have shift : start + 1 + a.length = start + (a.length + 1) := by omega
    simp only [List.cons_append, collapse, List.length_cons, endsSpace]
    cases h : isSpace c <;> cases after <;> simp [ih, shift]

theorem collapse_shift (t : Text) : (start : Nat) → (after : Bool) → (collapse start after t).map Prod.fst = (collapse 0 after t).map Prod.fst := by
  induction t with
  | nil => intros; rfl
  | cons c t ih =>
    intro start after
    simp only [collapse]
    cases h : isSpace c <;> cases after <;> simp [ih (start + 1), ih 1]

theorem collapse_cons_solid {c : Char} (solid : isSpace c = false) (start : Nat) (after : Bool) (r : Text) :
    collapse start after (c :: r) = (c, start) :: collapse (start + 1) false r := by simp [collapse, solid]

/-- Where a character that is not whitespace stands in the folded text, the text itself can be cut. -/
theorem collapse_cut {c : Char} (solid : isSpace c = false) : {t : Text} → {start s : Nat} → {after : Bool} → {x y : List (Char × Nat)} →
    collapse start after t = x ++ (c, s) :: y →
    ∃ u v, t = u ++ c :: v ∧ s = start + u.length ∧ x = collapse start after u ∧ y = collapse (s + 1) false v
  | [], _, _, _, x, _, h => by cases x <;> simp [collapse] at h
  | d :: t, start, s, after, x, y, h => by
    have blank : isSpace ' ' = true := by decide
    simp only [collapse] at h
    cases hd : isSpace d
    · simp only [hd, Bool.false_eq_true, ite_false] at h
      cases x with
      | nil => simp at h; obtain ⟨⟨rfl, rfl⟩, rfl⟩ := h; exact ⟨[], t, rfl, by simp, rfl, rfl⟩
      | cons p x =>
        simp at h; obtain ⟨rfl, h⟩ := h
        have ⟨u, v, e, es, ex, ey⟩ := collapse_cut solid h
        exact ⟨d :: u, v, by simp [e], by simp [es]; omega, by simp [collapse, hd, ex], ey⟩
    · cases after
      · simp only [hd, ite_true, Bool.false_eq_true, ite_false] at h
        cases x with
        | nil => simp at h; obtain ⟨⟨rfl, _⟩, _⟩ := h; simp [solid] at blank
        | cons p x =>
          simp at h; obtain ⟨rfl, h⟩ := h
          have ⟨u, v, e, es, ex, ey⟩ := collapse_cut solid h
          exact ⟨d :: u, v, by simp [e], by simp [es]; omega, by simp [collapse, hd, ex], ey⟩
      · simp only [hd, ite_true] at h
        have ⟨u, v, e, es, ex, ey⟩ := collapse_cut solid h
        exact ⟨d :: u, v, by simp [e], by simp [es]; omega, by simp [collapse, hd, ex], ey⟩

theorem collapse_eq_nil {t : Text} {start : Nat} (h : collapse start false t = []) : t = [] := by
  cases t with
  | nil => rfl
  | cons c t => simp only [collapse] at h; split at h <;> simp at h

theorem collapse_places (t : Text) : (start : Nat) → (after : Bool) → ∀ p ∈ collapse start after t, start ≤ p.2 ∧ p.2 < start + t.length := by
  induction t with
  | nil => simp [collapse]
  | cons c t ih =>
    intro start after p h
    have next := ih (start + 1) (isSpace c) p
    simp only [collapse] at h
    simp only [List.length_cons]
    cases hc : isSpace c <;> cases after <;> simp [hc] at h next <;>
      first
      | (rcases h with rfl | h
         · exact ⟨Nat.le_refl _, by simp⟩
         · have := next h; omega)
      | (have := next h; omega)

theorem collapse_ascending (t : Text) : (start : Nat) → (after : Bool) → (collapse start after t).Pairwise (·.2 < ·.2) := by
  induction t with
  | nil => simp [collapse]
  | cons c t ih =>
    intro start after
    have later : ∀ b, ∀ p ∈ collapse (start + 1) b t, start < p.2 := fun b p h => by have := collapse_places t _ b p h; omega
    simp only [collapse]
    cases isSpace c <;> cases after <;> simp [ih, List.pairwise_cons] <;> exact fun a b h => later _ (a, b) h

/-! ## Parts of anchors -/

/-- Neither end is whitespace, and there is something in between. -/
structure Solid (p : Text) : Prop where
  first : ∃ c r, p = c :: r ∧ isSpace c = false
  last : ∃ r d, p = r ++ [d] ∧ isSpace d = false

theorem tidy_solid {t : Text} (h : tooShort (tidy t) = false) : Solid (tidy t) := by
  have some_ : tidy t ≠ [] := by intro e; simp [e, tooShort] at h
  let m := (folded t).dropWhile isSpace
  have e : tidy t = (m.reverse.dropWhile isSpace).reverse := rfl
  constructor
  · have pre : tidy t <+: m := by
      have := List.reverse_prefix.mpr (List.dropWhile_suffix (l := m.reverse) isSpace)
      rwa [List.reverse_reverse] at this
    obtain ⟨rest, pre⟩ := pre
    cases ht : tidy t with
    | nil => exact absurd ht some_
    | cons c r =>
      refine ⟨c, r, rfl, ?_⟩
      have := List.head?_dropWhile_not isSpace (folded t)
      rw [show List.dropWhile isSpace (folded t) = m from rfl, ← pre, ht] at this
      simpa using this
  · cases hr : m.reverse.dropWhile isSpace with
    | nil => rw [e, hr] at some_; simp at some_
    | cons d r =>
      refine ⟨r.reverse, d, by rw [e, hr]; simp, ?_⟩
      have := List.head?_dropWhile_not isSpace m.reverse
      rw [hr] at this; simpa using this

theorem mem_occurrences {chars part : Text} {after i : Nat} :
    i ∈ occurrences chars part after ↔ after ≤ i ∧ i + part.length ≤ chars.length ∧ part <+: chars.drop i := by
  simp only [occurrences, List.mem_filter, List.mem_range, Bool.and_eq_true, decide_eq_true_eq, List.isPrefixOf_iff_prefix]
  constructor
  · rintro ⟨a, b, c⟩
    have := c.length_le
    simp at this
    by_cases h : part.length = 0
    · exact ⟨b, by omega, c⟩
    · exact ⟨b, by omega, c⟩
  · rintro ⟨a, b, c⟩; exact ⟨by omega, a, c⟩

/-- A slice that reads like the part is one of the occurrences, and `spanAt` leads back to the slice. -/
theorem place_of_slice {text p : Text} {s : Span} (solid : Solid p) (within : s.stop ≤ text.length) (h : folded (slice text s) = p) :
    ∃ i, i ∈ occurrences (folded text) p ∧ spanAt (collapse 0 false text) i p.length = some s := by
  obtain ⟨c, r, ec, sc⟩ := solid.first
  obtain ⟨r', d, ed, sd⟩ := solid.last
  let u := text.take s.start
  let v := slice text s
  let w := text.drop s.stop
  have cv : (collapse 0 false v).map Prod.fst = p := h
  have some_ : v ≠ [] := by rintro e; rw [e] at cv; simp [collapse, ec] at cv
  have ordered : s.start < s.stop := by
    refine Decidable.byContradiction fun n => some_ ?_
    simp [v, slice, show s.stop - s.start = 0 by omega]
  have lu : u.length = s.start := by simp [u]; omega
  have lv : v.length = s.stop - s.start := by simp [v, slice]; omega
  have parts : text = u ++ (v ++ w) := by
    have : text.drop s.start = v ++ w := by
      have := List.take_append_drop (s.stop - s.start) (text.drop s.start)
      rw [List.drop_drop, show s.start + (s.stop - s.start) = s.stop by omega] at this
      exact this.symm
    rw [← this]; exact (List.take_append_drop _ _).symm
  -- the slice, folded in its place
  have places : (collapse s.start false v).map Prod.fst = p := by rw [collapse_shift]; exact cv
  have ⟨c', e1⟩ : ∃ y, collapse s.start false v = (c, s.start) :: y ∧ ∃ v', v = c :: v' := by
    cases hv : collapse s.start false v with
    | nil => rw [hv, ec] at places; simp at places
    | cons q y =>
      obtain ⟨q1, q2⟩ := q
      rw [hv, ec] at places; simp at places
      obtain ⟨rfl, _⟩ := places
      have ⟨u', v', e, es, ex, _⟩ := collapse_cut sc (x := []) hv
      have := collapse_eq_nil ex.symm
      subst this
      exact ⟨y, by simp at es; rw [es], v', by simpa using e⟩
  obtain ⟨first, v', hv'⟩ := e1
  have ⟨x, last⟩ : ∃ x, collapse s.start false v = x ++ [(d, s.stop - 1)] := by
    have ⟨x, q, hq⟩ : ∃ x q, collapse s.start false v = x ++ [q] := by
      have : collapse s.start false v ≠ [] := by rw [first]; simp
      exact ⟨_, _, (List.dropLast_concat_getLast this).symm⟩
    obtain ⟨q1, q2⟩ := q
    rw [hq, ed] at places
    simp at places
    obtain ⟨_, rfl⟩ := places
    have ⟨u', t, e, es, _, ey⟩ := collapse_cut sd (y := []) hq
    have := collapse_eq_nil ey.symm
    subst this
    refine ⟨x, ?_⟩
    have : v.length = u'.length + 1 := by rw [e]; simp
    rw [hq, show q2 = s.stop - 1 by omega]
  -- the whole text, folded
  have any (b : Bool) : collapse s.start b v = collapse s.start false v := by rw [hv', collapse_cons_solid sc, collapse_cons_solid sc]
  let U := collapse 0 false u
  let V := collapse s.start false v
  have ⟨W, whole⟩ : ∃ W, collapse 0 false text = U ++ (V ++ W) := by
    refine ⟨collapse (s.start + v.length) (endsSpace (endsSpace false u) v) w, ?_⟩
    rw [parts, collapse_append, collapse_append, Nat.zero_add, lu, any]
  have lp : p.length = V.length := by rw [← places]; simp [V]
  refine ⟨U.length, mem_occurrences.mpr ⟨Nat.zero_le _, ?_, ?_⟩, ?_⟩
  · simp only [folded, whole, List.length_map, List.length_append]; omega
  · simp only [folded, whole, List.map_append]
    rw [List.drop_append_of_le_length (by simp), List.drop_of_length_le (by simp), ← places]
    exact List.prefix_append _ _
  · have a : (collapse 0 false text)[U.length]? = some (c, s.start) := by
      rw [whole, List.getElem?_append_right (Nat.le_refl _), Nat.sub_self, show V = _ from first]; rfl
    have b : (collapse 0 false text)[U.length + p.length - 1]? = some (d, s.stop - 1) := by
      have : 0 < V.length := by rw [show V = _ from first]; simp
      rw [whole, List.getElem?_append_right (by omega), List.getElem?_append_left (by omega), show U.length + p.length - 1 - U.length = V.length - 1 by omega, show V = _ from last]
      simp
    simp only [spanAt, a, b, bind, Option.bind]
    exact congrArg some (by cases s; simp at ordered ⊢; omega)

/-- An occurrence of the part is a slice of the text that reads like it. -/
theorem slice_of_place {text p : Text} {after i : Nat} (solid : Solid p) (h : i ∈ occurrences (folded text) p after) :
    ∃ s, spanAt (collapse 0 false text) i p.length = some s ∧ s.start < s.stop ∧ s.stop ≤ text.length ∧ folded (slice text s) = p := by
  obtain ⟨c, r, ec, sc⟩ := solid.first
  obtain ⟨r', d, ed, sd⟩ := solid.last
  obtain ⟨_, fits, rest, pre⟩ := mem_occurrences.mp h
  let C := collapse 0 false text
  let P := (C.drop i).take p.length
  have hP : P.map Prod.fst = p := by
    rw [List.map_take, List.map_drop]
    show List.take p.length ((folded text).drop i) = p
    rw [← pre]; simp
  have cut : C = C.take i ++ (P ++ C.drop (i + p.length)) := by
    have := List.take_append_drop p.length (C.drop i)
    rw [List.drop_drop] at this
    rw [show P ++ C.drop (i + p.length) = C.drop i from this, List.take_append_drop]
  have li : (C.take i).length = i := by simp only [folded, List.length_map] at fits; simp [C]; omega
  have lp : P.length = p.length := by rw [← hP]; simp
  have pos : 0 < p.length := by rw [ec]; simp
  cases hQ : P with
  | nil => rw [hQ] at lp; simp at lp; omega
  | cons q Q =>
    obtain ⟨c', a⟩ := q
    have : c' = c := by rw [hQ, ec] at hP; simp at hP; exact hP.1
    subst this
    rw [hQ] at cut
    have ⟨u, v, et, ea, _, ev⟩ := collapse_cut sc (x := C.take i) cut
    have getFirst : C[i]? = some (c', a) := by
      rw [cut, List.getElem?_append_right (by omega), li, Nat.sub_self]; rfl
    rcases List.eq_nil_or_concat Q with rfl | ⟨Q', q, rfl⟩
    · -- one character
      have one : p = [c'] := by rw [← hP, hQ]; rfl
      refine ⟨⟨a, a + 1⟩, ?_, by simp, ?_, ?_⟩
      · simp [spanAt, one, show (collapse 0 false text)[i]? = some (c', a) from getFirst]
      · simp [et]; omega
      · simp [slice, et, show a = u.length by omega, one, folded, collapse, sc]
    · obtain ⟨d', b⟩ := q
      have last : p = (c' :: Q'.map Prod.fst) ++ [d'] := by rw [← hP, hQ]; simp
      have : d' = d := by have := last.symm.trans ed; exact (List.append_inj_right' this rfl |> List.cons.inj).1
      subst this
      have ev : collapse (a + 1) false v = Q' ++ (d', b) :: C.drop (i + p.length) := by simpa using ev.symm
      have ⟨u2, w, ev', eb, eq, _⟩ := collapse_cut sd ev
      have getLast : C[i + p.length - 1]? = some (d', b) := by
        have lQ : p.length = Q'.length + 2 := by rw [last]; simp
        rw [cut, List.getElem?_append_right (by omega), li, show i + p.length - 1 - i = Q'.length + 1 by omega]
        simp
      have ls : text.length = u.length + (1 + (u2.length + (1 + w.length))) := by rw [et, ev']; simp; omega
      refine ⟨⟨a, b + 1⟩, ?_, by simp; omega, by simp; omega, ?_⟩
      · simp [spanAt, show (collapse 0 false text)[i]? = some (c', a) from getFirst, show (collapse 0 false text)[i + p.length - 1]? = some (d', b) from getLast]
      · have piece : slice text ⟨a, b + 1⟩ = c' :: (u2 ++ [d']) := by
          simp only [slice, et, ev']
          rw [show a = u.length by omega, List.drop_append_of_le_length (Nat.le_refl _), List.drop_length, List.nil_append,
            show b + 1 - u.length = (c' :: (u2 ++ [d'])).length by simp; omega,
            show c' :: (u2 ++ d' :: w) = (c' :: (u2 ++ [d'])) ++ w by simp, List.take_left']
          rfl
        rw [piece, folded, collapse_cons_solid sc, collapse_append, collapse_cons_solid sd, last, eq, List.map_cons, List.map_append,
          collapse_shift u2 (0 + 1), collapse_shift u2 (a + 1)]
        simp [collapse]

/-! ## What `locate` returns -/

theorem spanAt_length {text p : Text} {i : Nat} {s t : Span} (a : spanAt (collapse 0 false text) i p.length = some s)
    (b : spanAt (collapse 0 false text) i p.length = some t) : s = t := by rw [a] at b; exact Option.some.inj b

/-- A part that occurs once in the folded text is one slice of the text, and no other slice reads like it. -/
theorem only_place {text p : Text} {i : Nat} {s : Span} (solid : Solid p) (once : occurrences (folded text) p = [i])
    (at_ : spanAt (collapse 0 false text) i p.length = some s) :
    s.start < s.stop ∧ s.stop ≤ text.length ∧ folded (slice text s) = p ∧
    ∀ t : Span, t.stop ≤ text.length → folded (slice text t) = p → t = s := by
  have ⟨s', e, a, b, c⟩ := slice_of_place (text := text) (i := i) solid (after := 0) (by rw [once]; simp)
  cases spanAt_length at_ e
  refine ⟨a, b, c, fun t within reads => ?_⟩
  have ⟨j, hj, ej⟩ := place_of_slice solid within reads
  rw [once] at hj
  cases List.mem_singleton.mp hj
  exact spanAt_length ej at_

theorem locate_exact {inside : Nat → Bool} {text a : Text} {s : Span} (h : locate inside text (.exact a) = .ok s) :
    s.start < s.stop ∧ s.stop ≤ text.length ∧ folded (slice text s) = tidy a ∧
    ∀ t : Span, t.stop ≤ text.length → folded (slice text t) = tidy a → t = s := by
  simp only [locate] at h
  split at h <;> try contradiction
  rename_i long
  simp only [Option.any_none, Bool.or_false, Bool.not_eq_true] at long
  split at h <;> try contradiction
  rename_i i once
  split at h <;> try contradiction
  · rename_i head at_ _
    split at h <;> try contradiction
    cases h
    exact only_place (tidy_solid long) once at_

theorem places_ascending {text : Text} {i j : Nat} {p q : Char × Nat} (hi : (collapse 0 false text)[i]? = some p) (hj : (collapse 0 false text)[j]? = some q) :
    i < j ↔ p.2 < q.2 := by
  have ⟨li, ei⟩ := List.getElem?_eq_some_iff.mp hi
  have ⟨lj, ej⟩ := List.getElem?_eq_some_iff.mp hj
  have asc := List.pairwise_iff_getElem.mp (collapse_ascending text 0 false)
  subst ei ej
  constructor
  · exact asc i j li lj
  · intro h
    refine Decidable.byContradiction fun n => ?_
    by_cases e : i = j
    · subst e; omega
    · have := asc j i lj li (by omega); omega

theorem spanAt_some {text : Text} {i n : Nat} {s : Span} (h : spanAt (collapse 0 false text) i n = some s) :
    ∃ c d, (collapse 0 false text)[i]? = some (c, s.start) ∧ ∃ last, (collapse 0 false text)[i + n - 1]? = some (d, last) ∧ s.stop = last + 1 := by
  simp only [spanAt, bind, Option.bind_eq_some_iff] at h
  obtain ⟨⟨c, a⟩, ha, ⟨d, b⟩, hb, e⟩ := h
  cases e
  exact ⟨c, d, ha, b, hb, rfl⟩

/-- `m` is where the first part ends and `n` where the last one begins. -/
theorem locate_range {inside : Nat → Bool} {text a b : Text} {s : Span} (h : locate inside text (.range a b) = .ok s) :
    ∃ m n, s.start < m ∧ m ≤ n ∧ n < s.stop ∧ s.stop ≤ text.length ∧
      folded (slice text ⟨s.start, m⟩) = tidy a ∧ (∀ t : Span, t.stop ≤ text.length → folded (slice text t) = tidy a → t = ⟨s.start, m⟩) ∧
      folded (slice text ⟨n, s.stop⟩) = tidy b ∧ (∀ t : Span, m ≤ t.start → t.stop ≤ text.length → folded (slice text t) = tidy b → n ≤ t.start) := by
  simp only [locate] at h
  split at h <;> try contradiction
  rename_i long
  simp only [Option.any_some, Bool.or_eq_true, not_or, Bool.not_eq_true] at long
  split at h <;> try contradiction
  rename_i i once
  split at h <;> try contradiction
  rename_i head last at_ e
  cases e
  split at h <;> try contradiction
  rename_i j more ends
  split at h <;> try contradiction
  rename_i tail tail_
  split at h <;> try contradiction
  cases h
  have solidA := tidy_solid long.1
  have solidB := tidy_solid long.2
  have posA : 0 < (tidy a).length := by have ⟨c, r, e, _⟩ := solidA.first; rw [e]; simp
  have ⟨a1, a2, a3, a4⟩ := only_place solidA once at_
  have mem : j ∈ occurrences (folded text) (tidy b) (i + (tidy a).length) := by
    show j ∈ occurrences ((collapse 0 false text).map Prod.fst) _ _; rw [ends]; simp
  have ⟨t', e, b1, b2, b3⟩ := slice_of_place solidB mem
  cases spanAt_length tail_ e
  have ⟨_, _, _, lastA, hA, stopA⟩ := spanAt_some at_
  have ⟨_, _, hB, _⟩ := spanAt_some tail_
  refine ⟨head.stop, tail.start, a1, ?_, b1, b2, a3, a4, b3, fun t after within reads => ?_⟩
  · have := (places_ascending hA hB).mp (by have := (mem_occurrences.mp mem).1; omega)
    simp at this; omega
  · have ⟨k, hk, ek⟩ := place_of_slice solidB within reads
    have ⟨_, _, hT, _⟩ := spanAt_some ek
    have late : i + (tidy a).length ≤ k := by
      have := (places_ascending hA hT).mpr (by simp; omega)
      omega
    have : k ∈ occurrences (folded text) (tidy b) (i + (tidy a).length) :=
      have ⟨_, y, z⟩ := mem_occurrences.mp hk
      mem_occurrences.mpr ⟨late, y, z⟩
    have order : j ≤ k := by
      have sorted : (occurrences (folded text) (tidy b) (i + (tidy a).length)).Pairwise (· < ·) := List.Pairwise.filter _ List.pairwise_lt_range
      rw [show occurrences (folded text) (tidy b) (i + (tidy a).length) = j :: more from ends] at this sorted
      rcases List.mem_cons.mp this with rfl | h
      · exact Nat.le_refl _
      · exact Nat.le_of_lt (List.rel_of_pairwise_cons sorted h)
    refine Decidable.byContradiction fun n => ?_
    have := (places_ascending hT hB).mpr (by simp; omega)
    omega

theorem slice_infix (t : Text) (s : Span) : slice t s <:+: t :=
  ((List.take_prefix _ _).isInfix).trans (List.drop_suffix _ _).isInfix

/-- An anchor that is long enough and fits one slice is found, unless a cut would split a word. -/
theorem locate_finds {inside : Nat → Bool} {text a : Text} {s : Span} (long : tooShort (tidy a) = false) (within : s.stop ≤ text.length)
    (reads : folded (slice text s) = tidy a) (only : ∀ t : Span, t.stop ≤ text.length → folded (slice text t) = tidy a → t = s)
    (clean : inside s.start = false ∧ inside s.stop = false) : locate inside text (.exact a) = .ok s := by
  have solid := tidy_solid long
  have pos : 0 < (tidy a).length := by have ⟨c, r, e, _⟩ := solid.first; rw [e]; simp
  have ⟨i, hi, ei⟩ := place_of_slice solid within reads
  have once : occurrences (folded text) (tidy a) = [i] := by
    have all : ∀ j ∈ occurrences (folded text) (tidy a), j = i := fun j hj => by
      have ⟨t, ej, _, tw, tr⟩ := slice_of_place solid hj
      cases only t tw tr
      have ⟨_, _, p, _⟩ := spanAt_some ei
      have ⟨_, _, q, _⟩ := spanAt_some ej
      have x := places_ascending p q
      have y := places_ascending q p
      simp at x y; omega
    have sorted : (occurrences (folded text) (tidy a)).Pairwise (· < ·) := List.Pairwise.filter _ List.pairwise_lt_range
    match hl : occurrences (folded text) (tidy a) with
    | [] => rw [hl] at hi; simp at hi
    | [j] => rw [hl] at all; rw [all j (by simp)]
    | j :: k :: r =>
      rw [hl] at all sorted
      have := all j (by simp); have := all k (by simp)
      have := List.rel_of_pairwise_cons sorted (List.mem_cons_self (a := k)); omega
  simp only [locate, long, Option.any_none, Bool.or_false, Bool.false_eq_true, ite_false]
  rw [show occurrences ((collapse 0 false text).map Prod.fst) (tidy a) = [i] from once]
  simp [ei, clean]

/-! ## The words at the place of an anchor agree with it -/

theorem slice_length {t : Text} {s : Span} (within : s.stop ≤ t.length) : (slice t s).length = s.stop - s.start := by
  simp only [slice, List.length_take, List.length_drop]; omega

theorem slice_append {t : Text} {a b c : Nat} (h₁ : a ≤ b) (h₂ : b ≤ c) : slice t ⟨a, c⟩ = slice t ⟨a, b⟩ ++ slice t ⟨b, c⟩ := by
  simp only [slice]
  rw [show c - a = (b - a) + (c - b) by omega, List.take_add, List.drop_drop, show a + (b - a) = b by omega]

theorem tidy_of_solid {t : Text} (h : Solid (folded t)) : tidy t = folded t := by
  obtain ⟨c, r, first, sc⟩ := h.first
  obtain ⟨r', d, last, sd⟩ := h.last
  have e : (folded t).dropWhile isSpace = folded t := by rw [first]; simp [sc]
  simp only [tidy, e]
  rw [last]; simp [sd]

theorem folded_append_left (a b : Text) : folded a <+: folded (a ++ b) := by
  simp only [folded, collapse_append, List.map_append]
  exact List.prefix_append _ _

/-- A text that starts with a character other than whitespace folds the same way after any other text. -/
theorem folded_append_right {a b : Text} (h : Solid (folded b)) : folded b <:+ folded (a ++ b) := by
  obtain ⟨c, r, first, sc⟩ := h.first
  have ⟨b', hb⟩ : ∃ b', b = c :: b' := by
    cases b with
    | nil => simp [folded, collapse] at first
    | cons d b' =>
      cases sd : isSpace d
      · simp [folded, collapse, sd] at first; exact ⟨b', by rw [first.1]⟩
      · simp [folded, collapse, sd] at first; rw [← first.1] at sc; exact absurd sc (by decide)
  have same : ∀ start after, (collapse start after b).map Prod.fst = folded b := by
    intro start after
    rw [hb, folded, collapse_cons_solid sc, collapse_cons_solid sc, List.map_cons, List.map_cons, collapse_shift b' (start + 1), collapse_shift b' (0 + 1)]
  have parts : folded (a ++ b) = folded a ++ folded b := by
    simp only [folded, collapse_append, List.map_append]
    exact congrArg (_ ++ ·) (same _ _)
  exact parts ▸ List.suffix_append _ _

theorem located_agrees {inside : Nat → Bool} {text : Text} {a : Anchor} {s : Span} (h : locate inside text a = .ok s) : agrees (slice text s) a = true := by
  cases a with
  | exact p =>
    have ⟨_, _, reads, _⟩ := locate_exact h
    have solid : Solid (tidy p) := by
      simp only [locate] at h
      split at h <;> try contradiction
      rename_i long
      exact tidy_solid (by simpa using long)
    simp only [agrees, decide_eq_true_eq]
    rw [tidy_of_solid (by rw [reads]; exact solid), reads]
  | range p q =>
    have ⟨m, n, h₁, h₂, h₃, _, first, _, last, _⟩ := locate_range h
    have ⟨solidP, solidQ⟩ : Solid (tidy p) ∧ Solid (tidy q) := by
      simp only [locate] at h
      split at h <;> try contradiction
      rename_i long
      simp only [Option.any_some, Bool.or_eq_true, not_or, Bool.not_eq_true] at long
      exact ⟨tidy_solid long.1, tidy_solid long.2⟩
    have parts : slice text s = slice text ⟨s.start, m⟩ ++ slice text ⟨m, s.stop⟩ := slice_append (t := text) (by omega) (by omega)
    have parts' : slice text s = slice text ⟨s.start, n⟩ ++ slice text ⟨n, s.stop⟩ := slice_append (t := text) (by omega) (by omega)
    have pre : tidy p <+: folded (slice text s) := by rw [parts, ← first]; exact folded_append_left _ _
    have suf : tidy q <:+ folded (slice text s) := by
      rw [parts']
      have := folded_append_right (a := slice text ⟨s.start, n⟩) (b := slice text ⟨n, s.stop⟩) (by rw [last]; exact solidQ)
      rwa [last] at this
    have solid : Solid (folded (slice text s)) := by
      obtain ⟨c, r, e, sc⟩ := solidP.first
      obtain ⟨r', d, e', sd⟩ := solidQ.last
      obtain ⟨u, hu⟩ := pre
      obtain ⟨v, hv⟩ := suf
      exact ⟨⟨c, r ++ u, by rw [← hu, e]; simp, sc⟩, ⟨v ++ r', d, by rw [← hv, e']; simp, sd⟩⟩
    simp only [agrees, Bool.and_eq_true, List.isPrefixOf_iff_prefix, List.isSuffixOf_iff_suffix, tidy_of_solid solid]
    exact ⟨pre, suf⟩

end Keraia.Anchor
