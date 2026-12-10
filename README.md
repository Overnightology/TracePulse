# TracePulse

TracePulse reads Sanger chromatograms from a CRISPR experiment and says what the edited
cells carry. It covers nuclease knockouts (indels, paired-guide excisions, and forward and
reverse reads of the same clone), base editing with a cytosine or adenine editor, HDR
knock-ins from an ssODN donor, and prime editing with a pegRNA.

Give it the trace of an unedited control, the traces of the edited samples, the guide, and
the editing chemistry. It decomposes each edited trace against the control, reports the
alleles with their frequencies, judges read quality, works out what the edit does to the
protein, and writes the result to a page you can read, export, or hand to a reviewer.

Everything it measures and every call it makes is deterministic: a fixed set of rules with
published thresholds, each verdict returned with the reason behind it. No model is involved
unless you ask for the written summary described under
[the written assessment](docs/configuration.md#the-written-assessment).

## What it reports

| | |
|---|---|
| **Alleles** | Each indel allele with its frequency, from a non-negative least-squares fit of the edited trace against the control |
| **Genotype** | Biallelic frameshift, heterozygous, in-frame only, mosaic or unedited, counted against the copies of the locus the cells carry |
| **Read quality** | Phred means and window minima, signal-to-noise, peak spacing, secondary-peak background and fit quality, with a named wet-lab failure mode when a read fails |
| **Protein consequence** | Reading frame, premature stop codons, the 50–55 nt NMD rule, and which UniProt domains and motifs the truncation removes |
| **Context** | Transcript and exon structure from Ensembl, which transcripts the cut lands in, known variants at an edited base, cell-line identity and ploidy |
| **Next steps** | A named reason for every failed read, and rescue primers designed around the cut when a read needs repeating |

TracePulse does not tell you which clones to keep. It reports what the reads support and
leaves the decision to the scientist.

## Install and run

Node 20 or newer, and Python 3.10 or newer with `numpy`, `scipy`, `biopython` and
`primer3-py` on the path:

```bash
pip install numpy scipy biopython primer3-py
npm run setup      # installs and builds the packages
npm run dev        # API on :8787, app on http://localhost:5173
```

Open the app, press **Load an example**, and run one of the six bundled examples to see the
whole pipeline without any data of your own. `npm run seed` instead stores one example
analysis in the local store at start-up.

If `python3` is not the interpreter you want, set `TRACEPULSE_PYTHON`. `TRACEPULSE_OFFLINE=1`
runs without Ensembl, UniProt or PDB, using the bundled transcript and anything an earlier
run has cached.

## Documentation

| | |
|---|---|
| [docs/configuration.md](docs/configuration.md) | Environment variables, the written assessment, cell-line data, running a public server |
| [docs/architecture.md](docs/architecture.md) | How the five packages fit together and what each one decides |
| [docs/development.md](docs/development.md) | Tests, the example panel, rebuilding the bundled examples |
| [tests/fixtures/elane/README.md](tests/fixtures/elane/README.md) | The simulated *ELANE* benchmark panel: guides, edits, and the ground truth of every read |

## Example data

The repository ships a benchmark panel of 39 simulated Sanger reads at human *ELANE* with a
known allele composition for every read, covering all six editing chemistries TracePulse
supports. They are simulated reads, stated as such in each file's own sample comment, and
they are here so that the analysis can be checked against a known answer. They are plain
ABIF files and open in any chromatogram viewer. See
[tests/fixtures/elane/README.md](tests/fixtures/elane/README.md).

## Layout

| Package | Role |
|---|---|
| `packages/engine-dsp` | Python: .ab1 parsing, quality metrics, indel, base-edit and HDR quantification, JSON command line interface |
| `packages/rules` | The deterministic quality gate and the genotype rules |
| `packages/annotation` | Ensembl, UniProt and PDB clients, genome mapping, reading frame, NMD and codon consequences |
| `packages/server` | Fastify API that runs the engine and stores analyses |
| `packages/web-ui` | React application |

## Tests

```bash
npm test           # Python, rule engine, annotation, server and UI unit tests
npm run e2e        # browser test (starts both servers)
```

## Licence

TracePulse is free software under the
[GNU Affero General Public License v3.0](LICENSE.md) (AGPL-3.0-only). You may use, modify and
redistribute it for any purpose, provided that modified versions, including versions offered
to users over a network, are released under the same licence with their source code.

A commercial licence without those conditions is available for use in proprietary products
or services; see [CONTRIBUTING.md](CONTRIBUTING.md) for how to get in touch.
