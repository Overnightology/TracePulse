import type { AnalysisRecord, GuideHit, Nucleotide, PairedRead, RecordSample, ViewerTrace } from "../../../api/types";
import type { ChromatogramView } from "./draw";

/** Bases shown in one window. */
export const SPAN = 60;

/** The protospacer and its PAM, shaded on the trace. */
export function guideRange(hit: GuideHit): [number, number] {
  return [Math.min(hit.protospacer_start, hit.pam_start), Math.max(hit.protospacer_end, hit.pam_start + 3)];
}

/** Bases shown before the cut when a window opens on it: 25 of the default 60, in proportion. */
export const leadIn = (span: number) => Math.round((span * 25) / 60);

/** First base of the window that opens on the cut, in the edited read. */
export function cutStart(record: AnalysisRecord, sample: RecordSample, span = SPAN): number {
  return Math.max(0, record.core.guide_hit.cut_index + (sample.alignment?.seq_offset ?? 0) - leadIn(span));
}

export interface LabelledView {
  label: string;
  view: ChromatogramView;
}

/** The reference and the edited read, from `start` in the edited read. */
export function forwardViews(
  record: AnalysisRecord,
  sample: RecordSample,
  reference: ViewerTrace,
  edited: ViewerTrace,
  start = cutStart(record, sample),
  subtract = false,
  span = SPAN,
  activeChannels?: Partial<Record<Nucleotide, boolean>>
): LabelledView[] {
  const hit = record.core.guide_hit;
  const offset = sample.alignment?.seq_offset ?? 0;
  const range = guideRange(hit);
  return [
    { label: "Reference", view: { trace: reference, startBase: start - offset, endBase: start - offset + span, cutBase: hit.cut_index, highlight: range, activeChannels } },
    {
      label: sample.file_name,
      view: {
        trace: edited,
        startBase: start,
        endBase: start + span,
        cutBase: hit.cut_index + offset,
        highlight: [range[0] + offset, range[1] + offset],
        diffRefTrace: subtract ? reference : null,
        diffOffset: offset,
        activeChannels,
      },
    },
  ];
}

/**
 * The reverse reference and the sample's reverse read, opened on the cut. `shift` is how far the
 * forward window has been moved from its cut, in bases: the reverse read reads the other strand,
 * so moving downstream on the forward read moves its window the other way, and both stay on the
 * same stretch of the locus.
 */
export function reverseViews(
  pair: PairedRead,
  hit: GuideHit,
  reference: ViewerTrace,
  edited: ViewerTrace,
  span = SPAN,
  activeChannels?: Partial<Record<Nucleotide, boolean>>,
  shift = 0,
  subtract = false
): LabelledView[] {
  const offset = pair.seq_offset;
  const start = Math.max(0, Math.min(edited.peak_locations.length - span, hit.cut_index + offset - leadIn(span) - shift));
  const range = guideRange(hit);
  return [
    { label: "Reverse reference", view: { trace: reference, startBase: start - offset, endBase: start - offset + span, cutBase: hit.cut_index, highlight: range, activeChannels } },
    {
      label: pair.file_name,
      view: {
        trace: edited,
        startBase: start,
        endBase: start + span,
        cutBase: pair.cut_index_edited,
        highlight: [range[0] + offset, range[1] + offset],
        diffRefTrace: subtract ? reference : null,
        diffOffset: offset,
        activeChannels,
      },
    },
  ];
}
