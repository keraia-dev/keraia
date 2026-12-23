-- SPDX-License-Identifier: AGPL-3.0-only
import Keraia.Model.Latex
import Keraia.Proof.Lookup

namespace Keraia.Latex

theorem run_append (a b : Text) : (s : State) → run s (a ++ b) = ((run s a).1 ++ (run (run s a).2 b).1, (run (run s a).2 b).2) := by
  induction a with
  | nil => intro s; simp [run]
  | cons c a ih => intro s; simp [run, ih]

theorem depth_append (a b : List Token) : (d : Nat) → depth d (a ++ b) = (depth d a).bind (depth · b) := by
  induction a with
  | nil => intro d; simp [depth]
  | cons t a ih =>
    intro d
    simp only [List.cons_append, depth]
    cases move d t <;> simp [ih]

/-- What a text does inside a group it does not know about: it leaves the depth as it was. -/
theorem depth_shift (ts : List Token) : (d e k : Nat) → depth d ts = some e → depth (d + k) ts = some (e + k) := by
  induction ts with
  | nil => intro d e k h; simp [depth] at h ⊢; omega
  | cons t ts ih =>
    intro d e k h
    simp only [depth, Option.bind_eq_some_iff] at h ⊢
    obtain ⟨m, hm, h⟩ := h
    refine ⟨m + k, ?_, ih m e k h⟩
    simp only [move] at hm ⊢
    repeat' split at hm
    all_goals simp_all <;> omega

/-! ## Closed pieces -/

/-- The meaning of `closed`. -/
structure Closed (piece : Text) : Prop where
  harmless : ∀ t ∈ (run .text piece).1, harmless t = true
  balanced : depth 0 (run .text piece).1 = some 0
  complete : (run .text piece).2 = .text

theorem closed_iff {piece : Text} : closed piece = true ↔ Closed piece := by
  simp only [closed, Bool.and_eq_true, List.all_eq_true, beq_iff_eq]
  exact ⟨fun ⟨⟨a, b⟩, c⟩ => ⟨a, b, c⟩, fun ⟨a, b, c⟩ => ⟨⟨a, b⟩, c⟩⟩

theorem Closed.nil : Closed [] := ⟨by simp [run], rfl, rfl⟩

theorem Closed.append {a b : Text} (ha : Closed a) (hb : Closed b) : Closed (a ++ b) := by
  have tokens : (run .text (a ++ b)).1 = (run .text a).1 ++ (run .text b).1 := by simp [run_append, ha.complete]
  constructor
  · intro t h
    rw [tokens, List.mem_append] at h
    exact h.elim (ha.harmless t) (hb.harmless t)
  · rw [tokens, depth_append, ha.balanced]; exact hb.balanced
  · simp [run_append, ha.complete, hb.complete]

theorem Closed.flatten {ps : List Text} (h : ∀ p ∈ ps, Closed p) : Closed ps.flatten := by
  induction ps with
  | nil => exact .nil
  | cons p ps ih => rw [List.flatten_cons]; exact (h p (by simp)).append (ih fun q hq => h q (by simp [hq]))

/-- What may stand between braces: a closed piece, or a command whose name the brace ends. -/
def Fits (inner : Text) : Prop := ∃ ts, run .text (inner ++ ['}']) = (ts ++ [.char '}'], .text) ∧ (∀ t ∈ ts, harmless t = true) ∧ depth 0 ts = some 0

theorem Closed.fits {t : Text} (h : Closed t) : Fits t := ⟨(run .text t).1, by simp [run_append, h.complete, run, step, plain], h.harmless, h.balanced⟩

