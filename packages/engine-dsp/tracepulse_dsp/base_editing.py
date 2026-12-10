"""Base-editing quantification from Sanger peak heights (EditR-style, two-channel ratio)."""

from __future__ import annotations

from dataclasses import asdict, dataclass, field
from typing import Any, Dict, List, Mapping

import numpy as np

from tracepulse_dsp.baseline import subtract_channel_baselines
from tracepulse_dsp.guide import GuideHit
from tracepulse_dsp.models import TraceData

BASES = ("A", "C", "G", "T")
COMPLEMENT = {"A": "T", "C": "G", "G": "C", "T": "A"}
EDITORS = {"CBE": ("C", "T"), "ABE": ("A", "G")}


@dataclass
class BaseEditPosition:
    protospacer_position: int
    reference_index: int
    reference_base: str
    fractions: Dict[str, float]
    converted_fraction: float
    is_source_base: bool
    in_window: bool


@dataclass
class BaseEditResult:
    editor: str
    window_start: int
    window_end: int
    target_conversion: float
    bystander_max: float
    positions: List[BaseEditPosition] = field(default_factory=list)

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)


def _peak_heights(channels: Mapping[str, np.ndarray], peak: int) -> Dict[str, float]:
    return {b: max(0.0, float(channels[b][peak])) for b in BASES}


def _to_protospacer_strand(values: Dict[str, float], strand: str) -> Dict[str, float]:
    return values if strand == "+" else {b: values[COMPLEMENT[b]] for b in BASES}


def _ratio(h: Dict[str, float], src: str, dst: str) -> float:
    denom = h[src] + h[dst]
    return h[dst] / denom if denom > 1e-9 else 0.0


def quantify_base_editing(
    edited: TraceData,
    reference: TraceData,
    hit: GuideHit,
    seq_offset: int,
    editor: str = "CBE",
    window_start: int = 4,
    window_end: int = 8,
) -> BaseEditResult:
    """Estimate per-position base conversion across the protospacer.

    Conversion = (r_ed - r_ref) / (1 - r_ref), where r = h_dst / (h_src + h_dst) on the
    protospacer strand, measured at the called peak of each base. The reference trace
    supplies the background ratio. Only positions whose reference base is the editor's
    source base (C for CBE, A for ABE) can convert.
    """
    if editor not in EDITORS:
        raise ValueError("editor must be CBE or ABE")
    src, dst = EDITORS[editor]
    ref_ch = subtract_channel_baselines(reference.channels)
    ed_ch = subtract_channel_baselines(edited.channels)
    length = hit.protospacer_end - hit.protospacer_start

    positions: List[BaseEditPosition] = []
    for p in range(1, length + 1):
        r = hit.protospacer_start + p - 1 if hit.strand == "+" else hit.protospacer_end - p
        e = r + seq_offset
        if not (0 <= e < len(edited.peak_locations) and 0 <= r < len(reference.peak_locations)):
            continue
        h_ed = _to_protospacer_strand(_peak_heights(ed_ch, edited.peak_locations[e]), hit.strand)
        h_ref = _to_protospacer_strand(_peak_heights(ref_ch, reference.peak_locations[r]), hit.strand)
        total = sum(h_ed.values()) or 1.0
        read_base = reference.base_calls[r].upper()
        ref_base = COMPLEMENT.get(read_base, "N") if hit.strand == "-" else read_base
        is_source = ref_base == src
        converted = 0.0
        if is_source:
            r_ed, r_ref = _ratio(h_ed, src, dst), _ratio(h_ref, src, dst)
            converted = float(np.clip((r_ed - r_ref) / max(1e-6, 1.0 - r_ref), 0.0, 1.0))
        positions.append(
            BaseEditPosition(
                protospacer_position=p,
                reference_index=r,
                reference_base=ref_base,
                fractions={b: round(h_ed[b] / total, 4) for b in BASES},
                converted_fraction=round(converted, 4),
                is_source_base=is_source,
                in_window=window_start <= p <= window_end,
            )
        )

    in_win = [x.converted_fraction for x in positions if x.is_source_base and x.in_window]
    out_win = [x.converted_fraction for x in positions if x.is_source_base and not x.in_window]
    return BaseEditResult(
        editor=editor,
        window_start=window_start,
        window_end=window_end,
        target_conversion=max(in_win, default=0.0),
        bystander_max=max(out_win, default=0.0),
        positions=positions,
    )
