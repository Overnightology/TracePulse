import { Link } from "react-router-dom";
import { help, type HelpKey } from "./help";

/** A term and its definition, worded exactly as the tooltip that explains it in the app. */
function Term({ k }: { k: HelpKey }) {
  return (
    <div className="tp-manual-term">
      <dt>{help[k].title}</dt>
      <dd>{help[k].body}</dd>
    </div>
  );
}

function Terms({ keys }: { keys: HelpKey[] }) {
  return (
    <dl className="tp-manual-terms">
      {keys.map((k) => (
        <Term key={k} k={k} />
      ))}
    </dl>
  );
}

function ExampleLink({ k, label }: { k: string; label: string }) {
  return <Link to={`/new?example=${k}`}>Load the {label} example</Link>;
}

function BeforeYouSequence() {
  return (
    <>
      <p>
        TracePulse reads the outcome of an edit from Sanger traces of a PCR product spanning the target site. The analysis
        is only as good as the reads, so most of the work is done at the bench.
      </p>
      <h3>Amplicon and primers</h3>
      <p>
        Amplify 400 to 800 bp around the target. Place the sequencing primer so the cut site lies at least 100 bases into
        the read: the first 30 to 50 bases after a primer are unreadable, and TracePulse needs clean sequence upstream of
        the cut to compare the edited read with the control.
      </p>
      <h3>The control read</h3>
      <p>
        Sequence unedited cells from the same experiment with the same primer. Every edited read is compared against this
        control, so it must come from the same amplicon and, ideally, the same sequencing run.
      </p>
      <h3>Reverse reads</h3>
      <p>
        For single-guide knockouts you can add reads from the reverse primer. Name each pair alike, for example
        clone1_F.ab1 and clone1_R.ab1, and add an unedited reverse read as the reverse reference. TracePulse fits both
        strands and warns when they disagree.
      </p>
      <h3>Clone or pool</h3>
      <Terms keys={["sampleSource"]} />
    </>
  );
}

function RunningAnAnalysis() {
  return (
    <>
      <p>The New analysis form is filled from top to bottom. Each field checks itself as you go.</p>
      <ol>
        <li>
          <strong>Editing.</strong> Choose the editing type and, where asked, the editor, donor or pegRNA extension. The
          sections below then show only the fields that type needs.
        </li>
        <li>
          <strong>Samples.</strong> Drop the control read on Reference and the edited reads on Edited samples, then say
          whether they are clones or a pool.
        </li>
        <li>
          <strong>Guide.</strong> Paste the protospacer. TracePulse finds it on either strand of the control read and
          shows where it cuts; a guide it cannot find is flagged before anything runs.
        </li>
        <li>
          <strong>Target.</strong> Optional, but recommended: a gene symbol or Ensembl transcript lets TracePulse name the
          exon, predict the effect on the protein and check every isoform. A cell line gives the number of copies at the
          cut, which clone genotypes are judged against.
        </li>
      </ol>
      <Terms keys={["reference", "edited", "guide", "target", "cellLine", "locusCopies"]} />
      <p>
        Press Run analysis. A single sample takes under a minute; the results open when every sample is done. Any earlier
        analysis can be opened again from Analyses and run again with changed settings.
      </p>
    </>
  );
}

