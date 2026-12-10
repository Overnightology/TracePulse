# Configuration

Everything here is optional. TracePulse runs with no configuration at all, against the
public Ensembl and UniProt endpoints, storing its analyses under `data/`.

## Where things live

| Variable | Meaning |
|---|---|
| `TRACEPULSE_DATA_DIR` | Directory for stored analyses, caches and settings. Default `data/` in the repository root |
| `TRACEPULSE_PYTHON` | The Python interpreter that runs the analysis engine. Default `python3` |
| `TRACEPULSE_OFFLINE` | `1` makes no outside calls: no Ensembl, UniProt or PDB, and no written assessment |
| `TRACEPULSE_ENSEMBL_TIMEOUT_MS` | How long a first transcript fetch may take. Default 60000 |
| `TRACEPULSE_MAX_ENGINE_RUNS` | How many analyses may run at once. Default 2 |

A transcript fetched from Ensembl is stored under `data/cache/transcripts` and reused, so the
second analysis of a gene does not wait on the network, and works offline.

## Species

The target gene can be human (GRCh38), mouse (GRCm39), rat (mRatBN7.2) or zebrafish
(GRCz11). Pick the species next to the gene on the new-analysis form; an Ensembl identifier
such as `ENSMUST…` names its own species whatever is picked. Transcripts, proteins, NMD,
codon consequences and known variants work the same for each.

ClinVar and DepMap cover human only, so for another species the known variants carry no
clinical significance and the cell line's copy number and gene essentiality are not looked
up. The bundled offline transcript is human, so a non-human gene needs Ensembl, or a copy
cached by an earlier run.

The list lives in `packages/annotation/src/species.ts`, and any Ensembl species can be added
to it.

## The written assessment

Everything TracePulse measures and decides is deterministic and uses no model. The single
exception is the written assessment on the Outcome tab, and you choose what writes it under
**Model** in the sidebar: Anthropic's API, or any endpoint that speaks the OpenAI chat
protocol, which covers OpenRouter, a provider directly, and a model served on your own
machine by Ollama or LM Studio.

The two fields are different things, which is easy to miss. The base URL is the API root —
for OpenRouter `https://openrouter.ai/api/v1` — and is filled in when you pick a provider.
The model is the name the provider knows it by, such as
`nvidia/nemotron-3-super-120b-a12b:free`, not the address of its catalogue page. A pasted
catalogue URL is accepted and the name taken out of it.

Whatever writes the text, it is checked claim by claim against the numbers on the page, and
anything the numbers do not support is listed next to it.

The key is stored in `data/llm-settings.json`, readable only by the account running the
server. It is never returned to the browser and never written into an analysis. A server with
no settings saved falls back to the environment:

| Variable | Meaning |
|---|---|
| `TRACEPULSE_LLM_PROVIDER` | `anthropic` (default) or `openai_compatible` |
| `TRACEPULSE_LLM_BASE_URL` | e.g. `https://openrouter.ai/api/v1` |
| `TRACEPULSE_LLM_MODEL` | model name, e.g. `claude-opus-5` or `gpt-5` |
| `TRACEPULSE_LLM_API_KEY` | key for that endpoint (`OPENROUTER_API_KEY` also works) |
| `ANTHROPIC_API_KEY` | used by the Anthropic provider when no key is entered |

## Cell line and the copies at the cut

The cell line field is optional. Naming a line looks it up in Cellosaurus, which flags
misidentified lines, and TracePulse reports the line's ploidy (near-haploid, near-diploid,
near-triploid and so on): from its published karyotype for a few common lines that DepMap
misses or fits poorly (HAP1, KBM-7, HEK293, HEK293T, HCT 116, hTERT-RPE1), and otherwise from
the most common copy number in its DepMap profile.

With a gene it also takes the copies at the cut from DepMap, which is what each clone's
alleles are counted against, so a triploid line is not called biallelic. It reports how
essential the target is in that line as well. "Copies at cut site" on the form overrides
both; left empty with no cell line named, TracePulse assumes two copies.

DepMap has no open API, so download its release once:

```bash
npm --prefix packages/server run depmap:sync   # ~470 MB download, keeps ~60 MB in data/depmap
```

DepMap data: DepMap, Broad Institute (2024). DepMap 24Q4 Public. Figshare+. Dataset.
https://doi.org/10.25452/figshare.plus.27993248.v1 (CC BY 4.0).

## Known variants at an edited base

When an edit changes a base and the read can be placed on the genome, TracePulse looks that
position up in Ensembl Variation and shows any record there — dbSNP with its ClinVar
significance for human — in the Consequences table on the Outcome tab. A knockout indel has
no single changed base, so nothing is looked up for it.

Placing the read needs the transcript's genomic sequence from Ensembl, which can take half a
minute the first time. It is then cached and reused, offline included.

## Transcripts the cut reaches

Type a gene and a guide on the new-analysis form and TracePulse says how many of the gene's
annotated transcripts the cut lands in before anything is sequenced: all of them, only some
(naming the ones it misses), or none of their coding sequence. A frameshift that misses an
isoform's exons leaves that isoform expressed, so in a knockout this is worth seeing while
the guide can still be changed. The guide is located in the gene's genomic span, padded 2 kb
each side so a promoter guide is found too, and a guide that occurs more than once in the
gene is reported rather than guessed at.

## Clone or pool

Once the edited files are added, the form asks whether they come from a single-cell derived
clone or a pool of edited cells, and TracePulse judges them accordingly. A clone gets a
genotype, counted against the copies of the locus, and a read carrying more alleles than a
clone can hold is flagged. A pool is a mixture by design: TracePulse reports the share of
each outcome and does not call it mosaic or contaminated.

## Long runs

The application does not hold a request open for the length of an analysis. It sends
`Prefer: respond-async` with `POST /api/analyses`, is answered at once with the identifier
(202), then polls `GET /api/analyses/:id/status` until the status is `done` or `failed`. While
it runs, the status names the stage the server is in, and a run waiting for a free engine slot
says so. A request without the header is answered when the analysis is saved (201). Running
analyses are held in memory, so one that was under way when the server restarted has to be
started again.

## Running a public server

`TRACEPULSE_PUBLIC=1` runs TracePulse for anyone, with no sign-in in front of it. The server
then lists no analyses and the application has no History; each analysis gets a 128-bit
identifier and there is no way to delete one; analyses are removed after
`TRACEPULSE_RETENTION_DAYS` days (default 5); an analysis takes at most 100 files of 5 MB;
and the written assessment is refused. The footer of every page tells the visitor how long
results are kept.

`TRACEPULSE_IMPRINT_URL`, `TRACEPULSE_PRIVACY_URL`, `TRACEPULSE_CITE_URL` and
`TRACEPULSE_SOURCE_URL` add those links to the footer. Give a public server a data directory
of its own.

## Usage counts

The server appends one line per started analysis to `usage/runs.jsonl` in the data directory:
the day, the editing mode, the number of reads, whether the reads were the bundled examples,
and whether the run finished. It stores no address, file name, guide or gene, and it sends
nothing anywhere. With `TRACEPULSE_GEOIP_DB` set to a MaxMind country database the line also
carries the visitor's country. A visitor token — a keyed hash of the address, whose key is
held in memory and replaced daily — lets several runs on one day be counted as one visitor.

```bash
npm --prefix packages/server run usage   # counts per month
```

`TRACEPULSE_USAGE=0` switches the counting off.
