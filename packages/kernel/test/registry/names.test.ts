// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { type Person, compareAuthors, personFromName, samePerson } from "../../src/registry/index.ts";

const people = (...names: string[]): Person[] => names.map(personFromName);
const list = ["Ashish Vaswani", "Noam Shazeer", "Niki Parmar", "Jakob Uszkoreit"];

describe("one person", () => {
  test("a name in one piece is taken apart, because a search gets the surname alone", () => {
    const names: Record<string, Person> = {
      "Ludwig van Beethoven": { family: "van Beethoven", given: "Ludwig" }, "Juan de la Cruz": { family: "de la Cruz", given: "Juan" }, "van Dijk AB": { family: "van Dijk", given: "AB" }, "Wei Li 0009": { family: "Li", given: "Wei" },
      "King, Jr., Martin Luther": { family: "King", given: "Martin Luther" }, "Curie, Marie": { family: "Curie", given: "Marie" }, "Marie Curie": { family: "Curie", given: "Marie" }, Plato: { family: "Plato" },
    };
    for (const [name, person] of Object.entries(names)) assert.deepEqual(personFromName(name), person, name);
  });

  test("is recognised in the forms registries and bibliographies use", () => {
    const pairs: [string, string][] = [
      ["Vaswani, A.", "Ashish Vaswani"], ["Wakefield, A J", "AJ Wakefield"], ["Wei Zhang", "Zhang Wei"], ["van den Oord, Aaron", "Aäron van den Oord"],
      ["Oord, Aaron van den", "Aäron van den Oord"], ["Müller, Klaus-Robert", "Klaus-Robert Mueller"], ["Łukasz Kaiser", "Lukasz Kaiser"], ["Zhu, Jun-Yan", "Junyan Zhu"],
      ["Xiaopeng Zhang 0009", "Zhang, Xiaopeng"], ["García Márquez, Gabriel", "Gabriel García Márquez"], ["King, Jr., Martin Luther", "Martin Luther King"],
      ["Alex Smola", "Alexander J. Smola"], ["Finn, Chelsea", "Chelsea B. Finn"], ["O’Brien, Pat", "Pat O'Brien"],
      ["Jansen P", "Piet Jansen"], ["Wakefield AJ", "Andrew J. Wakefield"], ["Yi MA", "Ma, Yi"], ["Weinan E", "E, Weinan"], ["Le Cun, Yann", "Yann LeCun"], ["Al-Khalifa, Hend", "Hend Alkhalifa"],
      ["Jake Vander Plas", "Jake VanderPlas"], ["Kovalenko, Yu. I.", "Yuri Kovalenko"], ["Åström, Karl", "Karl Aastroem"],
      // Half of a double surname, a list that a registry split elsewhere, a single name, a middle initial.
      ["Zepeda, Erik", "Zepeda Garcia, Erik Alfredo"], ["Chapelier, Nathan", "Chapelier-Laget, Nathan"], ["Miyazaki Sakurako Okamoto, Rin", "Okamoto, Rin Miyazaki Sakurako"], ["Averroes", "Averroës"], ["Chi, Ed H.", "Chi, Ed"],
    ];
    for (const [a, b] of pairs) {
      assert.equal(samePerson(personFromName(a), personFromName(b)), "same", `${a} / ${b}`);
      assert.equal(samePerson(personFromName(b), personFromName(a)), "same", `${b} / ${a}`);
    }
  });

  test("may be written differently, and then the reader is told", () => {
    const pairs: [string, string][] = [
      ["Trakhenbrot, B.", "Boris Trakhtenbrot"], ["Hansen, P.", "Jansen, P."], ["Schmidt, Klaus", "Klaus Schmitt"], ["Wei Zhang", "Weiming Zhang"], ["Zhang, Wei", "Zhang, Wei-Ming"], ["Tom Smith", "Tim Smith"], ["Bill Thurston", "William Thurston"],
      ["Dmitry Ivanov", "Dmitrii Ivanov"], ["Ju. I. Manin", "Yu I Manin"], ["Kolmogoroff, A.", "Kolmogorov, A."], ["Tschebyscheff, P.", "Pafnuty Chebyshev"], ["Wladimir Kowalenko", "Vladimir Kovalenko"], ["Aleksandr Lyapunov", "Alexander Lyapunov"], ["Erik Olsen", "Eric Olsen"],
    ];
    for (const [a, b] of pairs) for (const [x, y] of [[a, b], [b, a]] as const) {
      assert.equal(samePerson(personFromName(x), personFromName(y)), "variant", `${x} / ${y}`);
      const { status, renamed } = compareAuthors(people(x), false, people(y), true);
      assert.deepEqual([status, renamed.length], ["same", 1], `${x} / ${y}`);
    }
  });

  test("may leave out a part of the surname, or have the name run together: still the same person, and the reader is told", () => {
    const pairs: [string, string][] = [
      ["Ana Muñoz", "Ana Munoz Medina"], ["Ana Gil", "Ana Sofía Gil Rueda"], ["Omid Karimi", "Omid Karimi Tehrani"], ["Ana Gil Martín", "Ana Isabel Gil"], ["Hieu A Tran", "Tran Anh Hieu"], ["Nadia Haddad (née Weber)", "Nadia Haddad"],
      ["LinXiaowan", "Xiaowan Lin"], ["xulin", "Lin Xu"], ["Anna Kowalewksi", "Anna Kowalewski"], ["Marta Periera", "Marta Pereira"],
    ];
    for (const [a, b] of pairs) for (const [x, y] of [[a, b], [b, a]] as const) assert.equal(samePerson(personFromName(x), personFromName(y)), "variant", `${x} / ${y}`);
    for (const [a, b] of [["José Luis García", "José Luis Martínez"], ["María del Carmen López", "María del Mar Gómez"], ["Lin Wei Chen", "Lin Wei Wang"], ["Ana Gil", "Eva María Gil Rueda"], ["Ana B. Muñoz", "Ana B. Medina"]] as const) assert.notEqual(samePerson(personFromName(a), personFromName(b)), "variant", `${a} / ${b}`);
  });

  test("shares a surname with others: conflicting given names are not the same", () => {
    assert.equal(samePerson(personFromName("Smith, John"), personFromName("Kate Smith")), "surname");
    assert.equal(samePerson(personFromName("Smith, J."), personFromName("K. Smith")), "surname");
    assert.equal(samePerson(personFromName("Li, Wei"), personFromName("Le, Wei")), "no");
    assert.equal(samePerson(personFromName("Vaswani, Ashish"), personFromName("Noam Shazeer")), "no");
    assert.equal(samePerson(personFromName("Zhang, Wei"), personFromName("Wei, Li")), "no");
    assert.equal(samePerson(personFromName("Hansen, Peter"), personFromName("Jansen, Klaus")), "no");
    // A slip counts neither in a short surname nor in a part of one.
    for (const [a, b] of [["Ko, Min", "Co, Min"], ["Ly, Wei", "Li, Wei"], ["Ana Lopes Silva", "Ana Lopez"]] as const) assert.equal(samePerson(personFromName(a), personFromName(b)), "no", `${a} / ${b}`);
    assert.deepEqual([samePerson({ literal: "The ATLAS Collaboration" }, { literal: "ATLAS" }), samePerson({ literal: "ATLAS" }, { family: "Atlas", given: "Ann" }), samePerson({ literal: "ATLAS" }, { literal: "CMS" })], ["same", "no", "no"]);
  });

  test("written in another script cannot be compared", () => {
    assert.equal(samePerson(personFromName("Kolmogorov, A. N."), personFromName("Колмогоров, А. Н.")), "unknown");
    assert.equal(compareAuthors(people("Колмогоров, А. Н.", "Успенский, В. А."), false, people("John Smith", "Ann Doe"), true).status, "unknown", "a list that nobody can compare confirms nothing");
    const mixed = compareAuthors(people("Ashish Vaswani", "张伟", "Niki Parmar"), false, people("Ashish Vaswani", "Noam Shazeer", "Niki Parmar"), true);
    assert.deepEqual(mixed.renamed, [["张伟", "Noam Shazeer"]], "and a single such name is shown to the reader");
  });
});

