# engine-dsp

The measurement half of TracePulse. It reads Sanger trace files, measures read quality, and
decomposes an edited trace against an unedited control into the alleles that explain it.
Nothing in this package knows about genes: it turns signal into numbers and hands them on.

It can be used on its own. One JSON request in, one JSON document out:

```bash
python -m tracepulse_dsp.cli analyze --request request.json --out-dir out/
python -m tracepulse_dsp.cli guide --reference control.ab1 --guide CTGCGCGGAGGCCACTTCTG
```

`analyze` takes the control, the edited reads, the guide and the chemistry; `guide`, `donor`,
`pegrna` and `primers` answer the smaller questions the form asks while an experiment is
still being set up. Every command exits non-zero with a machine-readable code on failure
(`GUIDE_NOT_FOUND`, `WINDOW_TOO_SHORT`, `UNREADABLE_FILE` and so on) rather than a traceback.

## Reading the files

ABIF files are read with Biopython. The channel order is taken from the file's own filter
wheel tag rather than assumed, so a trace from any instrument maps to A, C, G and T
correctly. Both signals are kept: the analysed channels that the peak locations index, and
the raw channels underneath them. Base calls and per-base quality values are read from
whichever tag revision the file carries.

## Quality metrics

For each read: the Phred mean and the minimum over a rolling window, signal-to-noise per
channel and overall, mean peak spacing and its spread, and the share of called peaks with a
second peak under them — the background that betrays a mixture of alleles.

All of this can be measured on a quality-trimmed region upstream of the cut instead of the
whole read, which is where a genuinely mixed read is still clean, so a real mixture is not
mistaken for a bad read.

## Decomposition

An indel shifts everything downstream of the cut, so a mixture of alleles is a sum of shifted
copies of the control trace. Fitting the edited trace as a non-negative least-squares
combination of those shifted copies gives each allele a frequency, and the fit an R² that
says whether the model explains the read at all.

Base editing, HDR and prime editing change no length, so their products sit inside the
unedited peak. Those are measured at the edited positions themselves, and the converted
molecules are deliberately not added to the indel fit's unedited fraction, which already
contains them.

## Simulated traces

`synthetic.py` renders traces with a known allele composition — Gaussian peaks with variable
spacing, spectral cross-talk between dye channels, baseline drift, instrument noise, and
three physical failure modes — and `elane_panel.py` builds the *ELANE* benchmark panel from
real reference sequence. Both exist so that the analysis can be tested against a known
answer. See `docs/development.md` in the repository root.

## Output

`to_trace_metric_state()` serialises the measurements to exactly the structure the rule
engine reads (`packages/rules/src/schema.ts`), which is the only contract between the two
halves of TracePulse.
