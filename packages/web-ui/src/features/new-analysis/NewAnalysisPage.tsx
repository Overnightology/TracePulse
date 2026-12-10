import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { api } from "../../api/client";
import type { AnalysisRecord, DesignCheckInput, EditingMode, GeneSuggestion, GuideHit, Issue, JobStage, SampleSource, Species } from "../../api/types";
import { Button } from "../../design/components/Button";
import { Dropzone } from "../../design/components/Dropzone";
import { Field, type FieldStatus } from "../../design/components/Field";
import { HelpTip } from "../../design/components/HelpTip";
import { Segmented, type SegmentedOption } from "../../design/components/Segmented";
import { HUMAN } from "../../lib/species";
import { useDebounced } from "../../lib/useDebounced";
import { IssueNotices } from "../results/IssueNotices";
import { describeDesign, describeHit, describePeg } from "./describe";
import { ExamplesColumn } from "./ExamplesColumn";
import { loadExample, type ExampleEntry } from "./examples";
import { Masthead } from "./Masthead";
import { presetFromAnalysis, type FormPreset } from "./preset";
import { RunAnimation } from "./RunAnimation";
import { runSteps, stepCeiling, type RunPlan } from "./runSteps";

/** An Ensembl ID names one gene already; only names are worth suggesting for. */
const STABLE_ID = /^ENS[A-Z]*[GT]\d/i;

const MODE_OPTIONS: SegmentedOption<EditingMode>[] = [
  { value: "KNOCKOUT", label: "Knockout" },
  { value: "BASE_EDITING", label: "Base editing" },
  { value: "HDR", label: "HDR" },
  { value: "PRIME_EDITING", label: "Prime editing" },
];
const EDITOR_OPTIONS: SegmentedOption<"CBE" | "ABE">[] = [
  { value: "CBE", label: "CBE · C→T" },
  { value: "ABE", label: "ABE · A→G" },
];
const SOURCE_OPTIONS: SegmentedOption<SampleSource>[] = [
  { value: "CLONE", label: "Single-cell derived clone" },
  { value: "POOL", label: "Pool of edited cells" },
];

function Section({ n, title, optional, children }: { n: number; title: string; optional?: boolean; children: ReactNode }) {
  return (
    <section className="tp-section">
      <h2 className="tp-section-title">
        <span className="tp-step">{String(n).padStart(2, "0")}</span>
        {title}
        {optional && <span className="tp-optional">Optional</span>}
      </h2>
      {children}
    </section>
  );
}

/** The run animation stays up at least this long, and for as long as the analysis takes. */
export const MIN_RUN_MS = 30_000;

