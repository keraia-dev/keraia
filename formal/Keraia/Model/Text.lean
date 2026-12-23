-- SPDX-License-Identifier: AGPL-3.0-only

namespace Keraia

/-- Text as a list of Unicode code points, the unit in which Keraia counts offsets. -/
abbrev Text := List Char

/-- `t!"abc"` is `['a', 'b', 'c']`: a text that proofs can compute with. -/
macro:max "t!" s:str : term => do
  let chars := s.getString.toList.toArray.map Lean.Syntax.mkCharLit
  `([$chars,*])

def utf8 (t : Text) : ByteArray := (String.ofList t).toUTF8

end Keraia
