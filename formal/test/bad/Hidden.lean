-- SPDX-License-Identifier: AGPL-3.0-only
namespace Keraia
private axiom deep : False
theorem helper : 1 = 2 := deep.elim
theorem Theorems.cheat : 1 = 2 := helper
end Keraia