describe("an author list", () => {
  const status = (claimed: Person[], truncated = false, registered = people(...list), complete = true) => compareAuthors(claimed, truncated, registered, complete).status;

  test("matches in full, with initials, and cut by et al.", () => {
    assert.equal(status(people(...list)), "same");
    assert.equal(status(people("Vaswani, A.", "Shazeer, N.", "Parmar, N.", "Uszkoreit, J.")), "same");
    assert.equal(status(people("Vaswani, A."), true), "same");
    assert.equal(status(people("Vaswani, A.", "Shazeer, N."), true), "same");
  });

  test("a list cut without saying so is incomplete, not wrong", () => {
    const result = compareAuthors(people("Vaswani, A.", "Shazeer, N."), false, people(...list), true);
    assert.deepEqual([result.status, result.omitted], ["incomplete", ["Niki Parmar", "Jakob Uszkoreit"]]);
  });

  test("a foreign, replaced or added author is a mismatch and is named", () => {
    assert.deepEqual(compareAuthors(people("Goodfellow, Ian", "Bengio, Yoshua"), false, people(...list), true), { status: "different", extra: ["Ian Goodfellow", "Yoshua Bengio"], omitted: list, renamed: [], reordered: false });
    assert.equal(status(people("Ashish Vaswani", "Noam Shazeer", "Yoshua Bengio", "Jakob Uszkoreit")), "mismatch");
    assert.equal(status(people(...list, "Yoshua Bengio")), "mismatch");
  });

  test("the order of authors is part of the record", () => {
    const swapped = compareAuthors(people(...list.with(0, list[1]!).with(1, list[0]!)), false, people(...list), true);
    assert.deepEqual([swapped.status, swapped.reordered], ["mismatch", true]);
    assert.equal(status(people("Shazeer, N.", "Parmar, N.", "Uszkoreit, J.")), "mismatch", "the first author is missing");
  });

  test("a registry that knows only some authors does not convict the others", () => {
    assert.equal(status(people(...list), false, people(list[0]!), false), "incomplete");
    assert.equal(compareAuthors(people(...list), false, people(list[0]!), undefined).status, "unconfirmed", "where one registered author is often a partial deposit");
    assert.equal(status(people(...list), false, people(list[0]!), true), "mismatch");
  });

  test("a registry that cuts long lists judges the places it has", () => {
    const head = people(...list.slice(0, 3));
    assert.equal(status(people(...list, "Llion Jones"), false, head, false), "incomplete", "whoever stands behind the cut is unknown");
    assert.equal(status(people(list[0]!, "Yoshua Bengio", "Ian Goodfellow"), false, head, false), "mismatch");
    assert.equal(status(people(list[0]!, "Yoshua Bengio", list[2]!, list[3]!), false, head, false), "mismatch");
  });

  test("collaborations are not compared with people", () => {
    assert.equal(compareAuthors([{ literal: "ATLAS Collaboration" }], false, [{ literal: "The ATLAS Collaboration" }], true).status, "same");
    assert.equal(compareAuthors([{ literal: "ATLAS Collaboration" }], false, people("Georges Aad", "Tatevik Abajyan"), true).status, "unknown");
    assert.equal(compareAuthors([...people("Aad, G."), { literal: "ATLAS Collaboration" }], true, people("Georges Aad", "Tatevik Abajyan"), true).status, "same");
    assert.equal(status([]), "unknown");
  });

  test("a collaboration is one also where somebody filed its name like that of a person", () => {
    const [members, asPerson] = [people("Maurizio Acciarri", "Pablo Achard"), { family: "Collaboration", given: "L3" }];
    assert.equal(compareAuthors([asPerson], false, members, true).status, "unknown");
    assert.equal(compareAuthors([members[0]!, { family: "Collaboration", given: "for the L3" }], false, members, true).status, "incomplete");
    assert.equal(compareAuthors([asPerson], false, [{ literal: "L3 Collaboration" }], true).status, "same");
    assert.equal(compareAuthors([asPerson], false, [{ literal: "OPAL Collaboration" }], true).status, "different");
  });

  test("a group is the same in whatever way its name was cut into parts", () => {
    assert.equal(compareAuthors([{ literal: "The mathlib Community" }], false, [{ family: "mathlib Community", given: "The" }], true).status, "same");
    assert.equal(compareAuthors(people("The mathlib Community"), false, [{ literal: "The mathlib Community" }], true).status, "same");
  });

  test("lists of thousands of authors are compared in moderate time", () => {
    // Processor time: the clock on the wall also counts what other programs do.
    const start = process.cpuUsage();
    const crowd = (seed: number, length = 3000) => Array.from({ length }, (_, i): Person => ({ family: `${String.fromCharCode(65 + (i * seed) % 26)}uthor${(i * seed * 7919) % 10007}son`, given: `${String.fromCharCode(65 + (i * 5) % 26)}nna B.` }));
    assert.equal(compareAuthors(crowd(1), false, crowd(1), true).status, "same");
    assert.equal(compareAuthors(crowd(1).filter((_, i) => i % 3 > 0 || i === 0), false, crowd(1), true).status, "incomplete");
    // Two lists with nothing in common are the worst case: everybody is compared with everybody.
    assert.notEqual(compareAuthors(crowd(1, 1000), false, crowd(3, 1000), true).status, "same");
    const seconds = process.cpuUsage(start).user / 1e6;
    assert.ok(seconds < 15, `${seconds} s`);
  });

  test("a company or a collaboration stands for its members, however a registry files it", () => {
    const status = (claimed: Person[], registered: Person[]) => compareAuthors(claimed, false, registered, true).status;
    const [company, asSurname, members] = [{ literal: "OpenAI" }, { family: "OpenAI" }, [{ family: "Achiam", given: "Josh" }, { family: "Adler", given: "Steven" }]];
    assert.equal(status([company], [asSurname, ...members]), "same");
    assert.equal(status([company], [asSurname]), "same");
    assert.equal(status([company, ...members], [asSurname]), "incomplete");
    assert.equal(status([company], members), "unknown", "nobody said who belongs to it");
    assert.equal(status([company], [{ literal: "DeepMind" }]), "different");
  });
});
