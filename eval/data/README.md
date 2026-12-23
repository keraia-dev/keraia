# The sample and where it comes from

| File | What it is |
|---|---|
| `sample.jsonl` | The 232 references in the order in which the tools get them: `bib` is all that a tool sees, `truth` and `kind` are the label of the data set, `chunk` is the bibliography it belongs to. The protocol has the hash of this file |
| `left-out.json` | References that were passed over while drawing, each with the reason |
| `published-badalova-mayr.json` | What the study of Badalova and Mayr published for six tools on the same references |

`node eval/scripts/prepare.ts <folder>` loads the published files, checks their hashes and writes the three files again.

The sample is spent for tuning. Whoever changes a rule of check-bib because of one of these references has to draw a new sample, with another seed in `src/sample.ts` and a new protocol.

## Credits

- Labels, published results and the wording of the references `p1r1` to `p3r65`: Fidan Badalova and Philipp Mayr, *Manual Reference Verification Dataset for Hallucinated and Suspicious Citation Detection Tools*, version 1.3.0, [doi:10.5281/zenodo.24762550](https://doi.org/10.5281/zenodo.24762550), [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). A part of it, as BibTeX.
- The same references as BibTeX: [paper-preflight](https://github.com/Fanglei-Liu/paper-preflight/blob/9e151c7/evals/badalova_mayr.bib), MIT License, below. Comments are left out.
- The other references: [HALLMARK](https://github.com/rpatrik96/hallmark) 1.2.5, `data/v1.2/test_public.jsonl` at commit 848b453, MIT License, below. The field `url` is left out. HALLMARK asks that its data not be used to train models.

### License of the BibTeX by paper-preflight

> MIT License
> 
> Copyright (c) 2026 paper-preflight contributors
> 
> Permission is hereby granted, free of charge, to any person obtaining a copy
> of this software and associated documentation files (the "Software"), to deal
> in the Software without restriction, including without limitation the rights
> to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
> copies of the Software, and to permit persons to whom the Software is
> furnished to do so, subject to the following conditions:
> 
> The above copyright notice and this permission notice shall be included in all
> copies or substantial portions of the Software.
> 
> THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
> IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
> FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
> AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
> LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
> OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
> SOFTWARE.

### License of HALLMARK

> MIT License
> 
> Copyright (c) 2026 Patrik Reizinger
> 
> Permission is hereby granted, free of charge, to any person obtaining a copy
> of this software and associated documentation files (the "Software"), to deal
> in the Software without restriction, including without limitation the rights
> to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
> copies of the Software, and to permit persons to whom the Software is
> furnished to do so, subject to the following conditions:
> 
> The above copyright notice and this permission notice shall be included in all
> copies or substantial portions of the Software.
> 
> THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
> IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
> FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
> AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
> LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
> OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
> SOFTWARE.
