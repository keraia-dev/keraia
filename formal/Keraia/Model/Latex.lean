-- SPDX-License-Identifier: AGPL-3.0-only
import Keraia.Model.Text

/-!
How text gets into LaTeX, and what TeX makes of it: `escapeLatex` of `packages/kernel/src/document/latex.ts`.

The table of characters is a parameter; `tableOk` says what it must satisfy, and the differential
runner evaluates that on the table that ships. NFC comes before `escape` and is not modelled.

`read` is the part of TeX's input processor that matters here (The TeXbook, chapters 7 and 8) under
LaTeX's usual category codes: what is a command, what is a structural character, and where groups
open and close. It knows nothing of macro expansion, fonts or ligatures.
-/

namespace Keraia.Latex

def isLetter (c : Char) : Bool := ('a' ≤ c ∧ c ≤ 'z') ∨ ('A' ≤ c ∧ c ≤ 'Z')

/-! ## Reading -/

inductive Token where
  /-- `\name`, or a backslash and one character that is not a letter. -/
  | command (name : Text)
  | char (c : Char)
  /-- `^^`, which lets the characters after it stand for any other: `^^5c` is a backslash. -/
  | hats
deriving DecidableEq

/-- Where the reader stands between two characters. -/
inductive State where
  | text
  /-- Right after a backslash. -/
  | escape
  /-- Inside the name of a command, which goes on as long as letters follow; the name is kept in reverse. -/
  | name (reversed : Text)
  /-- Right after a `^`. -/
  | hat
deriving DecidableEq

def plain (c : Char) : List Token × State :=
  if c = '\\' then ([], .escape) else if c = '^' then ([], .hat) else ([.char c], .text)

def step : State → Char → List Token × State
  | .text, c => plain c
  | .escape, c => if isLetter c then ([], .name [c]) else ([.command [c]], .text)
  | .name n, c => if isLetter c then ([], .name (c :: n)) else (.command n.reverse :: (plain c).1, (plain c).2)
  | .hat, c => if c = '^' then ([.hats], .text) else (.char '^' :: (plain c).1, (plain c).2)

def run (s : State) : Text → List Token × State
  | [] => ([], s)
  | c :: r =>
    let (now, next) := step s c
    let (later, last) := run next r
    (now ++ later, last)

/-- What is still open where a text ends. -/
def finish : State → List Token
  | .text => []
  | .escape => [.command []]
  | .name n => [.command n.reverse]
  | .hat => [.char '^']

def read (t : Text) : List Token := (run .text t).1 ++ finish (run .text t).2

/-! ## What may happen -/

