"""Sequence alignment and CRISPR cleavage site identification for Sanger deconvolution.

This module provides utilities to align wild-type and edited Sanger traces,
locate the Cas9/Cas12 cleavage break site (either via guide RNA matching or
unsupervised trace changepoint analysis), and define the downstream decomposition window.
"""

from __future__ import annotations

import warnings
from collections import Counter
from typing import List, Optional, Sequence, Tuple
import numpy as np

from tracepulse_dsp.metrics import calculate_secondary_peak_ratios
from tracepulse_dsp.models import TraceData


def reverse_complement(seq: str) -> str:
    """Return reverse complement of a DNA sequence."""
    trans = str.maketrans("ACGTURYSWKMBDHVNacgturyswkmbdhvn", "TGCAAYRWSMKVHDBNtgcaayrwsmkvhdbn")
    return seq.translate(trans)[::-1]


def find_sequence_offset(
    wt_sequence: str,
    ed_sequence: str,
    kmer_size: int = 15,
    search_range: Tuple[int, int] = (20, 100),
) -> int:
    """Determine the base calling offset between WT and edited sequence in the upstream region.

    Offset is defined such that: ed_index = wt_index + offset.

    Args:
        wt_sequence: Wild-type called base sequence.
        ed_sequence: Edited sample called base sequence.
        kmer_size: Length of exact matching k-mers (default: 15).
        search_range: (start, end) range of base indices in WT to search (default: 20-100).

    Returns:
        Integer offset between edited and WT sequence coordinates.
    """
    wt_upper = wt_sequence.upper()
    ed_upper = ed_sequence.upper()

    start, end = search_range
    end = min(end, len(wt_upper) - kmer_size)
    if start >= end or len(ed_upper) < kmer_size:
        return 0

    offsets = []
    for i in range(start, end):
        kmer = wt_upper[i : i + kmer_size]
        # Only use pure ACGT kmers without ambiguities
        if not set(kmer).issubset(set("ACGT")):
            continue
        if kmer in ed_upper:
            pos = ed_upper.index(kmer)
            offsets.append(pos - i)

    if not offsets:
        return 0

    most_common_offset = Counter(offsets).most_common(1)[0][0]
    return int(most_common_offset)


_IUPAC_CODES = {
    "A": "A", "C": "C", "G": "G", "T": "T",
    "R": "AG", "Y": "CT", "S": "CG", "W": "AT", "K": "GT", "M": "AC",
    "B": "CGT", "D": "AGT", "H": "ACT", "V": "ACG", "N": "ACGT",
}


def _matches_iupac(seq: str, pattern: str) -> bool:
    """Return True if `seq` matches the IUPAC nucleotide `pattern` position by position."""
    if len(seq) != len(pattern):
        return False
    return all(base in _IUPAC_CODES.get(code, "") for base, code in zip(seq.upper(), pattern.upper()))


def _find_all(haystack: str, needle: str) -> List[int]:
    """Return every (possibly overlapping) start index of `needle` in `haystack`."""
    hits: List[int] = []
    pos = haystack.find(needle)
    while pos != -1:
        hits.append(pos)
        pos = haystack.find(needle, pos + 1)
    return hits


def _guide_cut_sites(
    wt_upper: str,
    protospacer: str,
    pam: str,
    offset_from_pam: int,
    require_pam: bool,
) -> List[int]:
    """Return cut sites for every forward and reverse-strand match of `protospacer`."""
    pam_len = len(pam)
    cuts: List[int] = []

    # Forward strand: 5'-protospacer-PAM-3'; cut is offset_from_pam nt 5' of the PAM
    for pos in _find_all(wt_upper, protospacer):
        pam_start = pos + len(protospacer)
        if require_pam and not _matches_iupac(wt_upper[pam_start : pam_start + pam_len], pam):
            continue
        cuts.append(pam_start + offset_from_pam)

    # Reverse strand: forward text reads revcomp(PAM)-revcomp(protospacer)
    rc_protospacer = reverse_complement(protospacer)
    rc_pam = reverse_complement(pam)
    for pos in _find_all(wt_upper, rc_protospacer):
        if require_pam and (
            pos < pam_len or not _matches_iupac(wt_upper[pos - pam_len : pos], rc_pam)
        ):
            continue
        cuts.append(pos - offset_from_pam)

    return cuts


