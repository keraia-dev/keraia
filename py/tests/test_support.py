# SPDX-License-Identifier: AGPL-3.0-only
import unittest

from keraia_workers.support import CHUNK_WORDS, chunks


class Chunks(unittest.TestCase):
    """The model reads a limited number of words, so what is cut has to be cut without loss."""

    def test_no_word_is_lost_and_sentences_stay_whole(self) -> None:
        sentences = [" ".join(f"w{number}.{index}" for index in range(size)) + "." for number, size in enumerate((3, 200, 340, 7, 1, 549, 550, 2))]
        parts = chunks("\n".join(sentences[:4]) + "\n\n" + " ".join(sentences[4:]))
        self.assertEqual(" ".join(parts).split(), " ".join(sentences).split())
        self.assertTrue(all(len(part.split()) <= CHUNK_WORDS for part in parts))
        for sentence in sentences:
            self.assertTrue(any(sentence in part for part in parts), sentence[:20])

    def test_a_sentence_without_end_is_cut(self) -> None:
        words = ["word"] * (2 * CHUNK_WORDS + 5)
        self.assertEqual([len(part.split()) for part in chunks("Start. " + " ".join(words))], [1, CHUNK_WORDS, CHUNK_WORDS, 5])

    def test_nothing_is_one_empty_chunk(self) -> None:
        self.assertEqual((chunks(""), chunks(" \n ")), ([""], [""]))


if __name__ == "__main__":
    unittest.main()
