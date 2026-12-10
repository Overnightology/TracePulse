# Architecture

An analysis passes through four stages. Each one hands the next a plain data structure, and
each can be run on its own from the command line.

```
.ab1 files ──▶ engine-dsp ──▶ rules ──▶ annotation ──▶ server ──▶ web-ui
              measurement    verdict   consequence    storage    display
```

## engine-dsp (Python)

Reads the ABIF files and turns signal into numbers. Nothing here knows about genes.

`abi_parser.py` reads the filter wheel order from the file rather than assuming a channel
order, so a trace from any instrument maps to A, C, G and T correctly, and exposes both the
analysed signal the peak locations index and the raw signal underneath it.

`metrics.py` measures read quality: Phred mean and the minimum over a rolling window,
signal-to-noise per channel and overall, peak spacing and its spread, and the secondary-peak
background that betrays a mixture. It can restrict all of this to a quality-trimmed region
upstream of the cut, where a mixed read is still clean.

`deconvolution.py` fits the edited trace against the control as a non-negative least-squares
problem over candidate frame shifts, which gives each indel allele a frequency and the fit an
R². `base_editing.py`, `hdr.py` and `prime_editing.py` do the same work for the chemistries
whose product is a substitution rather than a length change, where the edited molecules sit
inside the unedited peak and must not be counted twice.

`analysis.py` is the orchestrator and `cli.py` the interface: one JSON request in, one JSON
document out, so the engine can be used without the rest of TracePulse.

## rules (TypeScript)

Turns measurements into verdicts. This is a fixed set of written rules, not a trained model,
and every verdict carries the reason and the threshold that produced it.

`evaluator.ts` holds the quality gate: it decides whether a read can be interpreted at all,
names the wet-lab failure mode when it cannot (low template, polyclonal contamination, primer
dimer, early dye blob), and classifies the genotype from the allele frequencies, counted
against the copies of the locus the cells carry.

`gates.ts` holds the checks around that gate: experimental design problems caught before the
numbers are trusted, settings to retry a poorly fitted read with, plate-level anomalies such
as an edited negative control, whether a clone's forward and reverse reads agree, what the
predicted structure says about the alleles, what the cell line implies, and the check of a
written assessment against the facts it was given.

`schema.ts` is the contract between the Python engine and everything downstream.

## annotation (TypeScript)

Works out what the edit means for the gene and the protein.

`ensembl.ts` and `uniprot.ts` are the clients, each with a disk cache and a bundled fallback
copy so the package works offline. `orf.ts` translates each allele and tracks the reading
frame; `nmd.ts` applies the 50–55 nt rule to a premature stop; `consequences.ts` gives the
codon-level consequence of a substitution; `genome_map.ts` places a read on the genome;
`variants.ts` looks up what is known at an edited base; `regulation.ts`, `pdb.ts`,
`alphafold.ts` and `cellosaurus.ts` add the remaining context. `gel.ts` draws the expected
gel for a rescue, whose primers the Python engine designs with Primer3.

`pipeline.ts` runs the sequence and assembles the assessment report. `llm.ts` is the only
place a model is contacted, and only for the written summary.

## server (TypeScript, Fastify)

`app.ts` is the API. `python.ts` runs the engine as a subprocess with a concurrency limit and
a bounded queue, so a burst of requests waits rather than exhausting the machine. `jobs.ts`
runs an analysis in the background and reports the stage it has reached. `store.ts` keeps
analyses on disk as JSON next to the files they were run with, so an analysis can be opened or
run again later. `contract.ts` is the single definition of what the API returns, imported by
the web application, so the two cannot drift apart.

## web-ui (React)

A page per analysis with tabs for the outcome, the chromatogram, read quality and the
sequence. Exports are rendered in the browser from the same data the page shows, so a figure
and the page cannot disagree. The design tokens in `src/design` are the single source of the
palette, and a test asserts that the exports stay light whatever the application's theme.