/-- `\\name{` … `}` and `{` … `}`. -/
theorem enclosed {opening inner : Text} {front : List Token} (o : run .text opening = (front ++ [.char '{'], .text)) (ok : ∀ t ∈ front, harmless t = true ∧ t ≠ .char '{' ∧ t ≠ .char '}')
    (fits : Fits inner) : Closed (opening ++ (inner ++ ['}'])) := by
  obtain ⟨ts, r, good, balanced⟩ := fits
  have whole : run .text (opening ++ (inner ++ ['}'])) = (front ++ .char '{' :: (ts ++ [.char '}']), .text) := by rw [run_append, o]; simp [r]
  have flat : depth 0 front = some 0 := by
    clear o whole
    induction front with
    | nil => rfl
    | cons t front ih =>
      have := ok t (by simp)
      simp [depth, move, this.2.1, this.2.2, ih fun t h => ok t (by simp [h])]
  constructor
  · rw [whole]; intro t h
    simp only [List.mem_append, List.mem_cons, List.not_mem_nil, or_false] at h
    rcases h with h | rfl | h | rfl
    · exact (ok t h).1
    · rfl
    · exact good t h
    · rfl
  · rw [whole, depth_append, flat]
    have := depth_shift _ _ _ 1 balanced
    simp [depth, move, depth_append, this]
  · rw [whole]

/-! ## Every character becomes a closed piece -/

theorem run_plain {t : Text} (h : ∀ c ∈ t, c ≠ '\\' ∧ c ≠ '^') : run .text t = (t.map .char, .text) := by
  induction t with
  | nil => rfl
  | cons c t ih => simp [run, step, plain, h c (by simp), ih fun c hc => h c (by simp [hc])]

theorem depth_plain {t : Text} (h : ∀ c ∈ t, c ≠ '{' ∧ c ≠ '}') (d : Nat) : depth d (t.map .char) = some d := by
  induction t with
  | nil => rfl
  | cons c t ih => simp [depth, move, h c (by simp), ih fun c hc => h c (by simp [hc])]

/-- Characters that stand for themselves. -/
theorem closed_plain {t : Text} (h : ∀ c ∈ t, c ∉ '{' :: '}' :: special ∧ 0x20 ≤ c.toNat ∧ c.toNat < 0x7F) : Closed t := by
  have r := run_plain (t := t) fun c hc => ⟨fun e => (h c hc).1 (by subst e; decide), fun e => (h c hc).1 (by subst e; decide)⟩
  constructor
  · rw [r]; intro tok ht
    obtain ⟨c, hc, rfl⟩ := List.mem_map.mp ht
    have ⟨a, b, d⟩ := h c hc
    simp only [List.mem_cons, not_or] at a
    simp [harmless, a, b, d]
  · rw [r]; exact depth_plain (fun c hc => ⟨fun e => (h c hc).1 (by simp [e]), fun e => (h c hc).1 (by simp [e])⟩) 0
  · rw [r]

theorem digits16_plain (n : Nat) : ∀ c ∈ digits16 n, c ∈ t!"0123456789ABCDEF" := by
  have digits : ∀ n, ∀ c ∈ Nat.toDigits 16 n, ∃ d < 16, c = Nat.digitChar d := by
    intro n
    induction n using Nat.strongRecOn with
    | ind n ih =>
      intro c h
      rw [Nat.toDigits_eq_ite (by decide)] at h
      split at h
      · exact ⟨n, by omega, by simpa using h⟩
      · rcases List.mem_append.mp h with h | h
        · exact ih (n / 16) (by omega) c h
        · exact ⟨n % 16, by omega, by simpa using h⟩
  have upper : ∀ d < 16, (Nat.digitChar d).toUpper ∈ t!"0123456789ABCDEF" := by decide
  intro c h
  rcases List.mem_append.mp h with h | h
  · rw [(List.mem_replicate.mp h).2]; decide
  · obtain ⟨d, hd, rfl⟩ := List.mem_map.mp h
    obtain ⟨k, small, rfl⟩ := digits n d hd
    exact upper k small

theorem closed_unknown (n : Nat) : Closed (t!"\\keraiaU{" ++ (digits16 n ++ ['}'])) := by
  have hex : Closed (digits16 n) := closed_plain fun c hc =>
    (by decide : ∀ c ∈ t!"0123456789ABCDEF", c ∉ '{' :: '}' :: special ∧ 0x20 ≤ c.toNat ∧ c.toNat < 0x7F) c (digits16_plain n c hc)
  exact enclosed (front := [.command t!"keraiaU"]) (by decide) (by decide) hex.fits

