-- SPDX-License-Identifier: AGPL-3.0-only
namespace Keraia
inductive Colour | red | green (shade : Nat)
def other (_ : Colour) : Nat := 0
attribute [implemented_by other] Colour.ctorIdx
theorem Theorems.fine : Colour.red.ctorIdx = 0 := rfl
end Keraia