function EditingTypes() {
  return (
    <>
      <h3>Knockout</h3>
      <p>
        The edited trace is modelled as a mixture of the control sequence carrying different insertions and deletions at
        the cut. The share of each indel is fitted from the overlapping peaks downstream of the cut. Add a second guide to
        measure excision of the segment between two cuts.
      </p>
      <Terms keys={["editing", "knockoutScore", "excision"]} />
      <p>
        <ExampleLink k="M1_knockout_exon2" label="single-guide knockout" /> ·{" "}
        <ExampleLink k="M2_excision_promoter" label="paired-guide excision" />
      </p>
      <h3>Base editing</h3>
      <p>
        TracePulse measures, at every position of the protospacer, how much of the signal has moved from the original
        base to the edited one, and subtracts the background seen at the same base in the control.
      </p>
      <Terms keys={["editor", "window", "convertedVsControl", "bystander"]} />
      <p>
        <ExampleLink k="M3_cbe_exon4_stop" label="CBE" /> · <ExampleLink k="M4_abe_tata_box" label="ABE" />
      </p>
      <h3>HDR</h3>
      <p>
        Paste the single-stranded donor. Its homology arms are aligned to the control read to find the intended change,
        and each allele is classed as carrying the donor edit, unedited, or carrying an indel.
      </p>
      <Terms keys={["donor", "hdrFraction"]} />
      <p>
        <ExampleLink k="M5_hdr_G214R" label="HDR knock-in" />
      </p>
      <h3>Prime editing</h3>
      <p>
        Paste the pegRNA 3′ extension, RT template followed by the primer binding site. TracePulse places it at the
        guide&apos;s nick to work out the intended edit and measures it as for HDR.
      </p>
      <Terms keys={["pegrna", "primeEditFraction"]} />
      <p>
        <ExampleLink k="M6_prime_G214R" label="prime editing" />
      </p>
    </>
  );
}

function ReadingResults() {
  return (
    <>
      <p>
        Each analysis opens on a summary strip with one row per sample, followed by tabs. Every number has a small
        question mark beside it that explains it in the words used below.
      </p>
      <h3>Outcome</h3>
      <Terms keys={["alleleTable", "indelHistogram", "quilt", "consequences"]} />
      <h3>Chromatogram and Sequence</h3>
      <Terms keys={["chromatogram", "subtraction", "sequenceView"]} />
      <h3>Quality</h3>
      <Terms keys={["qc", "confidence", "metricChecks"]} />
      <h3>Written assessment</h3>
      <Terms keys={["assessment"]} />
    </>
  );
}

function WhenAReadFails() {
  return (
    <>
      <p>
        A read that fails quality control is not interpreted. TracePulse says which metric failed and what in the trace
        points to the cause, for example a low template concentration, a dye blob or polymerase slippage, and gives the
        bench steps to fix it.
      </p>
      <Terms keys={["phred", "snr", "secondary", "troubleshooting", "rescuePrimers", "cutOffset"]} />
    </>
  );
}

function Exporting() {
  return (
    <>
      <Terms keys={["exportFiles"]} />
      <p>
        The report opens in a separate window ready to print or save as PDF. It records the TracePulse version and every
        setting, so the analysis can be reproduced from it. For an analysis with several samples, Report PDF, all samples
        gives one PDF with the run, guide and target once, then each sample on pages of its own; failed samples show why
        they failed.
      </p>
    </>
  );
}

function WorkedExample() {
  return (
    <>
      <p>
        <ExampleLink k="M1_knockout_exon2" label="single-guide knockout" />. It fills the form with simulated reads from a
        Cas9 knockout at ELANE exon 2: an unedited control, single-cell clones with known genotypes, a 60% edited pool,
        two reverse reads and one read that failed.
      </p>
      <ol>
        <li>Check the form: the guide is found on the + strand, the target is the ELANE canonical transcript.</li>
        <li>Press Run analysis.</li>
        <li>
          In the summary strip, the homozygous 1 bp deletion clone reads close to 100% editing with a knockout score near
          100%; the in-frame 3 bp deletion clone is fully edited but scores low, because an in-frame deletion keeps the
          reading frame.
        </li>
        <li>Open the clone with paired reads: the forward and reverse fits agree.</li>
        <li>Open the failed read: it is not interpreted, and the Quality tab names low template concentration as the cause.</li>
      </ol>
    </>
  );
}

export const CHAPTERS = [
  { id: "before-you-sequence", title: "Before you sequence", Body: BeforeYouSequence },
  { id: "running-an-analysis", title: "Running an analysis", Body: RunningAnAnalysis },
  { id: "editing-types", title: "The four editing types", Body: EditingTypes },
  { id: "reading-the-results", title: "Reading the results", Body: ReadingResults },
  { id: "when-a-read-fails", title: "When a read fails", Body: WhenAReadFails },
  { id: "exporting", title: "Exporting", Body: Exporting },
  { id: "worked-example", title: "Worked example", Body: WorkedExample },
];
