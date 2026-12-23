-- SPDX-License-Identifier: AGPL-3.0-only
import Keraia.Model.Ledger
import Keraia.Proof.Json

namespace Keraia.Ledger
open Json (encode encode_injective parse_encode)

/-! ## Text and bytes -/

theorem utf8_injective {a b : Text} (h : utf8 a = utf8 b) : a = b :=
  String.ofList_injective (String.toByteArray_inj.mp h)

theorem encode_bytes {a b : Json} (h : utf8 (encode a) = utf8 (encode b)) : a = b :=
  encode_injective (utf8_injective h)

theorem utf8_of_fromUTF8? {file : ByteArray} {s : String} (h : String.fromUTF8? file = some s) : utf8 s.toList = file := by
  simp only [String.fromUTF8?] at h
  split at h
  · cases h; simp [utf8]
  · cases h

theorem fromUTF8?_utf8 (t : Text) : String.fromUTF8? (utf8 t) = some (String.ofList t) := by
  have valid : (utf8 t).IsValidUTF8 := (String.ofList t).isValidUTF8
  rw [String.fromUTF8?, dite_eq_left valid]
  exact congrArg some (String.toByteArray_inj.mp (by simp [utf8]))

/-! ## Digests commit to what they cover -/

theorem docJson_injective {a b : Option Text} (h : docJson a = docJson b) : a = b := by
  cases a <;> cases b <;> simp_all [docJson]

theorem linkJson_injective {n m : Nat} {p q t u b c : Text} {d e : Option Text} (h : linkJson n p t d b = linkJson m q u e c) : n = m ∧ p = q ∧ t = u ∧ d = e ∧ b = c := by
  simp only [linkJson, Json.obj.injEq, List.cons.injEq, Prod.mk.injEq, Json.str.injEq, Json.int.injEq, Int.natCast_inj, true_and, and_true] at h
  exact ⟨h.2.2.2.1, h.2.2.1, h.2.2.2.2, docJson_injective h.2.1, h.1⟩

theorem Command.json_injective {c d : Command} (h : c.json = d.json) : c = d := by
  obtain ⟨⟩ := c; obtain ⟨⟩ := d
  simp only [Command.json, Json.obj.injEq, List.cons.injEq, Prod.mk.injEq, Json.str.injEq, Json.int.injEq, Int.natCast_inj, true_and, and_true] at h
  simp [h]

theorem Event.json_injective {e f : Event} (h : e.json = f.json) : e = f := by
  obtain ⟨a, c, d, i, s, t⟩ := e
  obtain ⟨a', c', d', i', s', t'⟩ := f
  cases s <;> cases s' <;> cases c <;> cases c' <;> simp_all [Event.json, member] <;> exact Command.json_injective (by simp_all)

/-! ## The chain -/

/-- What `readItems` has checked of the chain. -/
def Chain (H : Hash) : (seq : Nat) → (prev : Text) → List Item → Prop
  | _, _, [] => True
  | seq, prev, x :: xs => x.seq = seq ∧ x.prev = prev ∧ x.hash = H (x.linkBytes H) ∧ Chain H (seq + 1) x.hash xs

theorem Chain.get {H : Hash} : {seq : Nat} → {prev : Text} → {xs : List Item} → Chain H seq prev xs → (i : Nat) → {x : Item} → xs[i]? = some x →
    x.seq = seq + i ∧ x.hash = H (x.linkBytes H)
  | _, _, x :: _, h, 0, y, e => by simp at e; subst e; exact ⟨h.1, h.2.2.1⟩
  | seq, _, _ :: _, h, i + 1, y, e => by
    have := h.2.2.2.get i (x := y) (by simpa using e)
    exact ⟨by omega, this.2⟩

theorem Chain.prev {H : Hash} : {seq : Nat} → {prev : Text} → {xs : List Item} → Chain H seq prev xs → (i : Nat) → {x y : Item} →
    xs[i]? = some x → xs[i + 1]? = some y → y.prev = x.hash
  | _, _, [_], _, 0, _, _, _, f => by simp at f
  | _, _, _ :: _ :: _, h, 0, _, _, e, f => by simp at e f; subst e f; exact h.2.2.2.2.1
  | _, _, _ :: _, h, i + 1, _, _, e, f => h.2.2.2.prev i (by simpa using e) (by simpa using f)

