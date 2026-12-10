import type { GuideHit, HdrDesign, PegDesign } from "../../api/types";

export function describeHit(hit: GuideHit): string {
  const strand = hit.strand === "+" ? "+" : "−";
  return `Found on ${strand} strand · cut after base ${hit.cut_index}${hit.pam_stripped ? " · PAM removed" : ""}`;
}

function describeEdits(d: HdrDesign): string[] {
  const subs = d.intended_edits.filter((e) => e.ref.length === 1 && e.alt.length === 1).length;
  const other = d.intended_edits.length - subs;
  const parts: string[] = [];
  if (subs > 0) parts.push(`${subs} substitution${subs === 1 ? "" : "s"}`);
  if (other > 0) parts.push(`${other} indel${other === 1 ? "" : "s"}`);
  parts.push(`${d.net_length_change >= 0 ? "+" : ""}${d.net_length_change} nt`);
  return parts;
}

export function describePeg(p: PegDesign): string {
  return [...describeEdits(p.edit), `PBS ${p.pbs_length} nt`, `RTT ${p.rtt_length} nt`].join(" · ");
}

export function describeDesign(d: HdrDesign): string {
  return [...describeEdits(d), `${d.donor_orientation} donor`].join(" · ");
}