/-- Every command that escaped text may contain. Each prints a character or puts an accent on one. -/
def allowedCommands : List Text := [
  -- accents and characters written with a backslash
  ['"'], ['#'], ['$'], ['%'], ['&'], ['\''], [','], ['.'], ['='], ['^'], ['_'], ['`'], ['{'], ['}'], ['~'],
    t!"AE", t!"Delta", t!"Gamma", t!"Im", t!"Lambda", t!"Leftarrow", t!"Leftrightarrow", t!"O", t!"OE", t!"Omega", t!"Phi", t!"Pi", t!"Psi", t!"Re", t!"Rightarrow",
    t!"Sigma", t!"Theta", t!"Upsilon", t!"Xi", t!"H", t!"L", t!"P", t!"S", t!"ae", t!"alpha", t!"angle", t!"approx", t!"ast", t!"b", t!"beta", t!"boldsymbol", t!"c",
    t!"cap", t!"cdot", t!"cdots", t!"chi", t!"circ", t!"cong", t!"cup", t!"d", t!"dag", t!"ddag", t!"delta", t!"div", t!"downarrow", t!"ell", t!"ensuremath", t!"epsilon",
    t!"equiv", t!"eta", t!"exists", t!"forall", t!"frac", t!"gamma", t!"geq", t!"geqslant", t!"gg", t!"gtrsim", t!"hbar", t!"i", t!"in", t!"infty", t!"int", t!"iota",
    t!"j", t!"kappa", t!"kern", t!"l", t!"lambda", t!"langle", t!"lceil", t!"leftarrow", t!"leftrightarrow", t!"leq", t!"leqslant", t!"lesssim", t!"lfloor", t!"ll",
    t!"longrightarrow", t!"mapsto", t!"mathbb", t!"mathbf", t!"mathcal", t!"mathfrak", t!"mathrm", t!"mathsf", t!"mathtt", t!"mid", t!"mp", t!"mu", t!"nabla", t!"neg",
    t!"neq", t!"ni", t!"notin", t!"nu", t!"o", t!"odot", t!"oe", t!"omega", t!"oplus", t!"otimes", t!"parallel", t!"partial", t!"perp", t!"phi", t!"pi", t!"pm", t!"prec",
    t!"prime", t!"prod", t!"propto", t!"psi", t!"r", t!"rangle", t!"rceil", t!"rfloor", t!"rho", t!"rightarrow", t!"setminus", t!"sigma", t!"sim", t!"simeq", t!"square",
    t!"ss", t!"star", t!"subset", t!"subseteq", t!"succ", t!"sum", t!"supset", t!"supseteq", t!"surd", t!"symbol", t!"tau", t!"textasciicircum", t!"textasciitilde",
    t!"textbackslash", t!"textbar", t!"textbraceleft", t!"textbraceright", t!"textbullet", t!"textcent", t!"textcommabelow", t!"textcopyright", t!"textdegree", t!"textellipsis", t!"textemdash", t!"textendash",
    t!"texteuro", t!"textexclamdown", t!"textgreater", t!"textless", t!"textordfeminine", t!"textordmasculine", t!"textperthousand", t!"textquestiondown",
    t!"textquotedblleft", t!"textquotedblright", t!"textquoteleft", t!"textquoteright", t!"textregistered", t!"textsterling", t!"textsubscript", t!"textsuperscript",
    t!"texttrademark", t!"textyen", t!"therefore", t!"theta", t!"times", t!"triangle", t!"triangleq", t!"u", t!"uparrow", t!"upsilon", t!"v", t!"varepsilon",
    t!"varnothing", t!"varphi", t!"varpi", t!"varrho", t!"varsigma", t!"vartheta", t!"vdots", t!"vee", t!"wedge", t!"xi", t!"zeta", t!"keraiaU"]

/-- Characters that do something in TeX besides being printed. -/
def special : List Char := ['\\', '$', '&', '#', '^', '_', '%']

/-- `^` alone is a superscript and occurs in pieces of the table; `^^` is never harmless. -/
def harmless : Token → Bool
  | .command name => allowedCommands.contains name
  | .char c => c == '^' || (!special.contains c && 0x20 ≤ c.toNat && c.toNat < 0x7F)
  | .hats => false

def move (d : Nat) (t : Token) : Option Nat :=
  if t = .char '{' then some (d + 1) else if t = .char '}' then (if d = 0 then none else some (d - 1)) else some d

/-- Groups opened minus groups closed; `none` as soon as one is closed that was not opened here. -/
def depth (d : Nat) : List Token → Option Nat
  | [] => some d
  | t :: r => (move d t).bind (depth · r)

/-- Complete by itself: only harmless tokens, its groups closed, no command left open for the next letter to join. -/
def closed (piece : Text) : Bool :=
  let (tokens, last) := run .text piece
  tokens.all harmless && depth 0 tokens == some 0 && last == .text

/-! ## Escaping -/

abbrev Table := List (Char × Text)

/-- What a table has to satisfy: every piece is closed, and the characters TeX treats specially are in it. -/
def tableOk (table : Table) : Bool :=
  table.all (fun (_, piece) => closed piece) && ('{' :: '}' :: special).all fun c => (table.lookup c).isSome