/-! ## Tampering -/

theorem mem_hashed_link {H : Hash} {xs : List Item} {x : Item} (h : x ∈ xs) : x.linkBytes H ∈ hashed H xs :=
  List.mem_flatMap.mpr ⟨x, h, by simp⟩

theorem mem_hashed_event {H : Hash} {xs : List Item} {x : Item} {e : Event} (h : x ∈ xs) (c : x.content = .event e) : e.bytes ∈ hashed H xs :=
  List.mem_flatMap.mpr ⟨x, h, by simp [c]⟩

theorem no_collision {H : Hash} {xs ys : List Item} (safe : ¬Collision H xs ys) {s t : ByteArray} (hs : s ∈ hashed H xs) (ht : t ∈ hashed H ys)
    (h : H s = H t) : s = t :=
  Decidable.byContradiction fun ne => safe ⟨s, hs, t, ht, ne, h⟩

theorem same_of_hash {H : Hash} {xs ys : List Item} (safe : ¬Collision H xs ys) {x y : Item} (hx : x ∈ xs) (hy : y ∈ ys)
    (lx : x.hash = H (x.linkBytes H)) (ly : y.hash = H (y.linkBytes H)) (h : x.hash = y.hash) : Same H x y := by
  have link := linkJson_injective (encode_bytes (no_collision safe (mem_hashed_link hx) (mem_hashed_link hy) (lx.symm.trans (h.trans ly))))
  refine ⟨by simp [redact, link, h], fun e f ce cf => ?_⟩
  have body := link.2.2.2.2
  rw [ce, cf] at body
  exact Event.json_injective (encode_bytes (no_collision safe (mem_hashed_event hx ce) (mem_hashed_event hy cf) body))

/-- From equal hashes at two positions: the positions are the same, and so is everything before them. -/
theorem same_before {H : Hash} {p q : Text} {xs ys : List Item} (safe : ¬Collision H xs ys) (cx : Chain H 0 p xs) (cy : Chain H 0 q ys) :
    (n m : Nat) → {x y : Item} → xs[n]? = some x → ys[m]? = some y → x.hash = y.hash →
    n = m ∧ ∀ i ≤ n, ∃ x y, xs[i]? = some x ∧ ys[i]? = some y ∧ Same H x y := by
  intro n
  induction n with
  | zero =>
    intro m x y ex ey h
    have ⟨sx, lx⟩ := cx.get 0 ex
    have ⟨sy, ly⟩ := cy.get m ey
    have same := same_of_hash safe (List.mem_of_getElem? ex) (List.mem_of_getElem? ey) lx ly h
    have : x.seq = y.seq := congrArg (·.seq) same.1
    obtain rfl : m = 0 := by omega
    exact ⟨rfl, fun i hi => by obtain rfl : i = 0 := by omega
                               exact ⟨x, y, ex, ey, same⟩⟩
  | succ n ih =>
    intro m x y ex ey h
    have ⟨sx, lx⟩ := cx.get _ ex
    have ⟨sy, ly⟩ := cy.get m ey
    have same := same_of_hash safe (List.mem_of_getElem? ex) (List.mem_of_getElem? ey) lx ly h
    have : x.seq = y.seq := congrArg (·.seq) same.1
    obtain rfl : m = n + 1 := by omega
    have ⟨x', ex'⟩ : ∃ x', xs[n]? = some x' := ⟨xs[n]'(by have := (List.getElem?_eq_some_iff.mp ex).1; omega), by simp⟩
    have ⟨y', ey'⟩ : ∃ y', ys[n]? = some y' := ⟨ys[n]'(by have := (List.getElem?_eq_some_iff.mp ey).1; omega), by simp⟩
    have link : x'.hash = y'.hash := by rw [← cx.prev n ex' ex, ← cy.prev n ey' ey]; exact congrArg (·.prev) same.1
    have before := (ih n ex' ey' link).2
    refine ⟨rfl, fun i hi => ?_⟩
    by_cases last : i = n + 1
    · subst last; exact ⟨x, y, ex, ey, same⟩
    · exact before i (by omega)

