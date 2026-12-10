"""ssODN donor alignment and HDR quantification by NNLS."""

from __future__ import annotations

from dataclasses import asdict, dataclass, field
from typing import Any, Dict, List, Optional, Tuple

import numpy as np
from scipy.optimize import nnls

from tracepulse_dsp.alignment import reverse_complement
from tracepulse_dsp.baseline import subtract_channel_baselines
from tracepulse_dsp.deconvolution import allele_source_index, format_shift_key
from tracepulse_dsp.models import TraceData

BASES = ("A", "C", "G", "T")


class DonorDesignError(ValueError):
    """Raised when an ssODN cannot be anchored to the reference or contains no edit."""


@dataclass
class HdrDesign:
    donor_orientation: str
    left_arm_length: int
    right_arm_length: int
    ref_start: int
    ref_end: int
    insert: str
    hdr_sequence: str
    intended_edits: List[Dict[str, Any]] = field(default_factory=list)
    net_length_change: int = 0

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)


@dataclass
class HdrResult:
    hdr_fraction: float
    wt_fraction: float
    indel_fraction: float
    indel_efficiencies: Dict[str, float]
    r_squared: float
    design: HdrDesign

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)


def _prefix_anchor(donor: str, ref: str, min_len: int) -> Tuple[int, int]:
    for length in range(len(donor), min_len - 1, -1):
        pos = ref.find(donor[:length])
        if pos != -1:
            return length, pos
    return 0, -1


def _suffix_anchor(donor: str, ref: str, min_len: int, after: int) -> Tuple[int, int]:
    for length in range(len(donor), min_len - 1, -1):
        pos = ref.find(donor[-length:], after)
        if pos != -1:
            return length, pos
    return 0, -1


def design_hdr(reference_seq: str, donor: str, min_arm: int = 15) -> HdrDesign:
    """Anchor an ssODN (either strand) to the reference and derive the intended edit.

    The left arm is the longest donor prefix found in the reference, the right arm the
    longest donor suffix found downstream of it; the donor bases between the arms
    replace the reference bases between them.
    """
    ref = reference_seq.upper()
    clean = "".join(donor.split()).upper()
    if not clean or set(clean) - set("ACGT"):
        raise DonorDesignError("Donor may only contain A, C, G, T")
    best: Optional[Tuple[int, str, int, int, int, int, str]] = None
    for orientation, d in (("sense", clean), ("antisense", reverse_complement(clean))):
        left_len, left_pos = _prefix_anchor(d, ref, min_arm)
        if left_pos < 0:
            continue
        if left_len == len(d):
            raise DonorDesignError("Donor matches the reference exactly; it contains no edit")
        right_len, right_pos = _suffix_anchor(d, ref, min_arm, left_pos + 1)
        if right_pos < 0:
            continue
        if left_len + right_len > len(d):  # arms overlap on the donor (edit inside a repeat): trim the right arm
            trim = left_len + right_len - len(d)
            right_len -= trim
            right_pos += trim
        ref_start, ref_end = left_pos + left_len, right_pos
        insert = d[left_len : len(d) - right_len]
        if ref_end < ref_start:  # arms overlap on the reference: shorten the right arm
            overlap = ref_start - ref_end
            ref_end = ref_start
            right_len -= overlap
            insert = d[left_len : len(d) - right_len]
        score = left_len + right_len
        if best is None or score > best[0]:
            best = (score, orientation, left_len, right_len, ref_start, ref_end, insert)
    if best is None:
        raise DonorDesignError(
            f"Donor homology arms (>= {min_arm} nt each) were not found in the reference read"
        )
    _, orientation, left_len, right_len, s, e, insert = best
    if len(insert) == e - s:
        edits = [
            {"reference_index": s + i, "ref": ref[s + i], "alt": insert[i]}
            for i in range(len(insert))
            if ref[s + i] != insert[i]
        ]
    else:
        edits = [{"reference_index": s, "ref": ref[s:e], "alt": insert}]
    return HdrDesign(
        donor_orientation=orientation,
        left_arm_length=left_len,
        right_arm_length=right_len,
        ref_start=s,
        ref_end=e,
        insert=insert,
        hdr_sequence=ref[:s] + insert + ref[e:],
        intended_edits=edits,
        net_length_change=len(insert) - (e - s),
    )