def find_cleavage_site_from_guide(
    wt_sequence: str,
    guide_rna: str,
    pam: str = "NGG",
    offset_from_pam: int = -3,
    require_pam: bool = True,
) -> Optional[int]:
    """Find the expected Cas cleavage site in the WT sequence using a guide RNA sequence.

    Searches both strands for the guide RNA (protospacer), requiring an adjacent PAM,
    then locates the cleavage site relative to that PAM. Falls back to the 3' 15-nt
    seed if the full guide is not found.

    Args:
        wt_sequence: Wild-type called sequence.
        guide_rna: 17-25 nt guide RNA / protospacer sequence (5'->3', without PAM).
        pam: PAM pattern in IUPAC notation (default: 'NGG').
        offset_from_pam: Offset in nt from the PAM boundary to the cut site (default: -3).
        require_pam: If True (default), only matches with an adjacent PAM are accepted.

    Returns:
        Cleavage base index on the WT sequence (index of the first base 3' of the cut on
        the forward strand), or None if the guide is not found.
    """
    wt_upper = wt_sequence.upper()
    clean_guide = guide_rna.upper().replace("U", "T").strip()

    candidates = [clean_guide]
    if len(clean_guide) >= 15:
        candidates.append(clean_guide[-15:])

    for protospacer in candidates:
        cuts = _guide_cut_sites(wt_upper, protospacer, pam, offset_from_pam, require_pam)
        if cuts:
            if len(cuts) > 1:
                warnings.warn(
                    f"Guide {protospacer} matches {len(cuts)} sites with a valid PAM; "
                    f"using the first (cut at {cuts[0]})",
                    stacklevel=2,
                )
            return cuts[0]

    return None


