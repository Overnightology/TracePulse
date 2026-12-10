"""Rescue PCR/sequencing primer design around the cut with Primer3.

Used when reads fail (primer dimers, slippage, weak template): new primers are placed
on the reference read so the cut sits well inside the high-quality part of a new read.
"""

from __future__ import annotations

from dataclasses import asdict, dataclass
from typing import Any, Dict, List, Optional, Sequence, Tuple

import primer3


class PrimerDesignError(ValueError):
    """Raised when Primer3 finds no acceptable primer pair."""


@dataclass
class Primer:
    sequence: str
    start: int        # 0-based, reference read coordinates of the 5'-most base on the + strand
    length: int
    tm: float
    gc_percent: float


@dataclass
class PrimerPair:
    forward: Primer
    reverse: Primer   # sequence is 5'->3' on the - strand
    product_size: int
    penalty: float
    cut_distance_forward: int  # bases from the forward primer's 3' end to the cut
    cut_distance_reverse: int  # bases from the cut to the reverse primer's 3' end

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)


CUT_DISTANCES = (80, 60, 45)


def design_rescue_primers(
    reference_seq: str,
    cut_index: int,
    num_pairs: int = 3,
    cut_distances: Sequence[int] = CUT_DISTANCES,
    product_range: Tuple[int, int] = (150, 700),
    trim_ends: int = 30,
) -> List[PrimerPair]:
    """Primer pairs whose product spans the cut, keeping each primer well away from it.

    Sanger reads lose the first ~40 bases, so the distance keeps the cut out of that zone
    whichever primer is used for sequencing. The largest distance in `cut_distances` that
    fits the reference read is used. The unreliable ends of the reference read are excluded.
    """
    last_error: Optional[PrimerDesignError] = None
    for distance in cut_distances:
        try:
            return _design(reference_seq, cut_index, num_pairs, distance, product_range, trim_ends)
        except PrimerDesignError as exc:
            last_error = exc
    assert last_error is not None
    raise last_error


def _design(
    reference_seq: str,
    cut_index: int,
    num_pairs: int,
    min_cut_distance: int,
    product_range: Tuple[int, int],
    trim_ends: int,
) -> List[PrimerPair]:
    # Base calls may carry IUPAC ambiguity codes; Primer3 accepts only ACGTN
    seq = "".join(b if b in "ACGT" else "N" for b in reference_seq.upper())
    n = len(seq)
    if not 0 < cut_index < n:
        raise PrimerDesignError("The cut lies outside the reference read")
    target_start = max(trim_ends, cut_index - min_cut_distance)
    target_end = min(n - trim_ends, cut_index + min_cut_distance)
    lo = max(product_range[0], target_end - target_start + 40)
    hi = min(product_range[1], n - 2 * trim_ends)
    if hi < lo or cut_index - min_cut_distance < trim_ends + 18 or cut_index + min_cut_distance > n - trim_ends - 18:
        raise PrimerDesignError(
            f"The reference read has too little sequence around the cut ({cut_index} nt before, "
            f"{n - cut_index} nt after) to place primers {min_cut_distance} nt away"
        )
    result = primer3.bindings.design_primers(
        {
            "SEQUENCE_ID": "reference",
            "SEQUENCE_TEMPLATE": seq,
            "SEQUENCE_TARGET": [target_start, target_end - target_start],
            "SEQUENCE_EXCLUDED_REGION": [[0, trim_ends], [n - trim_ends, trim_ends]],
        },
        {
            "PRIMER_NUM_RETURN": num_pairs,
            "PRIMER_OPT_SIZE": 20,
            "PRIMER_MIN_SIZE": 18,
            "PRIMER_MAX_SIZE": 25,
            "PRIMER_OPT_TM": 60.0,
            "PRIMER_MIN_TM": 57.0,
            "PRIMER_MAX_TM": 63.0,
            "PRIMER_MIN_GC": 40.0,
            "PRIMER_MAX_GC": 60.0,
            "PRIMER_MAX_POLY_X": 4,
            "PRIMER_PRODUCT_SIZE_RANGE": [[lo, hi]],
        },
    )
    pairs: List[PrimerPair] = []
    for left, right, pair in zip(result.get("PRIMER_LEFT", []), result.get("PRIMER_RIGHT", []), result.get("PRIMER_PAIR", [])):
        l_start, l_len = left["COORDS"]
        r_end, r_len = right["COORDS"]  # the right primer's 5' end, i.e. its rightmost base on the + strand
        pairs.append(PrimerPair(
            forward=Primer(left["SEQUENCE"], l_start, l_len, round(left["TM"], 1), round(left["GC_PERCENT"], 1)),
            reverse=Primer(right["SEQUENCE"], r_end - r_len + 1, r_len, round(right["TM"], 1), round(right["GC_PERCENT"], 1)),
            product_size=int(pair["PRODUCT_SIZE"]),
            penalty=round(float(pair["PENALTY"]), 3),
            cut_distance_forward=cut_index - (l_start + l_len),
            cut_distance_reverse=(r_end - r_len + 1) - cut_index,
        ))
    if not pairs:
        explain = result.get("PRIMER_PAIR_EXPLAIN", "no pair met the constraints")
        raise PrimerDesignError(f"Primer3 found no primer pair around the cut ({explain})")
    return pairs