def _hdr_source_index(h: int, design: HdrDesign) -> Optional[int]:
    """Reference index supplying HDR-allele position h (None inside a pure insertion)."""
    s, e, ins = design.ref_start, design.ref_end, design.insert
    if h < s:
        return h
    if h < s + len(ins):
        offset = h - s
        return s + offset if offset < (e - s) else None
    return h - design.net_length_change


def _column(ch, trace: TraceData, src: Optional[int], base: Optional[str], mean_amp: float) -> np.ndarray:
    if src is None or not 0 <= src < len(trace.peak_locations):
        v = np.zeros(4)
        if base in BASES:
            v[BASES.index(base)] = mean_amp
        return v
    p = trace.peak_locations[src]
    v = np.array([float(ch[b][p]) for b in BASES])
    if base in BASES and base != trace.base_calls[src].upper():
        total = float(v.max())
        v = np.zeros(4)
        v[BASES.index(base)] = total
    return v


def quantify_hdr(
    edited: TraceData,
    reference: TraceData,
    design: HdrDesign,
    cut_index: int,
    seq_offset: int = 0,
    shift_range: Tuple[int, int] = (-15, 10),
    window_length: int = 60,
) -> HdrResult:
    """Decompose the edited trace into unedited, indel and HDR alleles.

    Indel columns come from the reference trace (cut-aware). The HDR column reuses the
    reference trace where the HDR allele matches it and moves the peak into the donor
    base's channel where it differs.
    """
    ref_ch = subtract_channel_baselines(reference.channels)
    ed_ch = subtract_channel_baselines(edited.channels)
    first_edit = min([cut_index] + [x["reference_index"] for x in design.intended_edits])
    start = max(0, first_edit - 5)
    end = min(
        start + window_length,
        len(reference.peak_locations) - max(0, shift_range[1]),
        len(edited.peak_locations) - seq_offset,
    )
    if end - start < 10:
        raise ValueError(
            f"Trace too short downstream of cut site for decomposition (need >= 10 bases, have {max(0, end - start)})"
        )
    mean_amp = float(np.mean([max(ref_ch[b][reference.peak_locations[i]] for b in BASES) for i in range(start, end)]))
    y = np.concatenate([
        [float(ed_ch[b][edited.peak_locations[h + seq_offset]]) for b in BASES] for h in range(start, end)
    ])
    shifts = list(range(shift_range[0], shift_range[1] + 1))
    cols = [
        np.concatenate([_column(ref_ch, reference, allele_source_index(h, k, cut_index), None, mean_amp) for h in range(start, end)])
        for k in shifts
    ]
    hdr_seq = design.hdr_sequence
    cols.append(np.concatenate([
        _column(ref_ch, reference, _hdr_source_index(h, design), hdr_seq[h] if h < len(hdr_seq) else None, mean_amp)
        for h in range(start, end)
    ]))
    X = np.column_stack(cols)
    coeffs, _ = nnls(X, y)
    pred = X @ coeffs
    ss_tot = float(np.sum((y - y.mean()) ** 2))
    r2 = max(0.0, 1.0 - float(np.sum((y - pred) ** 2)) / ss_tot) if ss_tot > 1e-9 else 0.0
    total = float(coeffs.sum())
    fractions = coeffs / total if total > 0 else np.zeros_like(coeffs)
    indel_eff = {
        format_shift_key(k): round(float(f), 4)
        for k, f in zip(shifts, fractions[:-1])
        if k == 0 or f >= 0.005
    }
    wt = float(fractions[shifts.index(0)])
    hdr = float(fractions[-1])
    return HdrResult(
        hdr_fraction=round(hdr, 4),
        wt_fraction=round(wt, 4),
        indel_fraction=round(max(0.0, 1.0 - hdr - wt), 4),
        indel_efficiencies=indel_eff,
        r_squared=round(r2, 4),
        design=design,
    )