/-! ## Reading -/

theorem readItem_exact {line : Text} {x : Item} (h : readItem line = some x) : x.json.canonical = true ∧ x.json.encode = line := by
  simp only [readItem, bind, Option.bind_eq_some_iff] at h
  obtain ⟨_, _, _, _, h⟩ := h
  split at h <;> simp_all

theorem continues_iff {H : Hash} {schema : Json → Bool} {seq : Nat} {prev : Text} {x : Item} :
    continues H schema seq prev x = true ↔ schema x.json = true ∧ x.seq = seq ∧ x.prev = prev ∧ x.hash = H (x.linkBytes H) := by
  simp [continues, and_assoc]

theorem readItems_sound {H : Hash} {schema : Json → Bool} : {seq : Nat} → {prev : Text} → {lines : List Text} → {xs : List Item} →
    readItems H schema seq prev lines = some xs → Chain H seq prev xs ∧ xs.map (·.json.encode) = lines ∧ ∀ x ∈ xs, x.json.canonical = true
  | _, _, [], xs, h => by simp [readItems] at h; subst h; exact ⟨trivial, rfl, by simp⟩
  | seq, prev, line :: lines, xs, h => by
    simp only [readItems, bind, Option.bind_eq_some_iff] at h
    obtain ⟨x, read, h⟩ := h
    split at h <;> try contradiction
    rename_i ok
    obtain ⟨rest, readRest, h⟩ := Option.bind_eq_some_iff.mp h
    cases h
    have ⟨chain, texts, canonical⟩ := readItems_sound readRest
    have ⟨_, s, p, l⟩ := continues_iff.mp ok
    have ⟨c, text⟩ := readItem_exact read
    exact ⟨⟨s, p, l, chain⟩, by simp [text, texts], by simp [c]; exact canonical⟩

def unlines (lines : List Text) : Text := lines.flatMap (· ++ ['\n'])

theorem splitLines_join : (t : Text) → unlines (splitLines t).1 ++ (splitLines t).2 = t
  | [] => rfl
  | c :: r => by
    have ih := splitLines_join r
    simp only [splitLines]
    split
    · simp_all [unlines]
    · split <;> simp_all [unlines]

