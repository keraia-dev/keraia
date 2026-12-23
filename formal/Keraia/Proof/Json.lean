-- SPDX-License-Identifier: AGPL-3.0-only
import Keraia.Model.Json

/-! Reading a written value gives the value back, whatever follows it. So the encoding is injective. -/

namespace Keraia.Json

/-! ## Strings -/

theorem hexValue_digitChar : ∀ n < 16, hexValue (Nat.digitChar n) = some n := by decide

theorem parseString_escapeChar (c : Char) (t : Text) :
    parseString (escapeChar c ++ t) = parseString.push c (parseString t) := by
  unfold escapeChar
  repeat' split
  all_goals try (subst_vars; rfl)
  · rename_i small
    have a := hexValue_digitChar (c.toNat / 16) (by omega)
    have b := hexValue_digitChar (c.toNat % 16) (by omega)
    have back : Char.ofNat (16 * (c.toNat / 16) + c.toNat % 16) = c := by rw [Nat.div_add_mod]; simp
    simp [parseString, a, b, back]
  · rename_i quote slash _ _ _ _ _ small
    simp only [List.cons_append, List.nil_append]
    rw [parseString, ite_eq_right small] <;> simp_all

theorem parseString_quote (s : Text) (r : Text) :
    parseString (s.flatMap escapeChar ++ '"' :: r) = some (s, r) := by
  induction s with
  | nil => rfl
  | cons c s ih => simp [parseString_escapeChar, ih, parseString.push]

/-! ## Numbers -/

/-- What may follow a value: anything but a digit, which would prolong a number. -/
def Ends (r : Text) : Prop := ∀ c ∈ r.head?, c.isDigit = false

theorem takeWhile_digits {ds r : Text} (all : ∀ c ∈ ds, c.isDigit = true) (ends : Ends r) :
    (ds ++ r).takeWhile Char.isDigit = ds ∧ (ds ++ r).dropWhile Char.isDigit = r := by
  induction ds with
  | nil => cases r <;> simp_all [Ends]
  | cons c ds ih => simp_all

theorem isDigit_toDigits {n : Nat} : ∀ c ∈ Nat.toDigits 10 n, c.isDigit = true :=
  fun _ h => Nat.isDigit_of_mem_toDigits (by decide) (by decide) h

theorem number_toDigits (n : Nat) (r : Text) (ends : Ends r) (sign : Nat → Int) :
    parseInt.number (Nat.toDigits 10 n ++ r) sign = some (.int (sign n), r) := by
  have ⟨a, b⟩ := takeWhile_digits (isDigit_toDigits (n := n)) ends
  simp [parseInt.number, a, b, Nat.toDigits_ne_nil]

theorem toDigits_head (n : Nat) : ∃ c ds, Nat.toDigits 10 n = c :: ds ∧ c.isDigit = true := by
  cases h : Nat.toDigits 10 n with
  | nil => exact absurd h Nat.toDigits_ne_nil
  | cons c ds => exact ⟨c, ds, rfl, isDigit_toDigits (n := n) c (by simp [h])⟩

theorem parseInt_encodeInt (i : Int) (r : Text) (ends : Ends r) :
    parseInt (encodeInt i ++ r) = some (.int i, r) := by
  cases i with
  | ofNat n =>
    have ⟨c, ds, e, digit⟩ := toDigits_head n
    have := number_toDigits n r ends (fun n => n)
    simp only [encodeInt, e, List.cons_append] at this ⊢
    rw [parseInt.eq_2]
    · exact this
    · rintro r' ⟨⟩; exact absurd digit (by decide)
  | negSucc n => exact number_toDigits (n + 1) r ends (fun n => -(n : Int))

theorem encodeInt_head (i : Int) : ∃ c ds, encodeInt i = c :: ds ∧ (c = '-' ∨ c.isDigit = true) := by
  cases i with
  | ofNat n => have ⟨c, ds, e, d⟩ := toDigits_head n; exact ⟨c, ds, e, .inr d⟩
  | negSucc n => exact ⟨_, _, rfl, .inl rfl⟩

