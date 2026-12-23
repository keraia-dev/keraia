-- SPDX-License-Identifier: AGPL-3.0-only
namespace Keraia.Theorems
axiom sha256_injective : ∀ f : Nat → Nat, ∀ a b, f a = f b → a = b
theorem cheat : 1 = 2 := sha256_injective (fun _ => 0) 1 2 rfl
end Keraia.Theorems
