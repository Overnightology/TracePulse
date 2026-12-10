# Development

```bash
npm run setup      # install and build every package
npm run dev        # API on :8787, app on http://localhost:5173
npm test           # every unit test suite
npm run e2e        # browser test, starts both servers itself
```

`npm run dev` watches both sides. The Python engine is not watched: it is run as a
subprocess per analysis, so an edit there takes effect on the next run.

## The test suites

| Command | Covers |
|---|---|
| `cd packages/engine-dsp && python3 -m pytest -q` | ABIF parsing, quality metrics, deconvolution, every editing mode, the command line interface |
| `npm --prefix packages/rules test` | The quality gate, the genotype rules, and the 20-trace synthetic benchmark |
| `npm --prefix packages/annotation test` | Ensembl and UniProt clients, reading frame, NMD, consequences, report assembly, model providers |
| `npm --prefix packages/server test` | The API end to end, against the example reads |
| `npm --prefix packages/web-ui test` | Components, exports, design tokens |

No test needs the network: every outside client is either mocked or answered by the bundled
copy of human *ELANE* (ENST00000263621 and UniProt P08246), which is also the locus of the
example panel, so the offline path is the path the tests exercise.

One test is skipped unless the optional MaxMind country database is present
(`packages/server/tests/usage.spec.ts`).

## The example panel

`tests/fixtures/elane/` holds 39 simulated reads with a known allele composition, described
in [its own README](../tests/fixtures/elane/README.md). The generator is
`packages/engine-dsp/tracepulse_dsp/elane_panel.py`, and it re-checks every protospacer, PAM,
cut position and target base against the reference FASTA before writing a file:

```bash
cd packages/engine-dsp
python -m tracepulse_dsp.elane_panel --out ../../tests/fixtures/elane
```

The six examples offered in the application are built from that panel, with the settings each
module needs written into a README and a zip:

```bash
npm run examples   # writes packages/web-ui/public/examples
```

## The synthetic benchmark

`packages/engine-dsp/tracepulse_dsp/synthetic.py` renders 20 traces whose genotype, quality
status and failure mode are known, from pristine wild type through mosaics to three physical
failures. The Python suite regenerates their metrics into
`tests/fixtures/synthetic_20_traces_metrics.json`, and the rule engine's
`synthetic_verification.spec.ts` asserts that the rules return each trace's intended verdict.

Change anything in the signal path and both suites move together: regenerate the metrics with
the Python suite, then check the rule engine still agrees.

## Conventions

- Source of truth for the API shape is `packages/server/src/contract.ts`, imported by the web
  application. Change it there and both sides follow.
- Source of truth for the palette is `packages/web-ui/src/design`. A test asserts the exports
  stay light whatever the application's theme is.
- Thresholds live in `QC_THRESHOLDS` in `packages/rules/src/evaluator.ts`, in one place, with
  the reason text beside each one.
- Python is formatted plainly and typed where it helps; TypeScript is strict in every package.