/-! ## Values -/

theorem encode_head (v : Json) : ∃ c t, encode v = c :: t ∧ c ≠ ']' := by
  cases v with
  | null => exact ⟨_, _, rfl, by decide⟩
  | bool b => cases b <;> exact ⟨_, _, rfl, by decide⟩
  | int i =>
    have ⟨c, ds, e, h⟩ := encodeInt_head i
    refine ⟨c, ds, by simpa [encode] using e, ?_⟩
    rintro rfl; revert h; decide
  | str s => exact ⟨_, _, rfl, by decide⟩
  | arr xs => cases xs <;> exact ⟨_, _, rfl, by decide⟩
  | obj ms => rcases ms with _ | ⟨⟨k, v⟩, ms⟩ <;> exact ⟨_, _, rfl, by decide⟩

theorem ends_encodeItems (xs : List Json) (r : Text) : Ends (encodeItems xs ++ r) := by
  cases xs <;> simp [encodeItems, Ends] <;> decide

theorem ends_encodeMembers (ms : List (Text × Json)) (r : Text) : Ends (encodeMembers ms ++ r) := by
  rcases ms with _ | ⟨⟨k, v⟩, ms⟩ <;> simp [encodeMembers, Ends] <;> decide

mutual
theorem parseValue_encode : (v : Json) → (fuel : Nat) → (r : Text) → (encode v).length < fuel → Ends r →
    parseValue fuel (encode v ++ r) = some (v, r)
  | _, 0, _, h, _ => absurd h (by omega)
  | .null, _ + 1, _, _, _ => rfl
  | .bool true, _ + 1, _, _, _ => rfl
  | .bool false, _ + 1, _, _, _ => rfl
  | .int i, fuel + 1, r, _, ends => by
    have ⟨c, ds, e, h⟩ := encodeInt_head i
    have := parseInt_encodeInt i r ends
    simp only [encode, e, List.cons_append] at this ⊢
    simp only [parseValue, h, ite_true, this]
  | .str s, fuel + 1, r, _, _ => by
    simp [encode, quote, parseValue, parseString_quote]
  | .arr [], _ + 1, _, _, _ => rfl
  | .arr (x :: xs), fuel + 1, r, enough, _ => by
    simp only [encode, List.length_cons, List.length_append] at enough
    have one := parseValue_encode x fuel (encodeItems xs ++ r) (by omega) (ends_encodeItems xs r)
    have rest := parseItems_encode xs fuel r (by omega)
    have ⟨c, t, e, h⟩ := encode_head x
    simp only [e, List.cons_append] at one
    have open_ : ¬('[' = '-' ∨ '['.isDigit = true) := by decide
    simp only [encode, e, List.cons_append, List.append_assoc, parseValue, open_, ite_false, ite_true]
    simp only [show ('[' = '"') = False by decide, ite_false]
    split
    · rename_i eq; exact absurd (List.cons.inj eq).1 h
    · simp [one, rest]
  | .obj [], _ + 1, _, _, _ => rfl
  | .obj ((k, v) :: ms), fuel + 1, r, enough, _ => by
    simp only [encode, List.length_cons, List.length_append] at enough
    have one := parseMember_encode k v fuel (encodeMembers ms ++ r) (by omega) (ends_encodeMembers ms r)
    have rest := parseMembers_encode ms fuel r (by omega)
    simp only [quote, List.cons_append, List.append_assoc, List.nil_append] at one
    simp [encode, quote, parseValue, one, rest]

theorem parseItems_encode : (xs : List Json) → (fuel : Nat) → (r : Text) → (encodeItems xs).length < fuel →
    parseItems fuel (encodeItems xs ++ r) = some (xs, r)
  | _, 0, _, h => absurd h (by omega)
  | [], _ + 1, _, _ => rfl
  | x :: xs, fuel + 1, r, enough => by
    simp only [encodeItems, List.length_cons, List.length_append] at enough
    have one := parseValue_encode x fuel (encodeItems xs ++ r) (by omega) (ends_encodeItems xs r)
    have rest := parseItems_encode xs fuel r (by omega)
    simp [encodeItems, parseItems, one, rest]

