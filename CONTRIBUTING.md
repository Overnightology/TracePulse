# Contributing

Bug reports, questions and patches are welcome. Open an issue or a pull request.

## Reporting a problem with an analysis

The most useful report says what the reads were, what TracePulse said, and what you expected
instead. If the reads can be shared, attach them; if they cannot, say which editing mode,
which species, how many reads, and quote the verdict and its stated reason, which the Quality
tab shows in full. A screenshot of the Quality tab is usually enough to tell a read problem
from an analysis problem.

If you can reproduce the behaviour with one of the bundled example analyses, say which one:
their allele composition is known, so the expected answer is not in doubt.

## Patches

Before opening a pull request:

```bash
npm test
```

Everything should pass. `docs/development.md` explains what each suite covers and how to
regenerate the example panel and the synthetic benchmark if your change touches the signal
path.

A few things worth knowing:

- **A new rule or a changed threshold needs a test with it.** The rules carry their reasons
  in their verdicts, and the 20-trace synthetic benchmark exists so that a threshold cannot
  move unnoticed. If a threshold should move, move it in `QC_THRESHOLDS` and say in the
  pull request why.
- **The API shape lives in `packages/server/src/contract.ts`** and is imported by the web
  application. Change it there rather than in two places.
- **Keep the determinism.** Everything TracePulse measures and decides runs without a model.
  The written assessment is the one exception, and it is checked against the computed numbers
  afterwards. Please do not add a second one.
- **User-facing text explains the thing itself**, not whose method it is or which tool it
  resembles.

## Licence of contributions

TracePulse is AGPL-3.0-only, and a commercial licence is offered alongside it. By opening a
pull request you agree that your contribution may be released under both. If that does not
suit you, say so in the pull request and we will find another way to get the fix in.

## Commercial licence and other questions

For a commercial licence, or anything that does not belong in a public issue, write to the
address on the repository's profile.