def find_cleavage_site_unsupervised(
    ed_trace: TraceData,
    wt_trace: TraceData,
    offset: Optional[int] = None,
) -> Tuple[int, int]:
    """Automatically detect CRISPR cleavage site without requiring prior guide RNA input.

    Uses a joint changepoint metric combining:
    1. Secondary peak ratio elevation (transition from < 0.10 to > 0.35).
    2. Sequence divergence / base call degeneracy (appearance of IUPAC mixed codes).

    Args:
        ed_trace: TraceData of the edited sample.
        wt_trace: TraceData of the wild-type control.
        offset: Optional known alignment offset (ed_index - wt_index). If None, calculated.

    Returns:
        Tuple of (cleavage_site_ed, cleavage_site_wt).
    """
    if offset is None:
        offset = find_sequence_offset(wt_trace.base_calls, ed_trace.base_calls)

    wt_seq = wt_trace.base_calls.upper()
    ed_seq = ed_trace.base_calls.upper()

    _, sec_ratios = calculate_secondary_peak_ratios(
        ed_trace.channels, ed_trace.peak_locations, ed_seq
    )

    min_search = max(20, offset + 20)
    max_search = min(len(ed_seq) - 15, len(sec_ratios) - 15)

    cut_candidate_ed: Optional[int] = None

    for ed_i in range(min_search, max_search):
        wt_i = ed_i - offset
        if wt_i < 0 or wt_i >= len(wt_seq):
            continue

        # Look at window before vs after
        before_sec = (
            float(np.mean(sec_ratios[max(0, ed_i - 10) : ed_i]))
            if ed_i >= 5
            else 0.0
        )
        after_sec = (
            float(np.mean(sec_ratios[ed_i : min(len(sec_ratios), ed_i + 10)]))
            if ed_i + 5 <= len(sec_ratios)
            else 0.0
        )

        is_degenerate_or_mismatch = (ed_seq[ed_i] != wt_seq[wt_i]) or (
            ed_seq[ed_i] not in "ACGT"
        )

        # Significant jump in secondary peak ratio accompanied by mismatch/IUPAC call
        if is_degenerate_or_mismatch and after_sec > 0.25 and after_sec > before_sec + 0.12:
            cut_candidate_ed = ed_i
            break

    if cut_candidate_ed is None:
        # Fallback to secondary peak ratio threshold alone
        for ed_i in range(min_search, max_search):
            after_sec = float(np.mean(sec_ratios[ed_i : min(len(sec_ratios), ed_i + 8)]))
            if after_sec > 0.35:
                cut_candidate_ed = ed_i
                break

    if cut_candidate_ed is None:
        # Default fallback to roughly 1/3 into the trace
        cut_candidate_ed = min(100, len(ed_seq) // 3)

    cut_candidate_wt = cut_candidate_ed - offset
    return cut_candidate_ed, cut_candidate_wt


def determine_decomposition_window(
    cleavage_site_ed: int,
    cleavage_site_wt: int,
    max_ed_len: int,
    max_wt_len: int,
    window_length: int = 60,
    start_offset: int = 4,
    shift_range: Tuple[int, int] = (-15, 10),
) -> Tuple[int, int, int, int]:
    """Define the base coordinate boundaries of the decomposition window.

    Ensures window is located downstream of the cut and allows all indel shifts
    in `shift_range` to access valid WT reference coordinates without clipping.

    Args:
        cleavage_site_ed: Cleavage base coordinate in edited trace.
        cleavage_site_wt: Cleavage base coordinate in WT trace.
        max_ed_len: Total length (bases) of edited trace.
        max_wt_len: Total length (bases) of WT trace.
        window_length: Length in bases of the decomposition window (default: 60).
        start_offset: Bases downstream of cleavage site to begin decomposition (default: 4).
        shift_range: (min_shift, max_shift) considered in deconvolution; meaning deletions up to 15 bp and insertions up to 10 bp.

    Returns:
        Tuple of (ed_window_start, ed_window_end, wt_window_start, wt_window_end).
    """
    min_shift, max_shift = shift_range

    ed_start = cleavage_site_ed + start_offset
    wt_start = cleavage_site_wt + start_offset

    # Ensure WT reference can be shifted backwards by max_shift (e.g. +10)
    # The lowest WT index needed is wt_start - max_shift, which must be >= 0
    if wt_start - max_shift < 0:
        adjustment = -(wt_start - max_shift)
        wt_start += adjustment
        ed_start += adjustment

    # Ensure WT reference can be shifted forwards by min_shift (e.g. -15)
    # The highest WT index needed is (wt_start + actual_length - 1) - min_shift <= max_wt_len - 1
    # meaning actual_length <= max_wt_len - wt_start + min_shift
    available_wt = max_wt_len - wt_start + min_shift
    available_ed = max_ed_len - ed_start
    actual_length = min(window_length, available_wt, available_ed)
    if actual_length < 10:
        raise ValueError(
            "Trace too short downstream of cut site for decomposition "
            f"(need >= 10 bases, have {max(0, actual_length)})"
        )

    ed_end = ed_start + actual_length
    wt_end = wt_start + actual_length

    return ed_start, ed_end, wt_start, wt_end
def is_reverse_orientation(
    wt_sequence: str,
    ed_sequence: str,
    kmer_size: int = 15,
    search_range: Optional[Tuple[int, int]] = None,
) -> bool:
    """True when the edited read matches the reverse complement of the reference better.

    The whole reference is scanned by default: an edited reverse read only matches the
    reference on its own clean side of the cut, which is the far end of the reference.
    """
    wt, ed = wt_sequence.upper(), ed_sequence.upper()
    rc_ed = reverse_complement(ed)
    lo, hi = search_range if search_range is not None else (0, len(wt))
    forward = reverse = 0
    for i in range(lo, min(hi, len(wt) - kmer_size)):
        kmer = wt[i : i + kmer_size]
        if set(kmer) - set("ACGT"):
            continue
        forward += kmer in ed
        reverse += kmer in rc_ed
    return reverse > forward and reverse >= 3