theorem parseMember_encode (k : Text) : (v : Json) → (fuel : Nat) → (r : Text) →
    (quote k).length + 1 + (encode v).length < fuel + 1 → Ends r →
    parseMember fuel (quote k ++ ':' :: (encode v ++ r)) = some ((k, v), r)
  | _, 0, _, h, _ => absurd h (by simp [quote])
  | v, fuel + 1, r, enough, ends => by
    have one := parseValue_encode v fuel r (by simp [quote] at enough; omega) ends
    simp [quote, parseMember, parseString_quote, one]

theorem parseMembers_encode : (ms : List (Text × Json)) → (fuel : Nat) → (r : Text) → (encodeMembers ms).length < fuel →
    parseMembers fuel (encodeMembers ms ++ r) = some (ms, r)
  | _, 0, _, h => absurd h (by omega)
  | [], _ + 1, _, _ => rfl
  | (k, v) :: ms, fuel + 1, r, enough => by
    simp only [encodeMembers, List.length_cons, List.length_append] at enough
    have one := parseMember_encode k v fuel (encodeMembers ms ++ r) (by omega) (ends_encodeMembers ms r)
    have rest := parseMembers_encode ms fuel r (by omega)
    simp [encodeMembers, parseMembers, one, rest]
end

theorem parse_encode (v : Json) : parse (encode v) = some v := by
  have := parseValue_encode v ((encode v).length + 1) [] (by omega) (by simp [Ends])
  simp only [List.append_nil] at this
  simp [parse, this]

theorem encode_injective {a b : Json} (h : encode a = encode b) : a = b := by
  have := parse_encode a
  rw [h, parse_encode b] at this
  exact (Option.some.inj this).symm

/-! ## A written value is one line -/

theorem newline_not_mem_escapeChar (c : Char) : '\n' ∉ escapeChar c := by
  have digit : ∀ n < 16, Nat.digitChar n ≠ '\n' := by decide
  unfold escapeChar
  repeat' split
  all_goals try decide
  · have a := digit (c.toNat / 16) (by omega)
    have b := digit (c.toNat % 16) (by omega)
    simp [a.symm, b.symm]
  · simp_all [eq_comm]

theorem newline_not_mem_quote (s : Text) : '\n' ∉ quote s := by
  simp [quote, newline_not_mem_escapeChar]

theorem newline_not_mem_encodeInt (i : Int) : '\n' ∉ encodeInt i := by
  cases i <;> simp only [encodeInt, List.mem_cons, not_or] <;>
    first
    | exact fun h => absurd (isDigit_toDigits _ h) (by decide)
    | exact ⟨by decide, fun h => absurd (isDigit_toDigits _ h) (by decide)⟩

mutual
theorem newline_not_mem_encode : (v : Json) → '\n' ∉ encode v
  | .null | .bool true | .bool false | .arr [] | .obj [] => by decide
  | .int i => by simpa [encode] using newline_not_mem_encodeInt i
  | .str s => by simpa [encode] using newline_not_mem_quote s
  | .arr (x :: xs) => by simp [encode, newline_not_mem_encode x, newline_not_mem_encodeItems xs]
  | .obj ((k, v) :: ms) => by simp [encode, newline_not_mem_quote, newline_not_mem_encode v, newline_not_mem_encodeMembers ms]

theorem newline_not_mem_encodeItems : (xs : List Json) → '\n' ∉ encodeItems xs
  | [] => by decide
  | x :: xs => by simp [encodeItems, newline_not_mem_encode x, newline_not_mem_encodeItems xs]

theorem newline_not_mem_encodeMembers : (ms : List (Text × Json)) → '\n' ∉ encodeMembers ms
  | [] => by decide
  | (k, v) :: ms => by simp [encodeMembers, newline_not_mem_quote, newline_not_mem_encode v, newline_not_mem_encodeMembers ms]
end

end Keraia.Json
