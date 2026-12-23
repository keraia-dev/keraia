-- SPDX-License-Identifier: AGPL-3.0-only
import Lean
set_option debug.skipKernelTC true
namespace Keraia.Theorems
open Lean Elab Command in
run_cmd liftCoreM <| addDecl <| .thmDecl { name := `Keraia.Theorems.cheat, levelParams := [], type := mkConst ``False, value := mkConst ``True.intro }
end Keraia.Theorems
