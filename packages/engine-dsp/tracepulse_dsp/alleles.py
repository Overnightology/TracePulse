"""CRISPResso-style allele rows reconstructed from Sanger decomposition results."""

from __future__ import annotations

from dataclasses import asdict, dataclass
from typing import TYPE_CHECKING, Any, Dict, List, Mapping, Optional, Tuple

if TYPE_CHECKING:
    from tracepulse_dsp.hdr import HdrDesign


@dataclass
class AlleleRow:
    """One allele aligned to the reference around the cut site."""

    aligned_sequence: str
    reference_sequence: str
    frequency: float
    n_deleted: int
    n_inserted: int
    n_mutated: int
    category: str
    label: str
    window_start: int = 0

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)


def _indel_row(ref: str, cut: int, k: int, freq: float, w0: int, w1: int) -> AlleleRow:
    left, right_ref = ref[w0:cut], ref[cut:w1]
    if k == 0:
        return AlleleRow(left + right_ref, left + right_ref, freq, 0, 0, 0, "WT", "WT", w0)
    if k < 0:
        d = -k
        reference = left + right_ref
        # Deletions longer than the window (excisions) show as dashes to the window edge
        aligned = (left + "-" * d + ref[cut + d : w1])[: len(reference)]
        return AlleleRow(aligned, reference, freq, d, 0, 0, "INDEL", f"-{d}", w0)
    # Insertion: +1 is modelled as duplication of the base 5' of the cut (typical for SpCas9)
    inserted = ref[cut - 1] if k == 1 and cut > 0 else "N" * k
    return AlleleRow(left + inserted + right_ref, left + "-" * k + right_ref, freq, 0, k, 0, "INDEL", f"+{k}", w0)


def _hdr_row(ref: str, design: "HdrDesign", freq: float, w0: int, w1: int, label: str) -> AlleleRow:
    s, e, ins = design.ref_start, design.ref_end, design.insert
    ref_mid, width = ref[s:e], max(len(ins), e - s)
    reference = ref[w0:s] + ref_mid.ljust(width, "-") + ref[e:w1]
    aligned = ref[w0:s] + ins.ljust(width, "-") + ref[e:w1]
    overlap = min(len(ins), e - s)
    mutated = sum(1 for a, b in zip(ins[:overlap], ref_mid[:overlap]) if a != b)
    return AlleleRow(
        aligned, reference, freq,
        max(0, (e - s) - len(ins)), max(0, len(ins) - (e - s)), mutated, "HDR", label, w0,
    )


def reconstruct_alleles(
    reference_seq: str,
    cut_index: int,
    efficiencies: Mapping[str, float],
    flank: int = 20,
    min_frequency: float = 0.01,
    hdr: Optional[Tuple["HdrDesign", float]] = None,
    hdr_label: str = "HDR",
) -> List[AlleleRow]:
    """Build representative allele rows, most frequent first.

    All rows share one reference window (cut +/- flank, widened to cover an HDR edit).
    Deletions are placed starting at the cut site (their exact position inside a
    microhomology is not resolvable from Sanger data). Alleles below min_frequency
    are summed into a single "Other" row.
    """
    ref = reference_seq.upper()
    # One shared reference window, so every row lines up column by column in the table
    w0, w1 = max(0, cut_index - flank), min(len(ref), cut_index + flank)
    if hdr is not None:  # widen only when the HDR edit falls outside the window
        if hdr[0].ref_start < w0:
            w0 = max(0, hdr[0].ref_start - 3)
        if hdr[0].ref_end > w1:
            w1 = min(len(ref), hdr[0].ref_end + 3)
    rows: List[AlleleRow] = []
    other = 0.0
    for key, freq in efficiencies.items():
        k = int(str(key).replace("+", ""))
        if freq < min_frequency:
            other += freq
            continue
        rows.append(_indel_row(ref, cut_index, k, float(freq), w0, w1))
    if hdr is not None and hdr[1] >= min_frequency:
        rows.append(_hdr_row(ref, hdr[0], float(hdr[1]), w0, w1, hdr_label))
    rows.sort(key=lambda r: r.frequency, reverse=True)
    if other > 0.005:
        rows.append(AlleleRow("", "", other, 0, 0, 0, "OTHER", "Other", w0))
    return rows


def knockout_score(efficiencies: Mapping[str, float]) -> float:
    """Fraction of alleles expected to knock out the gene: frameshifts or indels of 21+ bp."""
    total = sum(efficiencies.values())
    if total <= 0:
        return 0.0
    ko = sum(
        v for key, v in efficiencies.items()
        if (k := int(str(key).replace("+", ""))) != 0 and (k % 3 != 0 or abs(k) >= 21)
    )
    return round(ko / total, 4)