theorem closed_single {table : Table} (ok : tableOk table = true) (c : Char) : Closed (single table c) := by
  simp only [tableOk, Bool.and_eq_true, List.all_eq_true] at ok
  obtain ⟨rows, covered⟩ := ok
  simp only [single]
  cases h : table.lookup c with
  | some piece => exact closed_iff.mp (rows (c, piece) (mem_of_lookup h))
  | none =>
    have plain : c ∉ '{' :: '}' :: special := fun mem => by have := covered c mem; simp [h] at this
    simp only
    split
    · exact closed_plain (by simp only [List.mem_singleton, forall_eq]; exact ⟨plain, by omega, by omega⟩)
    · exact closed_unknown _

theorem closed_spelled {table : Table} (ok : tableOk table = true) (wrap : Bool) (c : Char) : Closed (spelled table wrap c) := by
  unfold spelled
  split; · exact closed_iff.mp (by decide)
  split; · exact closed_iff.mp (by decide)
  exact closed_single ok c

/-! ## Accents -/

theorem letter_plain {c : Char} (h : isLetter c = true) : c ∉ '{' :: '}' :: special ∧ 0x20 ≤ c.toNat ∧ c.toNat < 0x7F := by
  simp only [isLetter, Bool.decide_or, Bool.or_eq_true, decide_eq_true_eq] at h
  have bounds : 65 ≤ c.toNat ∧ c.toNat ≤ 122 ∧ c.toNat ∉ [91, 92, 93, 94, 95, 96] := by
    simp only [Char.le_def, UInt32.le_iff_toNat_le] at h
    have : c.toNat = c.val.toNat := rfl
    simp at h ⊢; omega
  refine ⟨fun mem => ?_, by omega, by omega⟩
  simp only [special, List.mem_cons, List.not_mem_nil, or_false] at mem
  rcases mem with rfl | rfl | rfl | rfl | rfl | rfl | rfl | rfl | rfl <;> revert bounds <;> decide

theorem accent_opening : ∀ entry ∈ accents, run .text ('\\' :: (entry.2 ++ ['{'])) = ([.command entry.2] ++ [.char '{'], .text) ∧ harmless (.command entry.2) = true := by decide

theorem closed_accents (marks : List Char) (known : ∀ m ∈ marks, (accents.lookup m).isSome = true) :
    ∀ tex, Fits tex → marks ≠ [] ∨ Closed tex →
      Closed (marks.foldl (fun tex mark => '\\' :: (((accents.lookup mark).getD []) ++ '{' :: (tex ++ ['}']))) tex) := by
  induction marks with
  | nil => intro tex _ h; exact h.resolve_left (by simp)
  | cons m marks ih =>
    intro tex fits _
    have ⟨name, look⟩ := Option.isSome_iff_exists.mp (known m (by simp))
    have ⟨o, good⟩ := accent_opening _ (mem_of_lookup look)
    have one : Closed ('\\' :: (((accents.lookup m).getD []) ++ '{' :: (tex ++ ['}']))) := by
      have := enclosed o (by simp [good]) fits
      simpa [look] using this
    exact ih (fun m hm => known m (by simp [hm])) _ one.fits (.inr one)

theorem closed_accented {c : Char} (h : isLetter c = true) {marks : List Char} (some_ : marks ≠ []) (known : ∀ m ∈ marks, (accents.lookup m).isSome = true) :
    Closed (accented c marks) := by
  refine closed_accents marks known _ ?_ (.inl some_)
  split
  · rename_i dotless
    rcases dotless with rfl | rfl
    · exact ⟨[.command t!"i"], by decide, by decide, by decide⟩
    · exact ⟨[.command t!"j"], by decide, by decide, by decide⟩
  · exact (closed_plain (by simp only [List.mem_singleton, forall_eq]; exact letter_plain h)).fits

theorem wrapped_cases (wrap : Bool) (piece : Text) : wrapped wrap piece = piece ∨ wrapped wrap piece = '{' :: (piece ++ ['}']) := by
  unfold wrapped; dsimp only
  generalize hb : (wrap && _) = b
  cases b <;> simp

