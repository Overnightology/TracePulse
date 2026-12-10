import type { KnownVariant, RecordSample, SampleBiology } from "../../../api/types";
import { HelpTip } from "../../../design/components/HelpTip";
import { pct } from "../../../lib/format";

const NMD_LABEL: Record<string, string> = { NMD_TRIGGERED: "Decay expected", NMD_ESCAPE: "Escapes decay", NO_PTC_IN_FRAME: "No early stop" };
const CERTAINTY_LABEL: Record<string, string> = { VERY_HIGH: "Very high", HIGH: "High", MODERATE: "Moderate", LOW: "Low", NONE: "None" };

const bp = (n: number) => `${n.toLocaleString("en-US")} bp`;

function cutSiteLabel(bio: SampleBiology): string {
  if (bio.cut_site_cdna) return `cDNA ${bio.cut_site_cdna}`;
  const d = bio.cut_region?.distance_to_transcript ?? null;
  switch (bio.cut_location) {
    case "INTRONIC":
      return "Intronic";
    case "PROMOTER":
      return d === null ? "Promoter region" : `Promoter region, ${bp(d)} upstream of the start site`;
    case "UPSTREAM":
      return d === null ? "Upstream of the transcript" : `Upstream, ${bp(d)} before the start site`;
    case "DOWNSTREAM":
      return d === null ? "Downstream of the transcript" : `Downstream, ${bp(d)} past the 3' end`;
    default:
      return "Not mapped";
  }
}

/** Ensembl names a feature type in snake case: CTCF_binding_site → "CTCF binding site". */
const featureLabel = (type: string) => {
  const words = type.replace(/_/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
};

function KnownVariants({ variants }: { variants: KnownVariant[] }) {
  if (variants.length === 0) return <span className="tp-muted">None</span>;
  return (
    <ul className="tp-variant-list">
      {variants.map((v) => (
        <li key={v.id}>
          {v.source === "dbSNP" ? (
            <a className="mono" href={`https://www.ncbi.nlm.nih.gov/snp/${v.id}`} target="_blank" rel="noreferrer">
              {v.id}
            </a>
          ) : (
            // Other species' variants come from sources such as EVA, which dbSNP does not serve
            <span className="mono">{v.id}</span>
          )}
          {v.source !== "dbSNP" && <span className="tp-muted"> · {v.source}</span>}
          {v.clinical_significance.length > 0 && <span className="tp-muted"> · {v.clinical_significance.join(", ")}</span>}
        </li>
      ))}
    </ul>
  );
}

export function ConsequenceList({ sample }: { sample: RecordSample }) {
  const bio = sample.biology;
  if (!bio) return <p className="tp-muted">Add a gene to see consequences</p>;
  const ko = bio.knockout && !bio.knockout.gated ? bio.knockout : null;
  const lookedUp = bio.edits.some((e) => e.known_variants !== undefined);
  return (
    <div className="tp-consequences">
      <dl className="tp-dl">
        <dt>Cut site<HelpTip topic="cutLocation" /></dt>
        <dd className={bio.cut_site_cdna ? "mono" : undefined}>{cutSiteLabel(bio)}</dd>
        {bio.cut_region?.position != null && (
          <>
            <dt>Position</dt>
            <dd className="mono">chr{bio.cut_region.chromosome}:{bio.cut_region.position.toLocaleString("en-US")}</dd>
          </>
        )}
        {bio.cut_region?.regulatory_features && (
          <>
            <dt>Regulatory element<HelpTip topic="regulatoryElement" /></dt>
            <dd>
              {bio.cut_region.regulatory_features.length === 0 ? (
                <span className="tp-muted">None annotated by Ensembl</span>
              ) : (
                bio.cut_region.regulatory_features.map((f, i) => (
                  <span key={f.id}>
                    {i > 0 && ", "}
                    {featureLabel(f.type)} <span className="mono tp-muted">{f.id}</span>
                  </span>
                ))
              )}
            </dd>
          </>
        )}
        {ko && (
          <>
            <dt>mRNA fate<HelpTip topic="nmd" /></dt>
            <dd>{NMD_LABEL[ko.nmd_overall_call.dominant_nmd_status]}</dd>
            <dt>Knockout certainty</dt>
            <dd>{CERTAINTY_LABEL[ko.nmd_overall_call.functional_knockout_certainty]}</dd>
            <dt>Cut residue</dt>
            <dd className="num">{ko.domain_disruption.cut_residue_index}</dd>
          </>
        )}
        {bio.knockout?.gated && (
          <>
            <dt>Protein impact</dt>
            <dd>Skipped by QC gate</dd>
          </>
        )}
      </dl>
      {bio.edits.length > 0 && (
        <table className="tp-table tp-table--compact">
          <thead>
            <tr>
              <th>Edit</th>
              <th>cDNA</th>
              <th>Protein</th>
              <th className="num">Alleles</th>
              {lookedUp && (
                <th>
                  Known variants <HelpTip topic="knownVariants" />
                </th>
              )}
            </tr>
          </thead>
          <tbody>
            {bio.edits.map((e, i) => (
              <tr key={i}>
                <td>{e.label}</td>
                <td className="mono">{e.hgvs_c ?? e.location.toLowerCase()}</td>
                <td className="mono">{e.hgvs_p ?? "–"}</td>
                <td className="num">{pct(e.fraction)}</td>
                {lookedUp && <td>{e.known_variants ? <KnownVariants variants={e.known_variants} /> : "–"}</td>}
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {bio.notes.map((n, i) => (
        <p key={i} className="tp-note">{n}</p>
      ))}
    </div>
  );
}