export function NewAnalysisPage({ minRunMs = MIN_RUN_MS }: { minRunMs?: number }) {
  const navigate = useNavigate();
  // ?from=<id> fills the form with the files and settings of an earlier analysis, to run it again
  const [params] = useSearchParams();
  const fromId = params.get("from");
  // ?example=<key> fills the form with one of the bundled examples
  const exampleKey = params.get("example");
  const [loadedExample, setLoadedExample] = useState<ExampleEntry | null>(null);
  const [loadedFrom, setLoadedFrom] = useState<AnalysisRecord | null>(null);
  const [loadStatus, setLoadStatus] = useState<FieldStatus>(null);
  const [reference, setReference] = useState<File | null>(null);
  const [refToken, setRefToken] = useState<string | null>(null);
  const [refStatus, setRefStatus] = useState<FieldStatus>(null);
  const [reverseReference, setReverseReference] = useState<File | null>(null);
  const [samples, setSamples] = useState<File[]>([]);
  const [guide, setGuide] = useState("");
  const [guideHit, setGuideHit] = useState<GuideHit | null>(null);
  const [guideStatus, setGuideStatus] = useState<FieldStatus>(null);
  const [guide2, setGuide2] = useState("");
  const [guide2Ok, setGuide2Ok] = useState(false);
  const [guide2Status, setGuide2Status] = useState<FieldStatus>(null);
  const [mode, setMode] = useState<EditingMode>("KNOCKOUT");
  const [editor, setEditor] = useState<"CBE" | "ABE">("CBE");
  const [windowStart, setWindowStart] = useState(4);
  const [windowEnd, setWindowEnd] = useState(8);
  const [donor, setDonor] = useState("");
  const [donorOk, setDonorOk] = useState(false);
  const [donorStatus, setDonorStatus] = useState<FieldStatus>(null);
  const [pegrna, setPegrna] = useState("");
  const [pegOk, setPegOk] = useState(false);
  const [pegStatus, setPegStatus] = useState<FieldStatus>(null);
  const [speciesList, setSpeciesList] = useState<Species[]>([HUMAN]);
  const [species, setSpecies] = useState(HUMAN.id);
  const [target, setTarget] = useState("");
  const [uniprot, setUniprot] = useState("");
  const [cellLine, setCellLine] = useState("");
  const [locusCopies, setLocusCopies] = useState("");
  const [cellLineStatus, setCellLineStatus] = useState<FieldStatus>(null);
  const [cellLineIssues, setCellLineIssues] = useState<Issue[]>([]);
  const [transcriptIssues, setTranscriptIssues] = useState<Issue[]>([]);
  const [transcriptStatus, setTranscriptStatus] = useState<FieldStatus>(null);
  const [source, setSource] = useState<SampleSource | null>(null);
  const [name, setName] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [runStartedAt, setRunStartedAt] = useState<number | null>(null);
  const [plannedSteps, setRunSteps] = useState<string[]>([]);
  const [runFinished, setRunFinished] = useState(false);
  // The stage the server reports for the run under way; null until it has said one
  const [runPlan, setRunPlan] = useState<RunPlan | null>(null);
  const [runStage, setRunStage] = useState<JobStage | null>(null);
  const [runWaiting, setRunWaiting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const debouncedGuide = useDebounced(guide.trim(), 350);
  const debouncedGuide2 = useDebounced(guide2.trim(), 350);
  const debouncedDonor = useDebounced(donor.trim(), 450);
  const debouncedPegrna = useDebounced(pegrna.trim(), 450);
  const [designIssues, setDesignIssues] = useState<Issue[]>([]);
  const debouncedCellLine = useDebounced(`${cellLine.trim()}|${target.trim()}|${locusCopies.trim()}|${species}`, 450);
  const debouncedTarget = useDebounced(`${target.trim()}|${guide.trim()}|${species}`, 600);
  const chosenSpecies = speciesList.find((s) => s.id === species) ?? HUMAN;
  const [geneSuggestions, setGeneSuggestions] = useState<GeneSuggestion[]>([]);
  const debouncedGeneName = useDebounced(`${target.trim()}|${species}`, 250);

  /** Fills every field at once, from an earlier analysis or an example. */
  const applyPreset = (p: FormPreset) => {
    setMode(p.mode);
    setReference(p.reference);
    setReverseReference(p.reverseReference);
    setSamples(p.samples);
    setSource(p.source);
    setGuide(p.guide);
    setGuide2(p.guide2);
    if (p.baseEditor) {
      setEditor(p.baseEditor.type);
      setWindowStart(p.baseEditor.window_start);
      setWindowEnd(p.baseEditor.window_end);
    }
    setDonor(p.donor);
    setPegrna(p.pegrna);
    setSpecies(p.species);
    setTarget(p.target);
    setUniprot(p.uniprot);
    setCellLine(p.cellLine);
    setLocusCopies(p.locusCopies);
    setName(p.name);
  };

  // The species a target can come from; human alone if the list cannot be loaded
  useEffect(() => {
    let alive = true;
    api.listSpecies().then(
      (list) => alive && list.length > 0 && setSpeciesList(list),
      () => undefined
    );
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    if (!fromId) return;
    let alive = true;
    setLoadStatus({ tone: "muted", text: "Loading the earlier analysis…" });
    (async () => {
      const [record, inputs] = await Promise.all([api.getAnalysis(fromId), api.listInputs(fromId)]);
      const files = await Promise.all(inputs.map((i) => api.getInput(fromId, i).then((file) => ({ role: i.role, file }))));
      if (!alive) return;
      applyPreset(presetFromAnalysis(record, files));
      setLoadedFrom(record);
      setLoadStatus(
        files.some((f) => f.role === "reference")
          ? null
          : { tone: "bad", text: "The reference read of that analysis was not found; add it again" }
      );
    })().catch((e: Error) => alive && setLoadStatus({ tone: "bad", text: e.message }));
    return () => {
      alive = false;
    };
  }, [fromId]);

  useEffect(() => {
    if (!exampleKey) return;
    let alive = true;
    setLoadStatus({ tone: "muted", text: "Loading the example…" });
    loadExample(exampleKey).then(
      ({ entry, preset, missing }) => {
        if (!alive) return;
        applyPreset(preset);
        setLoadedExample(entry);
        setLoadStatus(
          missing.length > 0
            ? { tone: "bad", text: `Could not load ${missing.join(", ")}; add ${missing.length === 1 ? "it" : "them"} by hand` }
            : null
        );
      },
      (e: Error) => alive && setLoadStatus({ tone: "bad", text: e.message })
    );
    return () => {
      alive = false;
    };
  }, [exampleKey]);

  useEffect(() => {
    setRefToken(null);
    if (!reference) {
      setRefStatus(null);
      return;
    }
    let alive = true;
    setRefStatus({ tone: "muted", text: "Reading reference…" });
    api.uploadReference(reference).then(
      (r) => {
        if (!alive) return;
        setRefToken(r.token);
        setRefStatus(null);
      },
      (e: Error) => alive && setRefStatus({ tone: "bad", text: e.message })
    );
    return () => {
      alive = false;
    };
  }, [reference]);

  useEffect(() => {
    setGuideHit(null);
    if (!debouncedGuide) {
      setGuideStatus(null);
      return;
    }
    if (!refToken) {
      setGuideStatus({ tone: "muted", text: "Add a reference to check the guide" });
      return;
    }
    let alive = true;
    setGuideStatus({ tone: "muted", text: "Checking…" });
    api.checkGuide(refToken, debouncedGuide).then(
      ({ guide_hit }) => {
        if (!alive) return;
        setGuideHit(guide_hit);
        setGuideStatus({ tone: "ok", text: describeHit(guide_hit) });
      },
      (e: Error) => alive && setGuideStatus({ tone: "bad", text: e.message })
    );
    return () => {
      alive = false;
    };
  }, [debouncedGuide, refToken]);

  useEffect(() => {
    setDonorOk(false);
    if (mode !== "HDR" || !debouncedDonor) {
      setDonorStatus(null);
      return;
    }
    if (!refToken) {
      setDonorStatus({ tone: "muted", text: "Add a reference to check the donor" });
      return;
    }
    let alive = true;
    api.checkDonor(refToken, debouncedDonor).then(
      ({ design }) => {
        if (!alive) return;
        setDonorOk(true);
        setDonorStatus({ tone: "ok", text: describeDesign(design) });
      },
      (e: Error) => alive && setDonorStatus({ tone: "bad", text: e.message })
    );
    return () => {
      alive = false;
    };
  }, [debouncedDonor, refToken, mode]);

  useEffect(() => {
    setPegOk(false);
    if (mode !== "PRIME_EDITING" || !debouncedPegrna) {
      setPegStatus(null);
      return;
    }
    if (!refToken || !guideHit) {
      setPegStatus({ tone: "muted", text: "Add a reference and a guide to check the extension" });
      return;
    }
    let alive = true;
    api.checkPegrna(refToken, guideHit.guide, debouncedPegrna).then(
      ({ peg_design }) => {
        if (!alive) return;
        setPegOk(true);
        setPegStatus({ tone: "ok", text: describePeg(peg_design) });
      },
      (e: Error) => alive && setPegStatus({ tone: "bad", text: e.message })
    );
    return () => {
      alive = false;
    };
  }, [debouncedPegrna, refToken, guideHit, mode]);

  useEffect(() => {
    setGuide2Ok(false);
    if (mode !== "KNOCKOUT" || !debouncedGuide2) {
      setGuide2Status(null);
      return;
    }
    if (!refToken) {
      setGuide2Status({ tone: "muted", text: "Add a reference to check the guide" });
      return;
    }
    let alive = true;
    setGuide2Status({ tone: "muted", text: "Checking…" });
    api.checkGuide(refToken, debouncedGuide2).then(
      ({ guide_hit }) => {
        if (!alive) return;
        setGuide2Ok(true);
        setGuide2Status({ tone: "ok", text: describeHit(guide_hit) });
      },
      (e: Error) => alive && setGuide2Status({ tone: "bad", text: e.message })
    );
    return () => {
      alive = false;
    };
  }, [debouncedGuide2, refToken, mode]);

  // The cell line: Cellosaurus identity, and with a target, DepMap copy number and essentiality
  useEffect(() => {
    const [q, gene, copies, cellSpecies] = debouncedCellLine.split("|");
    setCellLineIssues([]);
    if (!q) {
      setCellLineStatus(null);
      return;
    }
    let alive = true;
    setCellLineStatus({ tone: "muted", text: "Looking up…" });
    api.checkCellLine(q, gene, copies, cellSpecies).then(
      (r) => {
        if (!alive) return;
        setCellLineStatus(
          r.accession
            ? {
                tone: "ok",
                text: [
                  r.name,
                  r.ploidy ? `${r.ploidy.label} (${r.ploidy.source})` : "ploidy unknown",
                  r.accession,
                  r.depmap_id ? `DepMap ${r.depmap_id}` : "not in DepMap",
                ].join(" · "),
              }
            : { tone: "bad", text: "Not found in Cellosaurus" }
        );
        setCellLineIssues(r.issues.filter((i) => i.code !== "UNKNOWN_CELL_LINE"));
      },
      (e: Error) => alive && setCellLineStatus({ tone: "bad", text: e.message })
    );
    return () => {
      alive = false;
    };
  }, [debouncedCellLine]);

  // The species' own gene symbols matching what is typed, so a human name in a mouse or fish shows its real counterpart.
  // Symbols only: an option label replaces the symbol in some browsers, which then list full gene names
  useEffect(() => {
    const [gene, geneSpecies] = debouncedGeneName.split("|");
    if (gene.length < 2 || STABLE_ID.test(gene)) {
      setGeneSuggestions([]);
      return;
    }
    let alive = true;
    api.suggestGenes(gene, geneSpecies).then(
      (r) => alive && setGeneSuggestions(r.suggestions),
      () => alive && setGeneSuggestions([])
    );
    return () => {
      alive = false;
    };
  }, [debouncedGeneName]);

  // Which transcripts of the gene the cut reaches, as soon as a gene and a guide are typed
  useEffect(() => {
    const [gene, protospacer, geneSpecies] = debouncedTarget.split("|");
    setTranscriptIssues([]);
    if (!gene || protospacer.length < 17) {
      setTranscriptStatus(null);
      return;
    }
    let alive = true;
    setTranscriptStatus({ tone: "muted", text: "Checking transcripts…" });
    api.checkTranscripts(gene, protospacer, geneSpecies).then(
      (r) => {
        if (!alive) return;
        setTranscriptStatus(
          r.coverage
            ? { tone: r.coverage.coding_hit === r.coverage.coding_total ? "ok" : "muted", text: `${r.coverage.coding_hit} of ${r.coverage.coding_total} transcripts cut` }
            : { tone: "muted", text: r.message ?? "Transcripts not checked" }
        );
        setTranscriptIssues(r.note ? [r.note] : []);
      },
      (e: Error) => alive && setTranscriptStatus({ tone: "muted", text: e.message })
    );
    return () => {
      alive = false;
    };
  }, [debouncedTarget]);

  // The rule engine's design checks, once the guide is placed and any donor or extension has been read
  const designInput: DesignCheckInput | null =
    refToken && guideHit
      ? {
          token: refToken,
          guide: debouncedGuide,
          mode,
          ...(mode === "HDR" && donorOk ? { donor: debouncedDonor } : {}),
          ...(mode === "PRIME_EDITING" && pegOk ? { pegrna_extension: debouncedPegrna } : {}),
          ...(mode === "BASE_EDITING" ? { editor, window_start: windowStart, window_end: windowEnd } : {}),
        }
      : null;
  const designKey = useDebounced(designInput ? JSON.stringify(designInput) : "", 300);
  useEffect(() => {
    if (!designKey) {
      setDesignIssues([]);
      return;
    }
    let alive = true;
    api.checkDesign(JSON.parse(designKey) as DesignCheckInput).then(
      ({ issues }) => alive && setDesignIssues(issues),
      () => undefined // the guide, donor and extension fields report their own errors
    );
    return () => {
      alive = false;
    };
  }, [designKey]);

  const guide2Pending = mode === "KNOCKOUT" && guide2.trim() !== "" && !guide2Ok;
  const templateOk = mode === "HDR" ? donorOk : mode === "PRIME_EDITING" ? pegOk : true;
  const copiesValid = locusCopies.trim() === "" || /^[1-8]$/.test(locusCopies.trim());
  const ready = Boolean(copiesValid && refToken && reference && samples.length > 0 && source && guideHit && templateOk && !guide2Pending && !submitting);

  const missingRequirements: string[] = [];
  if (!reference || !refToken) missingRequirements.push("Reference trace");
  if (samples.length === 0) missingRequirements.push("Edited trace(s)");
  if (samples.length > 0 && !source) missingRequirements.push("Clone or pool");
  if (!guideHit) missingRequirements.push("Valid 17–23 nt protospacer");
  if (!templateOk) missingRequirements.push(mode === "HDR" ? "Valid ssODN" : "Valid pegRNA");
  if (guide2Pending) missingRequirements.push("Second sgRNA");
  if (!copiesValid) missingRequirements.push("Copies (1–8)");

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!ready || !refToken || !reference || !source) return;
    setSubmitting(true);
    setSubmitError(null);
    const started = Date.now();
    const planned: RunPlan = {
      mode,
      samples: samples.length,
      source,
      guide2: mode === "KNOCKOUT" && guide2.trim() !== "",
      reverse: mode === "KNOCKOUT" && reverseReference !== null,
      target,
      cellLine,
    };
    setRunPlan(planned);
    setRunStage(null);
    setRunWaiting(false);
    // Waiting for a free engine can come between two stages; it does not take the steps back
    const onStage = (stage: JobStage) => {
      setRunWaiting(stage === "queued");
      if (stage !== "queued") setRunStage(stage);
    };
    setRunSteps(runSteps(planned));
    setRunFinished(false);
    setRunStartedAt(started);
    const fields: Record<string, string> = {
      name: name.trim(),
      guide: guide.trim(),
      mode,
      target: target.trim(),
      species,
      uniprot: uniprot.trim(),
      cell_line: cellLine.trim(),
      locus_copies: locusCopies.trim(),
      sample_source: source,
      reference_token: refToken,
      reference_name: reference.name,
    };
    if (mode === "BASE_EDITING") Object.assign(fields, { editor, window_start: String(windowStart), window_end: String(windowEnd) });
    if (mode === "HDR") fields.donor = donor.trim();
    if (mode === "PRIME_EDITING") fields.pegrna_extension = pegrna.trim();
    if (mode === "KNOCKOUT" && guide2.trim()) fields.guide2 = guide2.trim();
    const form = new FormData();
    for (const [k, v] of Object.entries(fields)) form.append(k, v);
    if (reverseReference && mode === "KNOCKOUT") form.append("reference_reverse", reverseReference, reverseReference.name);
    for (const f of samples) form.append("samples", f, f.name);
    try {
      const { id } = await api.createAnalysis(form, onStage);
      setRunFinished(true);
      const rest = minRunMs - (Date.now() - started);
      if (rest > 0) await new Promise((r) => setTimeout(r, rest));
      navigate(`/analyses/${id}`);
    } catch (err) {
      // A failed run is reported at once rather than after the animation's minimum
      setSubmitError((err as Error).message);
      setSubmitting(false);
      setRunStartedAt(null);
    }
  };

  const hasInput = reference !== null || reverseReference !== null || samples.length > 0 || guide.trim() !== "";

  return (
    <div className="tp-submit">
      <Masthead />
      <div className="tp-submit-body">
        <ExamplesColumn hasInput={hasInput} />
        <form className="tp-form" onSubmit={submit}>
          {runStartedAt !== null && (
            // The steps finish a little before the minimum, so the last tick is seen
            <RunAnimation
              startedAt={runStartedAt}
              steps={plannedSteps}
              spanMs={minRunMs * 0.9}
              finished={runFinished}
              // A server that answers only at the end reports no stage: the clock alone decides then
              ceiling={runPlan && (runStage || runWaiting) ? stepCeiling(runPlan, runStage ?? "queued") : undefined}
              waiting={runWaiting}
            />
          )}
          {loadedFrom && (
            <p className="tp-notice" data-testid="reanalysis-notice">
              Files and settings from {loadedFrom.name} <HelpTip topic="reanalyse" />
            </p>
          )}
          {loadedExample && (
            <p className="tp-notice tp-notice--info" data-testid="example-notice">
              Loaded example: {loadedExample.title} (simulated reads)
            </p>
          )}
          {loadStatus && <p className={loadStatus.tone === "bad" ? "tp-error" : "tp-muted"}>{loadStatus.text}</p>}

          {/* The experiment first, so the sections below show only the fields it needs */}
          <Section n={1} title="Editing">
            <Field label="Editing type" help="mode">
              <Segmented label="Editing type" value={mode} options={MODE_OPTIONS} onChange={setMode} testId="mode-select" />
            </Field>
            {mode === "BASE_EDITING" && (
              <div className="tp-row">
                <Field label="Editor" help="editor">
                  <Segmented label="Editor" value={editor} options={EDITOR_OPTIONS} onChange={setEditor} />
                </Field>
                <Field label="Window" help="window">
                  <div className="tp-range">
                    <input className="tp-input num" type="number" min={1} max={20} value={windowStart} aria-label="Window start" onChange={(e) => setWindowStart(Number(e.target.value))} />
                    <span className="tp-muted">to</span>
                    <input className="tp-input num" type="number" min={1} max={20} value={windowEnd} aria-label="Window end" onChange={(e) => setWindowEnd(Number(e.target.value))} />
                  </div>
                </Field>
              </div>
            )}
            {mode === "HDR" && (
              <Field label="Donor ssODN" help="donor" htmlFor="donor" status={donorStatus}>
                <textarea id="donor" className="tp-input mono" rows={3} value={donor} onChange={(e) => setDonor(e.target.value)} spellCheck={false} />
              </Field>
            )}
            {mode === "PRIME_EDITING" && (
              <Field label="pegRNA 3′ extension" help="pegrna" htmlFor="pegrna" status={pegStatus}>
                <textarea
                  id="pegrna"
                  className="tp-input mono"
                  rows={2}
                  value={pegrna}
                  onChange={(e) => setPegrna(e.target.value)}
                  placeholder="RT template + PBS, 5′ to 3′"
                  spellCheck={false}
                  data-testid="pegrna-input"
                />
              </Field>
            )}
          </Section>

          <Section n={2} title="Samples">
            <div className="tp-grid-2">
              <Field label="Reference" help="reference" status={refStatus}>
                <Dropzone
                  label="Reference"
                  files={reference ? [reference] : []}
                  onFiles={(f) => setReference(f[0] ?? null)}
                  onRemove={() => setReference(null)}
                  testId="reference-input"
                />
              </Field>
              <Field label="Edited samples" help="edited">
                <Dropzone
                  label="Edited samples"
                  multiple
                  files={samples}
                  onFiles={(f) => setSamples((cur) => [...cur, ...f])}
                  onRemove={(i) => setSamples((cur) => cur.filter((_, j) => j !== i))}
                  onClear={() => setSamples([])}
                  testId="samples-input"
                />
              </Field>
            </div>
            {mode === "KNOCKOUT" && (
              <Field label="Reverse reference" help="reverseReference">
                <Dropzone
                  label="Reverse reference"
                  files={reverseReference ? [reverseReference] : []}
                  onFiles={(f) => setReverseReference(f[0] ?? null)}
                  onRemove={() => setReverseReference(null)}
                  testId="reverse-reference-input"
                />
              </Field>
            )}
            {samples.length > 0 && (
              <Field label="Clone or pool?" help="sampleSource">
                <Segmented label="Sample source" value={source} options={SOURCE_OPTIONS} onChange={setSource} testId="source-select" />
              </Field>
            )}
          </Section>

          <Section n={3} title="Guide">
            <Field label="sgRNA" help="guide" htmlFor="guide" status={guideStatus}>
              <input
                id="guide"
                className="tp-input mono"
                value={guide}
                onChange={(e) => setGuide(e.target.value)}
                placeholder="17–23 nt protospacer"
                spellCheck={false}
                autoComplete="off"
                data-testid="guide-input"
              />
            </Field>
            {mode === "KNOCKOUT" && (
              <Field label="Second sgRNA" help="guide2" htmlFor="guide2" status={guide2Status}>
                <input
                  id="guide2"
                  className="tp-input mono"
                  value={guide2}
                  onChange={(e) => setGuide2(e.target.value)}
                  placeholder="Optional, for excision"
                  spellCheck={false}
                  autoComplete="off"
                  data-testid="guide2-input"
                />
              </Field>
            )}
            {designIssues.length > 0 && (
              <div className="tp-design-checks" data-testid="design-checks">
                <IssueNotices issues={designIssues} />
              </div>
            )}
          </Section>

          <Section n={4} title="Target" optional>
            <div className="tp-grid-2">
              <Field label="Species" help="species" htmlFor="species">
                <select id="species" className="tp-select" value={species} onChange={(e) => setSpecies(e.target.value)}>
                  {speciesList.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.label} · {s.assembly}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Gene or transcript" help="target" htmlFor="target" status={transcriptStatus}>
                <input
                  id="target"
                  className="tp-input"
                  value={target}
                  onChange={(e) => setTarget(e.target.value)}
                  placeholder={chosenSpecies.example}
                  list="target-genes"
                  autoComplete="off"
                />
                <datalist id="target-genes" data-testid="gene-suggestions">
                  {geneSuggestions.map((g) => (
                    <option key={g.symbol} value={g.symbol} />
                  ))}
                </datalist>
              </Field>
            </div>
            <div className="tp-grid-2">
              <Field label="UniProt" help="uniprot" htmlFor="uniprot">
                <input id="uniprot" className="tp-input mono" value={uniprot} onChange={(e) => setUniprot(e.target.value)} placeholder="Optional" />
              </Field>
            </div>
            <div className="tp-grid-2">
              <Field
                label="Cell line"
                help="cellLine"
                htmlFor="cell-line"
                status={cellLineStatus ?? { tone: "muted", text: "Optional; used to name its ploidy" }}
              >
                <input
                  id="cell-line"
                  className="tp-input"
                  value={cellLine}
                  onChange={(e) => setCellLine(e.target.value)}
                  placeholder="HAP1, HEK293T, K562…"
                  autoComplete="off"
                  data-testid="cell-line-input"
                />
              </Field>
              <Field
                label="Copies at cut site"
                help="locusCopies"
                htmlFor="locus-copies"
                status={copiesValid ? null : { tone: "bad", text: "A whole number from 1 to 8" }}
              >
                <input
                  id="locus-copies"
                  className="tp-input num"
                  inputMode="numeric"
                  value={locusCopies}
                  onChange={(e) => setLocusCopies(e.target.value)}
                  placeholder="Auto"
                  data-testid="locus-copies-input"
                />
              </Field>
            </div>
            {transcriptIssues.length > 0 && (
              <div className="tp-design-checks" data-testid="transcript-checks">
                <IssueNotices issues={transcriptIssues} />
              </div>
            )}
            {cellLineIssues.length > 0 && (
              <div className="tp-design-checks" data-testid="cell-line-checks">
                <IssueNotices issues={cellLineIssues} />
              </div>
            )}
          </Section>

          <footer className="tp-form-foot">
            <input className="tp-input" value={name} onChange={(e) => setName(e.target.value)} placeholder="Analysis name" aria-label="Analysis name" />
            <Button type="submit" variant="primary" disabled={!ready} data-testid="run-analysis">
              {submitting ? "Running…" : "Run analysis"}
            </Button>
            {!ready && !submitting && missingRequirements.length > 0 && (
              <span className="tp-muted" style={{ fontSize: "var(--fs-xs)" }}>
                Needed to run: {missingRequirements.join(" · ")}
              </span>
            )}
          </footer>
          {submitError && (
            <p className="tp-error" role="alert">
              {submitError}
            </p>
          )}
        </form>
      </div>
    </div>
  );
}