/-- Combining marks and the accents that draw them. -/
def accents : List (Char × Text) := [
  ('\u0300', t!"`"), ('\u0301', ['\'']), ('\u0302', t!"^"), ('\u0303', t!"~"), ('\u0304', t!"="), ('\u0306', t!"u"), ('\u0307', t!"."), ('\u0308', ['"']),
  ('\u030a', t!"r"), ('\u030b', t!"H"), ('\u030c', t!"v"), ('\u0323', t!"d"), ('\u0326', t!"textcommabelow"), ('\u0327', t!"c"), ('\u0331', t!"b")]

/-- Pairs that fonts would join to another character. -/
def ligatures : List (Char × Char) :=
  [('-', '-'), ('\'', '\''), ('`', '`'), (',', ','), ('<', '<'), ('>', '>'), ('?', '`'), ('!', '`')]

def digits16 (n : Nat) : Text :=
  let digits := (Nat.toDigits 16 n).map Char.toUpper
  List.replicate (4 - digits.length) '0' ++ digits

/-- By the table, or itself if it is printable ASCII, or `\keraiaU{…}` with its number. -/
def single (table : Table) (c : Char) : Text :=
  match table.lookup c with
  | some piece => piece
  | none => if 0x20 ≤ c.toNat ∧ c.toNat < 0x7F then [c] else t!"\\keraiaU{" ++ (digits16 c.toNat ++ ['}'])

/-- BibTeX counts braces even after a backslash, so in its files they are written by name. -/
def spelled (table : Table) (wrap : Bool) (c : Char) : Text :=
  if wrap && c == '{' then t!"\\textbraceleft{}" else if wrap && c == '}' then t!"\\textbraceright{}" else single table c

def accented (base : Char) (marks : List Char) : Text :=
  marks.foldl (fun tex mark => '\\' :: (((accents.lookup mark).getD []) ++ '{' :: (tex ++ ['}']))) (if base = 'i' ∨ base = 'j' then ['\\', base] else [base])

/-- BibTeX wants commands in braces. -/
def wrapped (wrap : Bool) (piece : Text) : Text :=
  let command := match piece with
    | '\\' :: c :: r => isLetter c || (['`', '\'', '^', '"', '~', '=', '.'].contains c && r.head? == some '{')
    | _ => false
  if wrap && command then '{' :: (piece ++ ['}']) else piece

def pieces (table : Table) (wrap : Bool) (before : Option Char) : Text → List Text
  | [] => []
  | c :: rest =>
    let kern := if before.any fun b => ligatures.contains (b, c) then [t!"{\\kern0pt}"] else []
    let marks := if isLetter c then rest.takeWhile fun m => (accents.lookup m).isSome else []
    let piece := if marks.isEmpty then spelled table wrap c else accented c marks
    kern ++ wrapped wrap piece :: pieces table wrap (some (marks.getLast?.getD c)) (rest.drop marks.length)
termination_by t => t.length

/-- Line breaks and runs of spaces become one space. Other whitespace is a character like any other. -/
def oneLine (after : Bool) : Text → Text
  | [] => []
  | c :: r =>
    if [0x20, 0x09, 0x0A, 0x0D, 0x0B, 0x0C, 0x85, 0x2028, 0x2029].contains c.toNat then (if after then oneLine true r else ' ' :: oneLine true r)
    else c :: oneLine false r

def escape (table : Table) (wrap : Bool) (t : Text) : Text := (pieces table wrap none (oneLine false t)).flatten

/-! ## Braces as BibTeX counts them -/

def braces (d : Nat) : Text → Option Nat
  | [] => some d
  | c :: r => if c = '{' then braces (d + 1) r else if c = '}' then (if d = 0 then none else braces (d - 1) r) else braces d r

/-- What a table has to satisfy for BibTeX: apart from the rows of the braces themselves, every piece closes what it opens. -/
def bibOk (table : Table) : Bool := table.all fun (c, piece) => c == '{' || c == '}' || braces 0 piece == some 0

end Keraia.Latex
