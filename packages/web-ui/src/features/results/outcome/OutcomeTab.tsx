import type { AnalysisRecord, RecordSample } from "../../../api/types";
import { Card } from "../../../design/components/Card";
import { templatedLabel } from "../../../lib/format";
import { AlleleTable } from "./AlleleTable";
import { ConsequenceList } from "./ConsequenceList";
import { HdrBreakdown } from "./HdrBreakdown";
import { EditFractionPlot } from "./EditFractionPlot";
import { IndelHistogram } from "./IndelHistogram";
import { BaseEditTable, NucleotideQuilt } from "./NucleotideQuilt";
import { StructureViewer } from "./StructureViewer";
import { Assessment } from "./AssessmentCard";
import { useSite } from "../../../lib/publicSite";
import { site as copy } from "../../../copy/site";

/** The indel sizes, beside the templated allele when there is one. The Export tab saves this same figure as SVG. */
export function SizesFigure({ record, sample }: { record: AnalysisRecord; sample: RecordSample }) {
  return sample.hdr ? (
    // The templated allele has no size, so it gets a plot of its own on the left.
    // Both run to 100 percent, so the bars can be read against each other.
    <div className="tp-figure-pair">
      <EditFractionPlot label={templatedLabel(record.mode)} value={sample.hdr.hdr_fraction} />
      <IndelHistogram distribution={sample.indel_distribution} top={1} />
    </div>
  ) : (
    <IndelHistogram distribution={sample.indel_distribution} />
  );
}

/** In a printed report the assessment can only be read, so the card is left out until one is written. */
export function OutcomeTab({ record, sample, printed = false }: { record: AnalysisRecord; sample: RecordSample; printed?: boolean }) {
  const cut = record.core.guide_hit.cut_index;
  // The public server has no model to write it
  const { public: onPublic } = useSite();
  // A read that failed QC is not interpreted: its allele shares would only be noise
  if (sample.qc?.qc_status === "FAIL_UNREADABLE") {
    const why = sample.qc.reasons
      .filter((r) => r.startsWith("[qc_status]") || r.startsWith("[failure_mode]"))
      .map((r) => r.replace(/^\[[a-z_]+\]\s*/, ""));
    return (
      <div className="tp-panel tp-panel--bad" role="alert" data-testid="failed-read">
        <p>{copy.failedRead}</p>
        {why.length > 0 && (
          <ul>
            {why.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        )}
      </div>
    );
  }
  return (
    <div className="tp-stack-y">
      {record.mode === "BASE_EDITING" && sample.base_editing && (
        <Card title="Base conversion" help="quilt">
          {/* Two measures of the same bases: the grid is the read's own signal, the table is
              corrected against the control, and the table is what the summary reports */}
          <h3 className="tp-subhead">Signal share in the edited read (%)</h3>
          <NucleotideQuilt result={sample.base_editing} />
          <h3 className="tp-subhead">Conversion corrected against the control</h3>
          <BaseEditTable result={sample.base_editing} />
        </Card>
      )}
      {record.mode === "HDR" && sample.hdr && (
        <Card title="HDR outcome" help="hdrBreakdown">
          <HdrBreakdown hdr={sample.hdr} />
        </Card>
      )}
      {record.mode === "PRIME_EDITING" && sample.hdr && (
        <Card title="Prime editing outcome" help="primeEditBreakdown">
          <HdrBreakdown hdr={sample.hdr} label="Prime edit" />
          {record.core.peg_design && (
            <p className="tp-muted">
              PBS {record.core.peg_design.pbs_length} nt · RTT {record.core.peg_design.rtt_length} nt · {record.core.peg_design.rtt_homology_length} nt homology after the edit
            </p>
          )}
        </Card>
      )}
      {record.mode !== "BASE_EDITING" && (
        <Card title="Alleles" help="alleleTable">
          <AlleleTable alleles={sample.alleles} cutIndex={cut} />
        </Card>
      )}
      {record.mode !== "BASE_EDITING" && (
        <Card title={sample.hdr ? "Allele sizes" : "Indel sizes"} help="indelHistogram">
          <SizesFigure record={record} sample={sample} />
        </Card>
      )}
      <Card title="Consequences" help="consequences">
        <ConsequenceList sample={sample} />
      </Card>
      {!onPublic && sample.biology?.knockout && !sample.biology.knockout.gated && (!printed || sample.assessment) && (
        <Card title="Written assessment" help="assessment">
          <Assessment recordId={record.id} sample={sample} />
        </Card>
      )}
      <Card title="Protein structure" help="structure">
        <StructureViewer record={record} sample={sample} />
      </Card>
    </div>
  );
}