theorem closed_wrapped {wrap : Bool} {piece : Text} (h : Closed piece) : Closed (wrapped wrap piece) := by
  rcases wrapped_cases wrap piece with e | e <;> rw [e]
  · exact h
  · exact enclosed (opening := ['{']) (front := []) (by decide) (by simp) h.fits

/-! ## The whole text -/

theorem closed_pieces {table : Table} (ok : tableOk table = true) (wrap : Bool) (before : Option Char) : (t : Text) → ∀ p ∈ pieces table wrap before t, Closed p
  | [], p, hp => by simp [pieces] at hp
  | c :: rest, p, hp => by
    rw [pieces] at hp
    simp only [List.mem_append, List.mem_cons] at hp
    rcases hp with hp | rfl | hp
    · split at hp
      · rw [List.mem_singleton.mp hp]; exact closed_iff.mp (by decide)
      · simp at hp
    · refine closed_wrapped ?_
      by_cases letter : isLetter c = true
      · simp only [letter, ite_true]
        split
        · exact closed_spelled ok wrap c
        · rename_i some_
          exact closed_accented letter (by simpa using some_) fun m hm => List.all_eq_true.mp List.all_takeWhile m hm
      · simp only [letter, Bool.false_eq_true, ite_false, List.isEmpty_nil, ite_true]
        exact closed_spelled ok wrap c
    · exact closed_pieces ok wrap _ _ p hp
termination_by t => t.length

theorem closed_escape {table : Table} (ok : tableOk table = true) (wrap : Bool) (t : Text) : Closed (escape table wrap t) :=
  .flatten (closed_pieces ok wrap none _)

theorem Closed.read {t : Text} (h : Closed t) : read t = (run .text t).1 := by simp [Latex.read, h.complete, finish]

theorem escaped_is_inert {table : Table} (ok : tableOk table = true) (wrap : Bool) (t before after : Text) (complete : (run .text before).2 = .text) :
    read (before ++ escape table wrap t ++ after) = read before ++ read (escape table wrap t) ++ read after ∧
    (∀ token ∈ read (escape table wrap t), harmless token = true) ∧
    ∀ d, depth d (read (escape table wrap t)) = some d := by
  have c := closed_escape ok wrap t
  refine ⟨?_, by rw [c.read]; exact c.harmless, fun d => by rw [c.read]; simpa using depth_shift _ _ _ d c.balanced⟩
  rw [c.read]
  simp [Latex.read, run_append, complete, c.complete, finish]

/-! ## Braces as BibTeX counts them -/

/-- The piece closes what it opens, and nothing else. -/
def Level (p : Text) : Prop := ∀ d, braces d p = some d

theorem braces_append (a b : Text) : (d : Nat) → braces d (a ++ b) = (braces d a).bind (braces · b) := by
  induction a with
  | nil => intro d; rfl
  | cons c a ih => intro d; simp only [List.cons_append, braces]; repeat' split
                   all_goals first | exact ih _ | rfl

theorem braces_shift : (p : Text) → (d e k : Nat) → braces d p = some e → braces (d + k) p = some (e + k)
  | [], d, e, k, h => by simp [braces] at h ⊢; omega
  | c :: p, d, e, k, h => by
    simp only [braces] at h ⊢
    split at h
    · rename_i o; have := braces_shift p _ _ k h; simp only [o, ite_true]; rwa [Nat.add_right_comm] at this
    · rename_i o
      split at h
      · rename_i c'
        split at h; · cases h
        rename_i pos
        have := braces_shift p _ _ k h
        simp only [c', ite_true, show (d + k = 0) = False by simp; omega, ite_false, show d + k - 1 = d - 1 + k by omega]
        simpa using this
      · rename_i c'; simp only [o, c', ite_false]; exact braces_shift p _ _ k h

theorem Level.of_zero {p : Text} (h : braces 0 p = some 0) : Level p := fun d => by simpa using braces_shift p 0 0 d h

theorem Level.append {a b : Text} (ha : Level a) (hb : Level b) : Level (a ++ b) := fun d => by rw [braces_append, ha d]; exact hb d

