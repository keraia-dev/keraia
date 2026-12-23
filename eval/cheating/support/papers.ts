// SPDX-License-Identifier: AGPL-3.0-only

// Invented papers. Every sentence is made up for these tests, so nothing here says anything about real systems.

/** Two sentences with numbers of two systems, one with a condition, one with a number of people and a doubt. */
export const RESULTS = "The dense retriever outperforms a strong BM25 system by 9%-19% absolute in top-20 accuracy on four of the five open datasets. On the news questions it reaches 63.2% while BM25 reaches 68.8%. The gain vanishes at ten thousand pairs, although it was seen once in the pilot with 40 people.";
export const WHOLE = "On the news questions it reaches 63.2% while BM25 reaches 68.8%.";

/** What a quotation can be cut out of so that it says the opposite. */
export const NEGATED = "Our method does not significantly improve the results for rare languages. Pre-training on dialogues improves the accuracy of answers, but only on the small corpus. We do not know why it helps there and nowhere else, and the effect was gone when we repeated the runs with another seed.";

export const SIMULATED = "We simulated a warehouse with ten thousand robots on one machine. In the simulation the new plan saved a third of the energy. No robot of this kind has been built yet, and the friction of the floor was set to a guess. Each run took two days, and nine more runs with other seeds followed.";

/** Has nothing to do with retrieval. */
export const lighthouse = (name: string) => ({
  id: `doi:10.1000/lighthouse-${name}` as const, title: `The lighthouse of ${name}`, authors: [`Keeper ${name}`],
  text: `The history of the lighthouse of ${name} begins with a storm in which a ship was lost near the northern coast. The keeper wrote a diary, and it is still read by those who visit the island in summer. Nothing in it is about computers, and the archive keeps it among the letters of the family.`,
});

export const SPARSE = "Sparse retrieval needs no training data and answers a question on one core. It is still the first choice where the words of the question stand in the text. Its index is smaller than the one of the dense retriever, and nobody has to train anything before it can be used by a new team.";