theorem read_sound {H : Hash} {schema : Json → Bool} {file : ByteArray} {xs : List Item} (h : read H schema file = some xs) :
    xs ≠ [] ∧ Chain H 0 (genesis H) xs ∧ write xs = file ∧ (∀ x ∈ xs, x.json.canonical = true) ∧ whole xs = true := by
  simp only [read, bind, Option.bind_eq_some_iff] at h
  obtain ⟨s, valid, h⟩ := h
  split at h <;> try contradiction
  rename_i complete
  obtain ⟨_, h, w⟩ := Option.bind_eq_some_iff.mp h
  split at w <;> cases w
  rename_i commands
  have ⟨chain, texts, canonical⟩ := readItems_sound h
  have join := splitLines_join s.toList
  simp only [Bool.or_eq_true, List.isEmpty_iff, Bool.not_eq_true', List.isEmpty_eq_false_iff, not_or, Decidable.not_not] at complete
  refine ⟨?_, chain, ?_, canonical, commands⟩
  · rintro rfl; exact complete.1 (by simpa using texts.symm)
  · rw [complete.2, ← texts] at join
    rw [← utf8_of_fromUTF8? valid, ← join]
    simp [write, unlines, List.flatMap_map]

theorem tamper_evident {H : Hash} {schema : Json → Bool} {a b : ByteArray} {xs ys : List Item}
    (ha : read H schema a = some xs) (hb : read H schema b = some ys) (hh : head xs = head ys) :
    Collision H xs ys ∨ (xs.length = ys.length ∧ ∀ (i : Nat) x y, xs[i]? = some x → ys[i]? = some y → Same H x y) := by
  have ⟨nx, cx, _⟩ := read_sound ha
  have ⟨ny, cy, _⟩ := read_sound hb
  refine Classical.or_iff_not_imp_left.mpr fun safe => ?_
  have lx : 0 < xs.length := List.length_pos_iff.mpr nx
  have ly : 0 < ys.length := List.length_pos_iff.mpr ny
  simp only [head, List.getLast?_eq_getElem?] at hh
  have ex : xs[xs.length - 1]? = some xs[xs.length - 1] := by simp
  have ey : ys[ys.length - 1]? = some ys[ys.length - 1] := by simp
  rw [ex, ey] at hh
  have ⟨same, all⟩ := same_before safe cx cy _ _ ex ey (by simpa using hh)
  refine ⟨by omega, fun i x y hx hy => ?_⟩
  have ⟨x', y', hx', hy', s⟩ := all i (by have := (List.getElem?_eq_some_iff.mp hx).1; omega)
  rw [hx] at hx'; rw [hy] at hy'
  cases hx'; cases hy'; exact s

theorem Same.eq {H : Hash} {x y : Item} (h : Same H x y) (stubs : x.isStub = y.isStub) : x = y := by
  obtain ⟨_, _, _, _, _, cx⟩ := x; obtain ⟨_, _, _, _, _, cy⟩ := y
  cases cx <;> cases cy <;> simp_all [Same, redact, Item.isStub, bodyDigest]

theorem same_file {H : Hash} {schema : Json → Bool} {a b : ByteArray} {xs ys : List Item}
    (ha : read H schema a = some xs) (hb : read H schema b = some ys) (hh : head xs = head ys) (stubs : xs.map Item.isStub = ys.map Item.isStub) :
    Collision H xs ys ∨ a = b := by
  refine (tamper_evident ha hb hh).imp_right fun ⟨len, same⟩ => ?_
  have : xs = ys := List.ext_getElem len fun i hx hy =>
    (same i _ _ (List.getElem?_eq_getElem hx) (List.getElem?_eq_getElem hy)).eq (by
      have := congrArg (·[i]?) stubs
      simpa [hx, hy] using this)
  rw [← (read_sound ha).2.2.1, ← (read_sound hb).2.2.1, this]

/-! ## Nothing honest is refused -/

theorem Item.ofJson_json (x : Item) : Item.ofJson x.json = some x := by
  obtain ⟨seq, prev, type, doc, hash, content⟩ := x
  cases content with
  | stub body => cases doc <;> rfl
  | event e => obtain ⟨_, command, _, _, session, _⟩ := e; cases session <;> cases command <;> cases doc <;> rfl

theorem readItem_json {x : Item} (h : x.json.canonical = true) : readItem x.json.encode = some x := by
  simp [readItem, parse_encode, Item.ofJson_json, h]

theorem Event.canonical_line {x : Item} {e : Event} (c : x.content = .event e) (h : e.json.canonical = true) (small : x.seq ≤ Json.maxSafe) :
    x.json.canonical = true := by
  obtain ⟨seq, prev, type, doc, hash, content⟩ := x
  obtain ⟨_, command, _, _, session, _⟩ := e
  subst c
  cases session <;> cases command <;> cases doc <;>
    simp [Event.json, Item.json, Json.canonical, Json.canonicalMembers, member, docJson] at h ⊢ <;>
    simp_all <;> decide

theorem stub_canonical_line {x : Item} {body : Text} (c : x.content = .stub body) (small : x.seq ≤ Json.maxSafe) : x.json.canonical = true := by
  obtain ⟨seq, prev, type, doc, hash, content⟩ := x
  subst c
  cases doc <;>
    simp [Item.json, Json.canonical, Json.canonicalMembers, docJson] at small ⊢ <;>
    simp_all <;> decide

theorem splitLines_line (l t : Text) (clean : '\n' ∉ l) : splitLines (l ++ '\n' :: t) = (l :: (splitLines t).1, (splitLines t).2) := by
  induction l with
  | nil => simp [splitLines]
  | cons c l ih =>
    simp only [List.mem_cons, not_or] at clean
    simp [splitLines, ih clean.2, Ne.symm clean.1]

theorem splitLines_unlines : (lines : List Text) → (∀ l ∈ lines, '\n' ∉ l) → splitLines (unlines lines) = (lines, [])
  | [], _ => rfl
  | l :: lines, clean => by
    have ih := splitLines_unlines lines fun l h => clean l (by simp [h])
    have := splitLines_line l (unlines lines) (clean l (by simp))
    rw [ih] at this
    simpa [unlines] using this

theorem readItems_write {H : Hash} {schema : Json → Bool} : {seq : Nat} → {prev : Text} → (xs : List Item) → Chain H seq prev xs →
    (∀ x ∈ xs, x.json.canonical = true ∧ schema x.json = true) → readItems H schema seq prev (xs.map (·.json.encode)) = some xs
  | _, _, [], _, _ => rfl
  | seq, prev, x :: xs, ⟨s, p, l, chain⟩, ok => by
    have ⟨canonical, valid⟩ := ok x (by simp)
    have rest := readItems_write xs chain fun y h => ok y (by simp [h])
    have next := continues_iff.mpr ⟨valid, s, p, l⟩
    simp [readItems, readItem_json canonical, next, rest]

theorem read_write {H : Hash} {schema : Json → Bool} {xs : List Item} (some_ : xs ≠ []) (chain : Chain H 0 (genesis H) xs)
    (ok : ∀ x ∈ xs, x.json.canonical = true ∧ schema x.json = true) (commands : whole xs = true) : read H schema (write xs) = some xs := by
  have texts : xs.flatMap (fun x => x.json.encode ++ ['\n']) = unlines (xs.map (·.json.encode)) := by simp [unlines, List.flatMap_map]
  have split := splitLines_unlines (xs.map (·.json.encode)) (by simp [Json.newline_not_mem_encode])
  simp [read, write, fromUTF8?_utf8, texts, split, readItems_write xs chain ok, some_, commands]

theorem sealAll_chain (H : Hash) : (seq : Nat) → (prev : Text) → (es : List Draft) → Chain H seq prev (sealAll H seq prev es)
  | _, _, [] => trivial
  | seq, _, _ :: es => ⟨rfl, rfl, rfl, sealAll_chain H (seq + 1) _ es⟩

theorem sealAll_mem {H : Hash} : {seq : Nat} → {prev : Text} → {es : List Draft} → {x : Item} → x ∈ sealAll H seq prev es →
    x.seq < seq + es.length ∧ ∃ e ∈ es, x.content = .event e.event
  | seq, prev, e :: es, x, h => by
    simp only [sealAll, List.mem_cons] at h
    rcases h with rfl | h
    · exact ⟨by simp, e, by simp, rfl⟩
    · have ⟨small, f, mem, c⟩ := sealAll_mem h
      exact ⟨by simp only [List.length_cons]; omega, f, by simp [mem], c⟩

theorem honest_accepted (H : Hash) (schema : Json → Bool) (es : List Draft) (some_ : es ≠ []) (short : es.length ≤ Json.maxSafe)
    (canonical : ∀ e ∈ es, e.event.json.canonical = true) (valid : ∀ x ∈ sealAll H 0 (genesis H) es, schema x.json = true) (commands : whole (sealAll H 0 (genesis H) es) = true) :
    read H schema (write (sealAll H 0 (genesis H) es)) = some (sealAll H 0 (genesis H) es) := by
  refine read_write (by cases es <;> simp_all [sealAll]) (sealAll_chain H 0 _ es) (fun x h => ⟨?_, valid x h⟩) commands
  have ⟨small, e, mem, c⟩ := sealAll_mem h
  exact Event.canonical_line c (canonical e mem) (by omega)

theorem redact_hash {H : Hash} {x : Item} {hidden : Item → Bool} :
    let y := if hidden x then redact H x else x
    y.seq = x.seq ∧ y.prev = x.prev ∧ y.hash = x.hash ∧ y.linkBytes H = x.linkBytes H := by
  by_cases h : hidden x <;> simp [h, redact, Item.linkBytes, bodyDigest]

theorem redact_chain {H : Hash} (hidden : Item → Bool) : {seq : Nat} → {prev : Text} → (xs : List Item) → Chain H seq prev xs → Chain H seq prev (redactWhere H hidden xs)
  | _, _, [], _ => trivial
  | seq, prev, x :: xs, ⟨s, p, l, chain⟩ => by
    have ⟨a, b, c, d⟩ := redact_hash (H := H) (x := x) (hidden := hidden)
    refine ⟨a.trans s, b.trans p, by rw [d]; exact c.trans l, ?_⟩
    have := redact_chain hidden xs chain
    simp only [redactWhere] at this ⊢
    exact c ▸ this

theorem seq_small {x : Item} (h : x.json.canonical = true) : x.seq ≤ Json.maxSafe := by
  obtain ⟨seq, prev, type, doc, hash, content⟩ := x
  rcases content with ⟨⟨_, command, _, _, session, _⟩⟩ | _
  · cases session <;> cases command <;> simp_all [Item.json, Json.canonical, Json.canonicalMembers, member]
  · simp_all [Item.json, Json.canonical, Json.canonicalMembers]

/-- `a` is what a reader of the redacted ledger knows of the batch `b`: the same, or something that ended before it. -/
def Behind (a b : Batch) : Prop := a = b ∨ (a.stop ≤ b.start ∧ b.start ≤ b.stop)

theorem Behind.stop {a b : Batch} (h : Behind a b) : a.stop ≤ b.stop := by
  rcases h with rfl | h <;> omega

theorem follow_redacted {H : Hash} (hidden : Item → Bool) {a b b' : Batch} {x : Item} (rel : Behind a b) (h : follow b x = some b') :
    ∃ a', follow a (if hidden x then redact H x else x) = some a' ∧ Behind a' b' := by
  have before := rel.stop
  obtain ⟨seq, prev, type, doc, hash, content⟩ := x
  split
  · -- the reader does not see the event
    refine ⟨a, rfl, ?_⟩
    cases content with
    | stub => cases h; exact rel
    | event e =>
      simp only [follow] at h
      split at h
      · split at h <;> cases h; exact .inr ⟨by simp only; omega, by simp⟩
      · split at h <;> cases h
        rename_i fits
        rcases fits.2.2 with same | after
        · exact same ▸ rel
        · exact .inr ⟨by simp only at after ⊢; omega, by simp⟩
  · cases content with
    | stub => cases h; exact ⟨a, rfl, rel⟩
    | event e =>
      simp only [follow] at h ⊢
      split at h
      · split at h <;> cases h; exact ⟨_, ite_eq_left (by omega), .inl rfl⟩
      · split at h <;> cases h
        rename_i fits
        refine ⟨_, ite_eq_left ⟨fits.1, fits.2.1, ?_⟩, .inl rfl⟩
        rcases fits.2.2 with same | after
        · rcases rel with rfl | rel
          · exact .inl same
          · exact .inr (by have := congrArg Batch.start same; simp only at this; omega)
        · exact .inr (by omega)

theorem folds_redacted {H : Hash} (hidden : Item → Bool) : (xs : List Item) → {a b b' : Batch} → Behind a b → xs.foldlM follow b = some b' →
    ∃ a', (redactWhere H hidden xs).foldlM follow a = some a' ∧ Behind a' b'
  | [], a, _, _, rel, h => by cases h; exact ⟨a, rfl, rel⟩
  | x :: xs, a, b, b', rel, h => by
    simp only [List.foldlM_cons, bind, Option.bind_eq_some_iff] at h
    obtain ⟨c, first, h⟩ := h
    have ⟨a₁, e₁, rel₁⟩ := follow_redacted (H := H) hidden rel first
    have ⟨a₂, e₂, rel₂⟩ := folds_redacted (H := H) hidden xs rel₁ h
    exact ⟨a₂, by simp only [redactWhere, List.map_cons, List.foldlM_cons, bind, e₁, Option.bind_some]; exact e₂, rel₂⟩

/-- Any part of a command may be redacted. -/
theorem whole_redacted {H : Hash} (hidden : Item → Bool) {xs : List Item} (h : whole xs = true) : whole (redactWhere H hidden xs) = true := by
  simp only [whole, Option.any_eq_true, decide_eq_true_eq] at h ⊢
  obtain ⟨b, folds, ends⟩ := h
  have ⟨a, e, rel⟩ := folds_redacted (H := H) hidden xs (.inl rfl) folds
  exact ⟨a, e, by have := rel.stop; simp only [redactWhere, List.length_map]; omega⟩

theorem redacted_accepted {H : Hash} {schema stubs : Json → Bool} {file : ByteArray} {xs : List Item} (hidden : Item → Bool)
    (h : read H schema file = some xs) (valid : ∀ x ∈ redactWhere H hidden xs, stubs x.json = true) :
    read H stubs (write (redactWhere H hidden xs)) = some (redactWhere H hidden xs) ∧ head (redactWhere H hidden xs) = head xs := by
  have ⟨some_, chain, _, canonical, commands⟩ := read_sound h
  refine ⟨read_write (by simpa [redactWhere] using some_) (redact_chain hidden xs chain) (fun y hy => ⟨?_, valid y hy⟩) (whole_redacted hidden commands), ?_⟩
  · obtain ⟨x, hx, rfl⟩ := List.mem_map.mp hy
    split
    · exact stub_canonical_line rfl (seq_small (x := x) (canonical x hx))
    · exact canonical x hx
  · simp only [head, redactWhere, List.getLast?_map, Option.map_map]
    exact Option.map_congr fun x _ => (redact_hash (H := H)).2.2.1

/-! ## Commands are whole -/

def batchOf (seq : Nat) : Option Command → Batch
  | none => ⟨seq, seq + 1, none⟩
  | some c => ⟨seq - c.index, seq - c.index + c.count, some (c.key, c.fingerprint)⟩

/-- `b` is the same batch as `a`, or begins after it has ended. -/
def After (a b : Batch) : Prop := a = b ∨ (a.stop ≤ b.start ∧ b.start < b.stop)

theorem After.trans {a b c : Batch} (h : After a b) (g : After b c) : After a c := by
  rcases h with rfl | h
  · exact g
  · rcases g with rfl | g
    · exact .inr h
    · exact .inr (by omega)

theorem follow_event {b b' : Batch} {x : Item} {e : Event} (c : x.content = .event e) (h : follow b x = some b') :
    b' = batchOf x.seq e.command ∧ b'.start ≤ x.seq ∧ x.seq < b'.stop ∧ After b b' ∧ ∀ c, e.command = some c → c.index ≤ x.seq := by
  simp only [follow, c] at h
  split at h
  · rename_i none_
    split at h <;> cases h
    refine ⟨by rw [none_]; rfl, Nat.le_refl _, Nat.lt_succ_self _, .inr ⟨by assumption, Nat.lt_succ_self _⟩, fun c some_ => by rw [none_] at some_; cases some_⟩
  · rename_i c some_
    split at h <;> cases h
    rename_i fits
    refine ⟨by rw [some_]; rfl, by simp only; omega, fits.2.1, ?_, fun c' e' => by rw [some_] at e'; cases e'; exact fits.1⟩
    rcases fits.2.2 with same | after
    · exact .inl same.symm
    · exact .inr ⟨after, by simp only; omega⟩

theorem folds_after : (xs : List Item) → {b b' : Batch} → xs.foldlM follow b = some b' → After b b'
  | [], _, _, h => by cases h; exact .inl rfl
  | x :: xs, b, b', h => by
    simp only [List.foldlM_cons, bind, Option.bind_eq_some_iff] at h
    obtain ⟨c, first, h⟩ := h
    have rest := folds_after xs h
    cases k : x.content with
    | stub => simp only [follow, k] at first; cases first; exact rest
    | event e => exact (follow_event k first).2.2.2.1.trans rest

/-- Where a visible event stands, the state of the check is its batch; before and after it come other batches or the same. -/
theorem folds_at {xs : List Item} {b b' : Batch} (h : xs.foldlM follow b = some b') {i : Nat} {x : Item} {e : Event} (hx : xs[i]? = some x) (c : x.content = .event e) :
    ∃ b₁, (xs.take i).foldlM follow b = some b₁ ∧ follow b₁ x = some (batchOf x.seq e.command) ∧ (xs.drop (i + 1)).foldlM follow (batchOf x.seq e.command) = some b' := by
  have ⟨lt, at_⟩ := List.getElem?_eq_some_iff.mp hx
  have split : xs = xs.take i ++ x :: xs.drop (i + 1) := by rw [← at_, List.getElem_cons_drop, List.take_append_drop]
  rw [split, List.foldlM_append] at h
  simp only [List.foldlM_cons, bind, Option.bind_eq_some_iff] at h
  obtain ⟨b₁, h₁, b₂, h₂, h₃⟩ := h
  have := (follow_event c h₂).1
  subst this
  exact ⟨b₁, h₁, h₂, h₃⟩

theorem batches_ordered {xs : List Item} {b b' : Batch} (h : xs.foldlM follow b = some b') {i j : Nat} (lt : i < j) {x y : Item} {e f : Event}
    (hx : xs[i]? = some x) (hy : xs[j]? = some y) (cx : x.content = .event e) (cy : y.content = .event f) : After (batchOf x.seq e.command) (batchOf y.seq f.command) := by
  have ⟨_, _, _, rest⟩ := folds_at h hx cx
  have ⟨b₁, before, now, _⟩ := folds_at rest (i := j - (i + 1)) (by rw [List.getElem?_drop, show i + 1 + (j - (i + 1)) = j by omega]; exact hy) cy
  exact (folds_after _ before).trans (follow_event cy now).2.2.2.1

theorem same_command {i j : Nat} {c : Command} {d : Option Command} (h : batchOf j d = batchOf i (some c)) (le : ∀ c, d = some c → c.index ≤ j) :
    d = some { c with index := j - (i - c.index) } := by
  cases d with
  | none => simp [batchOf] at h
  | some c' =>
    have := le c' rfl
    obtain ⟨k, f, n, m⟩ := c; obtain ⟨k', f', n', m'⟩ := c'
    simp only [batchOf, Batch.mk.injEq, Option.some.injEq, Prod.mk.injEq] at h
    simp only [Option.some.injEq, Command.mk.injEq] at this ⊢
    exact ⟨h.2.2.1, h.2.2.2, by omega, by omega⟩

theorem commands_whole {H : Hash} {schema : Json → Bool} {file : ByteArray} {xs : List Item} (r : read H schema file = some xs) {i : Nat} {x : Item} {e : Event} {c : Command}
    (hx : xs[i]? = some x) (cx : x.content = .event e) (hc : e.command = some c) :
    c.index < c.count ∧ c.index ≤ i ∧ i - c.index + c.count ≤ xs.length ∧
    ∀ k < c.count, ∀ y f, xs[i - c.index + k]? = some y → y.content = .event f → f.command = some { c with index := k } := by
  have ⟨_, chain, _, _, commands⟩ := read_sound r
  simp only [whole, Option.any_eq_true, decide_eq_true_eq] at commands
  obtain ⟨b, folds, ends⟩ := commands
  have ⟨_, _, now, rest⟩ := folds_at folds hx cx
  have sx : x.seq = i := by have := (chain.get i hx).1; omega
  have ⟨_, starts, stops, _, le⟩ := follow_event cx now
  have le := le c hc
  rw [hc, sx] at starts stops rest
  simp only [batchOf] at starts stops
  refine ⟨by omega, by omega, ?_, fun k hk y f hy cy => ?_⟩
  · rcases folds_after _ rest with same | after
    · rw [← same] at ends; exact ends
    · simp only [batchOf] at after; omega
  · have sy : y.seq = i - c.index + k := by have := (chain.get _ hy).1; omega
    have ⟨_, _, now', _⟩ := folds_at folds hy cy
    have ⟨_, starts', stops', _, le'⟩ := follow_event cy now'
    rw [sy] at starts' stops' le'
    have same : batchOf (i - c.index + k) f.command = batchOf i (some c) := by
      rcases Nat.lt_trichotomy i (i - c.index + k) with lt | eq | gt
      · have := batches_ordered folds lt hx hy cx cy
        rw [sx, sy, hc] at this
        rcases this with same | after
        · exact same.symm
        · have : (batchOf i (some c)).stop = i - c.index + c.count := rfl
          omega
      · rw [← eq] at hy ⊢
        rw [hx] at hy; cases hy
        rw [cx] at cy; cases cy
        rw [hc]
      · have := batches_ordered folds gt hy hx cy cx
        rw [sx, sy, hc] at this
        rcases this with same | after
        · exact same
        · have : (batchOf i (some c)).start = i - c.index := rfl
          omega
    have := same_command same le'
    rwa [show i - c.index + k - (i - c.index) = k by omega] at this

end Keraia.Ledger