theorem Level.flatten {ps : List Text} (h : ∀ p ∈ ps, Level p) : Level ps.flatten := by
  induction ps with
  | nil => exact fun _ => rfl
  | cons p ps ih => rw [List.flatten_cons]; exact (h p (by simp)).append (ih fun q hq => h q (by simp [hq]))

theorem Level.plain {t : Text} (h : ∀ c ∈ t, c ≠ '{' ∧ c ≠ '}') : Level t := by
  induction t with
  | nil => exact fun _ => rfl
  | cons c t ih => intro d; simp [braces, h c (by simp), ih (fun c hc => h c (by simp [hc])) d]

theorem Level.enclosed {p : Text} (h : Level p) : Level ('{' :: (p ++ ['}'])) := fun d => by simp [braces, braces_append, h (d + 1)]

theorem level_spelled {table : Table} (ok : bibOk table = true) (c : Char) : Level (spelled table true c) := by
  simp only [spelled, Bool.true_and, beq_iff_eq]
  split; · exact .of_zero (by decide)
  rename_i o
  split; · exact .of_zero (by decide)
  rename_i c'
  simp only [single]
  cases h : table.lookup c with
  | some piece =>
    have := List.all_eq_true.mp ok _ (mem_of_lookup h)
    simp only [Bool.or_eq_true, beq_iff_eq, o, c', false_or] at this
    exact .of_zero this
  | none =>
    simp only
    split
    · exact .plain (by simp [o, c'])
    · have hex : Level (digits16 c.toNat) := .plain fun x hx => (by decide : ∀ x ∈ t!"0123456789ABCDEF", x ≠ '{' ∧ x ≠ '}') x (digits16_plain _ x hx)
      exact (Level.plain (t := t!"\\keraiaU") (by decide)).append hex.enclosed

theorem level_accents (marks : List Char) : ∀ tex, Level tex → Level (marks.foldl (fun tex mark => '\\' :: (((accents.lookup mark).getD []) ++ '{' :: (tex ++ ['}']))) tex) := by
  induction marks with
  | nil => exact fun _ h => h
  | cons m marks ih =>
    intro tex h
    refine ih _ ?_
    have name : Level ('\\' :: (accents.lookup m).getD []) := .plain fun x hx => by
      rcases List.mem_cons.mp hx with rfl | hx
      · decide
      · cases e : accents.lookup m with
        | none => simp [e] at hx
        | some n =>
          simp only [e, Option.getD_some] at hx
          exact (by decide : ∀ entry ∈ accents, ∀ x ∈ entry.2, x ≠ '{' ∧ x ≠ '}') _ (mem_of_lookup e) x hx
    exact name.append h.enclosed

theorem level_pieces {table : Table} (ok : bibOk table = true) (before : Option Char) : (t : Text) → ∀ p ∈ pieces table true before t, Level p
  | [], p, hp => by simp [pieces] at hp
  | c :: rest, p, hp => by
    rw [pieces] at hp
    simp only [List.mem_append, List.mem_cons] at hp
    rcases hp with hp | rfl | hp
    · split at hp
      · rw [List.mem_singleton.mp hp]; exact .of_zero (by decide)
      · simp at hp
    · have piece : ∀ marks : List Char, (marks.isEmpty = false → isLetter c = true) → Level (if marks.isEmpty then spelled table true c else accented c marks) := by
        intro marks letter
        split
        · exact level_spelled ok c
        · rename_i some_
          have ⟨no, _⟩ := letter_plain (letter (by simpa using some_))
          simp only [List.mem_cons, not_or] at no
          refine level_accents marks _ (.plain ?_)
          split
          · rename_i dotless; rcases dotless with rfl | rfl <;> decide
          · simp [no.1, no.2.1]
      rcases wrapped_cases true _ with e | e <;> rw [e]
      · exact piece _ (by split <;> simp_all)
      · exact (piece _ (by split <;> simp_all)).enclosed
    · exact level_pieces ok _ _ p hp
termination_by t => t.length

/-- A field of BibTeX ends where the renderer closes it, whatever stands in it. -/
theorem escape_level {table : Table} (ok : bibOk table = true) (t : Text) (d : Nat) : braces d (escape table true t) = some d :=
  Level.flatten (level_pieces ok none _) d

end Keraia.Latex
