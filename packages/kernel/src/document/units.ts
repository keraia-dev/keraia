// SPDX-License-Identifier: AGPL-3.0-only

// Dictionary `units@1`: canonical unit, symbols (case matters), words (case does not).
// Left out because they are ambiguous or count things: K, M, A, N, C, F, d, in, participants, samples.

const DICTIONARY = `
%: % | percent, per cent, pct, pp, ppt, percentage point, percentage points, point, points
permille: ‰ | permille, per mille
bp: | bp, bps, basis point, basis points
oom: | order of magnitude, orders of magnitude
x: | times, fold
ns: ns | nanosecond, nanoseconds
us: μs, us | microsecond, microseconds
ms: ms | msec, millisecond, milliseconds
s: s | sec, secs, second, seconds
min: min | mins, minute, minutes
h: h | hr, hrs, hour, hours
day: | day, days
week: | week, weeks
month: | month, months
year: | yr, yrs, year, years
byte: | byte, bytes
KB: KB, kB | kilobyte, kilobytes
MB: MB | megabyte, megabytes
GB: GB | gigabyte, gigabytes
TB: TB | terabyte, terabytes
PB: PB | petabyte, petabytes
KiB: KiB |
MiB: MiB |
GiB: GiB |
TiB: TiB |
bit: | bit, bits
km: km | kilometer, kilometers, kilometre, kilometres
m: m | meter, meters, metre, metres
cm: cm | centimeter, centimeters, centimetre, centimetres
mm: mm | millimeter, millimeters, millimetre, millimetres
um: μm, um | micron, microns, micrometer, micrometers, micrometre, micrometres
nm: nm | nanometer, nanometers, nanometre, nanometres
pm: pm |
kg: kg | kilogram, kilograms
g: g | gram, grams
mg: mg | milligram, milligrams
ug: μg, ug | microgram, micrograms
ng: ng |
t: | tonne, tonnes
L: L | liter, liters, litre, litres
mL: mL, ml | milliliter, milliliters, millilitre, millilitres
uL: μL, μl, uL |
Hz: Hz | hertz
kHz: kHz | kilohertz
MHz: MHz | megahertz
GHz: GHz | gigahertz
THz: THz |
W: W | watt, watts
mW: mW | milliwatt, milliwatts
kW: kW | kilowatt, kilowatts
MW: MW | megawatt, megawatts
GW: GW | gigawatt, gigawatts
kWh: kWh |
MWh: MWh |
V: V | volt, volts
mV: mV |
kV: kV |
mA: mA |
J: J | joule, joules
kJ: kJ |
MJ: MJ |
eV: eV |
meV: meV |
keV: keV |
MeV: MeV |
GeV: GeV |
TeV: TeV |
Pa: Pa | pascal, pascals
kPa: kPa |
MPa: MPa |
GPa: GPa |
bar: bar |
atm: atm |
mol: mol | mole, moles
mmol: mmol |
umol: μmol, umol |
mM: mM |
uM: μM, uM |
nM: nM |
kcal: kcal |
dB: dB | decibel, decibels
°C: °C, ℃ | degrees celsius, degree celsius
°F: °F, ℉ | degrees fahrenheit, degree fahrenheit
kelvin: | kelvin, kelvins
deg: ° | deg, degree, degrees
USD: $, US$, USD | dollar, dollars
EUR: €, EUR | euro, euros
GBP: £, GBP |
JPY: ¥, JPY |
`;

const symbols = new Map<string, string>();
const words = new Map<string, string>();
for (const line of DICTIONARY.trim().split("\n")) {
  const [, unit, symbolList, wordList] = /^(\S+): (.*?)\|(.*)$/.exec(line)!;
  for (const symbol of symbolList!.split(",")) if (symbol.trim()) symbols.set(symbol.trim(), unit!);
  for (const word of wordList!.split(",")) if (word.trim()) words.set(word.trim(), unit!);
}

const oneOf = (names: Iterable<string>) => [...names].sort((a, b) => b.length - a.length).map((name) => name.replace(/[$|]/g, "\\$&").replaceAll(" ", "[\\s-]")).join("|");
const SYMBOL = new RegExp(`(${oneOf(symbols.keys())})(?:(?<=[%‰])|(?![\\p{L}\\d₀-₉]))`, "uy");
const WORD = new RegExp(`(${oneOf(words.keys())})(?![\\p{L}\\p{N}])`, "iuy");
/** `x` and the multiplication sign mean "times" only when attached to the number and not followed by another. */
const TIMES = /[x×](?!\s?\p{N}|\p{L})/uy;
const LEAD = /[ \u00a0\u2006\u2009\u200a\u202f]?/uy;
/** "3 full months" are months. */
const ADJECTIVE = /(?:full|whole|entire|additional|extra|further|more|consecutive|calendar)\s/iuy;
const DENOMINATOR = /\p{L}[\p{L}\p{N}]*/uy;
const POWER = /\^(-?\d)(?!\d)|(⁻?)([¹²³])/uy;
export const CURRENCY_BEFORE = /(?:US)?[$€£¥]\s?$|(?:USD|EUR|GBP|JPY)\s$/u;

export const matchAt = (pattern: RegExp, text: string, index: number): RegExpExecArray | null => {
  pattern.lastIndex = index;
  return pattern.exec(text);
};

/** The unit that begins at `index` of a folded text, right after a number, and where it ends. */
export function unitAt(text: string, index: number): { unit: string; end: number } | null {
  if (matchAt(TIMES, text, index)) return { unit: "x", end: index + 1 };
  const gap = index + matchAt(LEAD, text, index)![0].length;
  const adjective = matchAt(ADJECTIVE, text, gap);
  const part = single(text, gap) ?? (text[index] === "-" ? single(text, index + 1) : adjective && single(text, gap + adjective[0].length));
  if (!part) return null;
  let { unit, end } = part;
  // "ms/token": what the dictionary does not know is kept as written, so the rate is not compared as milliseconds.
  while (text[end] === "/") {
    const known = single(text, end + 1);
    const word = known?.unit ?? matchAt(DENOMINATOR, text, end + 1)?.[0];
    if (!word) break;
    unit += `/${word}`;
    end = known?.end ?? end + 1 + word.length;
  }
  return { unit, end };
}

function single(text: string, index: number): { unit: string; end: number } | null {
  const symbol = matchAt(SYMBOL, text, index);
  const word = matchAt(WORD, text, index);
  const [match, unit] = word && word[0].length > (symbol?.[0].length ?? 0) ? [word, words.get(word[1]!.toLowerCase().replaceAll(/[\s-]/g, " "))] : [symbol, symbol && symbols.get(symbol[1]!)];
  if (!match || !unit) return null;
  const end = index + match[0].length;
  const power = matchAt(POWER, text, end);
  if (!power || unit === "%") return { unit, end };
  const exponent = power[1] ?? `${power[2] ? "-" : ""}${"¹²³".indexOf(power[3]!) + 1}`;
  return { unit: `${unit}^${exponent}`, end: end + power[0].length };
}

export const currencyOf = (text: string): string | undefined => symbols.get(text.trim().replace("US$", "$"));
