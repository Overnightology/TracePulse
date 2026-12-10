"""Non-Negative Least Squares (NNLS) decomposition for Sanger trace deconvolution.

This module models mixed electropherograms resulting from CRISPR editing (NHEJ indels)
as a non-negative linear combination of shifted wild-type reference traces.
"""

from __future__ import annotations

import json
from dataclasses import asdict, dataclass, field
from typing import Any, Dict, List, Mapping, Optional, Sequence, Tuple
import numpy as np
from scipy.optimize import nnls

from tracepulse_dsp.alignment import (
    determine_decomposition_window,
    find_cleavage_site_from_guide,
    find_cleavage_site_unsupervised,
    find_sequence_offset,
)
from tracepulse_dsp.baseline import calibrate_channel_scales, subtract_channel_baselines
from tracepulse_dsp.models import TraceData


@dataclass
class DeconvolutionResult:
    """Quantitative results from NNLS matrix deconvolution of an edited trace.

    Attributes:
        r_squared: Coefficient of determination (model goodness-of-fit).
        predicted_indel_efficiencies: Indel alleles and their relative frequencies.
            Keys are signed net length changes (e.g. '+1', '-1', '0') where negative = deletion, values are proportions (0.0 to 1.0).
        total_editing_efficiency: Combined fraction of all non-zero indel alleles.
        unedited_wt_efficiency: Estimated fraction of unedited wild-type allele (shift 0).
        coefficients: Dictionary mapping integer indel shift to raw NNLS regression coefficient.
        normalized_coefficients: Dictionary mapping integer indel shift to normalized frequency.
        shifts: List of evaluated integer indel shifts.
        residuals_norm: L2 Euclidean norm of the residual vector ||y - X c||_2.
        cleavage_site_ed: Cleavage base coordinate in the edited trace.
        cleavage_site_wt: Cleavage base coordinate in the WT trace.
        window_start_ed: Start base coordinate of the decomposition window.
        window_length: Length in bases of the decomposition window.
        fitted_signal: Fitted signal vector y_hat = X c.
        observed_signal: Observed sample signal vector y.
    """

    r_squared: float
    predicted_indel_efficiencies: Dict[str, float]
    total_editing_efficiency: float
    unedited_wt_efficiency: float
    coefficients: Dict[int, float]
    normalized_coefficients: Dict[int, float]
    shifts: List[int]
    residuals_norm: float
    cleavage_site_ed: int
    cleavage_site_wt: int
    window_start_ed: int
    window_length: int
    fitted_signal: Optional[List[float]] = None
    observed_signal: Optional[List[float]] = None
    per_cut_efficiencies: Optional[Dict[str, Dict[str, float]]] = None
    column_coefficients: Optional[List[float]] = None

    def to_dict(self) -> Dict[str, Any]:
        """Convert result to serializable dictionary."""
        d = asdict(self)
        # Ensure standard python floats
        for k, v in d.items():
            if isinstance(v, (np.floating, float)):
                d[k] = float(v)
            elif isinstance(v, (np.integer, int)):
                d[k] = int(v)
        return d

    def to_json(self, indent: int = 2) -> str:
        """Serialize result to JSON string."""
        return json.dumps(self.to_dict(), indent=indent)

    @classmethod
    def from_dict(cls, data: Dict[str, Any]) -> DeconvolutionResult:
        """Construct DeconvolutionResult from dictionary."""
        # Convert integer keys in coefficients if they were serialized as strings
        coeffs = {int(k): float(v) for k, v in data.get("coefficients", {}).items()}
        norm_coeffs = {int(k): float(v) for k, v in data.get("normalized_coefficients", {}).items()}
        return cls(
            r_squared=float(data["r_squared"]),
            predicted_indel_efficiencies={k: float(v) for k, v in data["predicted_indel_efficiencies"].items()},
            total_editing_efficiency=float(data["total_editing_efficiency"]),
            unedited_wt_efficiency=float(data["unedited_wt_efficiency"]),
            coefficients=coeffs,
            normalized_coefficients=norm_coeffs,
            shifts=[int(s) for s in data["shifts"]],
            residuals_norm=float(data["residuals_norm"]),
            cleavage_site_ed=int(data["cleavage_site_ed"]),
            cleavage_site_wt=int(data["cleavage_site_wt"]),
            window_start_ed=int(data["window_start_ed"]),
            window_length=int(data["window_length"]),
            fitted_signal=data.get("fitted_signal"),
            observed_signal=data.get("observed_signal"),
        )

    @classmethod
    def from_json(cls, json_str: str) -> DeconvolutionResult:
        """Construct DeconvolutionResult from JSON string."""
        return cls.from_dict(json.loads(json_str))


def format_shift_key(shift: int) -> str:
    """Format integer shift into standard string representation ('+1', '-1', '0')."""
    if shift > 0:
        return f"+{shift}"
    return str(shift)


def allele_source_index(h: int, k: int, cut_wt: int) -> int:
    """WT base index that supplies allele position h for an indel of net length k.

    Upstream of the cut the allele equals the reference; downstream it is the
    reference shifted by the indel (k < 0 deletion skips bases, k > 0 insertion repeats).
    """
    return h if h < cut_wt else h - k


@dataclass
class DeconvolutionSystem:
    """Linear system y ≈ X c for one read, plus the coordinates it was built on."""

    y: np.ndarray
    X: np.ndarray
    shifts: List[int]
    cleavage_site_ed: int
    cleavage_site_wt: int
    window_start_ed: int
    window_length: int


def build_deconvolution_system(
    edited_trace: TraceData,
    wt_trace: TraceData,
    guide_rna: Optional[str] = None,
    cleavage_site_ed: Optional[int] = None,
    cleavage_site_wt: Optional[int] = None,
    shift_range: Tuple[int, int] = (-15, 10),
    window_length: int = 60,
    window_start_offset: int = 4,
    apply_baseline_subtraction: bool = True,
    normalize_channels: bool = True,
    extra_shifts: Sequence[int] = (),
) -> DeconvolutionSystem:
    """Build the observed signal y and the shifted-reference matrix X (steps 1-7 of deconvolve_trace).

    `extra_shifts` adds allele columns outside `shift_range` (e.g. large excisions); the
    window is still sized by `shift_range`, so their columns are zero where the reference ends.
    """
    channels_list = ["A", "C", "G", "T"]

    # 1. Sequence offset alignment
    seq_offset = find_sequence_offset(wt_trace.base_calls, edited_trace.base_calls)

    # 2. Determine cleavage site coordinates
    if cleavage_site_ed is None or cleavage_site_wt is None:
        if guide_rna:
            wt_cut = find_cleavage_site_from_guide(wt_trace.base_calls, guide_rna)
            if wt_cut is not None:
                cleavage_site_wt = wt_cut
                cleavage_site_ed = wt_cut + seq_offset

    if cleavage_site_ed is None or cleavage_site_wt is None:
        cleavage_site_ed, cleavage_site_wt = find_cleavage_site_unsupervised(
            edited_trace, wt_trace, offset=seq_offset
        )

    # 3. Determine decomposition window
    # Raises ValueError when the trace is too short downstream of the cut site
    ed_start, ed_end, wt_start, wt_end = determine_decomposition_window(
        cleavage_site_ed=cleavage_site_ed,
        cleavage_site_wt=cleavage_site_wt,
        max_ed_len=edited_trace.num_bases,
        max_wt_len=wt_trace.num_bases,
        window_length=window_length,
        start_offset=window_start_offset,
        shift_range=shift_range,
    )
    actual_window_len = ed_end - ed_start

    # 4. Optional baseline correction
    if apply_baseline_subtraction:
        wt_ch = subtract_channel_baselines(wt_trace.channels, method="rolling_min")
        ed_ch = subtract_channel_baselines(edited_trace.channels, method="rolling_min")
    else:
        wt_ch = {b: np.asarray(wt_trace.channels[b], dtype=float) for b in channels_list}
        ed_ch = {b: np.asarray(edited_trace.channels[b], dtype=float) for b in channels_list}

    # 5. Optional channel amplitude calibration in upstream unedited window
    if normalize_channels:
        # Upstream control window: between base 25 and (cut_site - 10)
        up_start_ed = max(20, seq_offset + 20)
        up_end_ed = max(up_start_ed + 10, cleavage_site_ed - 5)
        ed_indices = list(range(up_start_ed, up_end_ed))
        wt_indices = [i - seq_offset for i in ed_indices]

        scales = calibrate_channel_scales(
            wt_channels=wt_ch,
            edited_channels=ed_ch,
            wt_peak_locations=wt_trace.peak_locations,
            edited_peak_locations=edited_trace.peak_locations,
            wt_indices=wt_indices,
            edited_indices=ed_indices,
        )
    else:
        scales = {b: 1.0 for b in channels_list}

    # 6. Construct vector y (observed signal across decomposition window)
    y_vals: List[float] = []
    for j in range(ed_start, ed_end):
        if j >= len(edited_trace.peak_locations):
            raise ValueError(
                f"Edited trace has {len(edited_trace.peak_locations)} peak locations; "
                f"decomposition window requires index {j}"
            )
        p_ed = edited_trace.peak_locations[j]
        for ch in channels_list:
            val = float(ed_ch[ch][p_ed]) if 0 <= p_ed < len(ed_ch[ch]) else 0.0
            y_vals.append(val)
    y = np.asarray(y_vals, dtype=float)

    # 7. Construct shifted WT reference matrix X
    min_shift, max_shift = shift_range
    shifts = list(range(min_shift, max_shift + 1))
    shifts += sorted({k for k in extra_shifts if not min_shift <= k <= max_shift})
    X_cols: List[np.ndarray] = []

    for k in shifts:
        col_vals: List[float] = []
        for j in range(ed_start, ed_end):
            # Reference base supplying edited base j for an allele of net length k
            wt_base_idx = allele_source_index(j - seq_offset, k, cleavage_site_wt)
            if 0 <= wt_base_idx < len(wt_trace.peak_locations):
                p_wt = wt_trace.peak_locations[wt_base_idx]
                for ch in channels_list:
                    if 0 <= p_wt < len(wt_ch[ch]):
                        val = float(wt_ch[ch][p_wt]) * scales.get(ch, 1.0)
                    else:
                        val = 0.0
                    col_vals.append(val)
            else:
                for ch in channels_list:
                    col_vals.append(0.0)
        X_cols.append(np.asarray(col_vals, dtype=float))

    X = np.column_stack(X_cols)

    return DeconvolutionSystem(
        y=y, X=X, shifts=shifts, cleavage_site_ed=cleavage_site_ed, cleavage_site_wt=cleavage_site_wt,
        window_start_ed=ed_start, window_length=actual_window_len,
    )


def deconvolve_trace(
    edited_trace: TraceData,
    wt_trace: TraceData,
    guide_rna: Optional[str] = None,
    cleavage_site_ed: Optional[int] = None,
    cleavage_site_wt: Optional[int] = None,
    shift_range: Tuple[int, int] = (-15, 10),
    window_length: int = 60,
    window_start_offset: int = 4,
    apply_baseline_subtraction: bool = True,
    normalize_channels: bool = True,
    min_allele_frequency: float = 0.005,
) -> DeconvolutionResult:
    """Perform Non-Negative Least Squares (NNLS) deconvolution of an edited Sanger trace.

    Solves y ≈ X * c with c >= 0 across the decomposition window downstream of the
    CRISPR break site.

    Args:
        edited_trace: Parsed TraceData of the edited sample.
        wt_trace: Parsed TraceData of the wild-type reference control.
        guide_rna: Optional guide RNA protospacer sequence for cut site location.
        cleavage_site_ed: Explicit cleavage base coordinate in edited trace (optional).
        cleavage_site_wt: Explicit cleavage base coordinate in WT trace (optional).
        shift_range: (min_shift, max_shift) for indel alleles; meaning deletions up to 15 bp and insertions up to 10 bp (default: -15 to +10).
        window_length: Length in bases of the decomposition window (default: 60).
        window_start_offset: Offset in bases downstream of cut to start window (default: 4).
        apply_baseline_subtraction: Whether to apply rolling baseline subtraction (default: True).
        normalize_channels: Whether to calibrate channel scales using upstream control (default: True).
        min_allele_frequency: Minimum frequency threshold to report an indel allele (default: 0.005).

    Returns:
        DeconvolutionResult with R^2, predicted indel frequencies, and editing efficiencies.
    """
    system = build_deconvolution_system(
        edited_trace, wt_trace, guide_rna, cleavage_site_ed, cleavage_site_wt, shift_range,
        window_length, window_start_offset, apply_baseline_subtraction, normalize_channels,
    )
    return solve_deconvolution(system.y, system.X, system, min_allele_frequency)


def solve_deconvolution(
    y: np.ndarray, X: np.ndarray, system: DeconvolutionSystem, min_allele_frequency: float = 0.005
) -> DeconvolutionResult:
    """Solve y ≈ X c with c >= 0 and report allele frequencies; coordinates come from `system`."""
    shifts = system.shifts
    # 8. Solve Non-Negative Least Squares (y ≈ X * c, c >= 0)
    coeffs, rnorm = nnls(X, y)

    # 9. Compute goodness-of-fit R^2
    y_pred = X @ coeffs
    ss_res = float(np.sum((y - y_pred) ** 2))
    ss_tot = float(np.sum((y - np.mean(y)) ** 2))
    if ss_tot > 1e-9:
        r2 = max(0.0, 1.0 - (ss_res / ss_tot))
    else:
        r2 = 0.0

    # 10. Compute relative indel efficiencies
    total_coeff = float(np.sum(coeffs))
    coefficients_dict: Dict[int, float] = {}
    normalized_dict: Dict[int, float] = {}
    predicted_efficiencies: Dict[str, float] = {}

    # Two columns can carry the same net length change, for instance the same indel
    # at either cut of a pair, so coefficients are summed per shift rather than
    # overwritten.
    for s, c_val in zip(shifts, coeffs):
        c_float = float(c_val)
        coefficients_dict[s] = coefficients_dict.get(s, 0.0) + c_float
        norm_val = float(c_float / total_coeff) if total_coeff > 0 else 0.0
        normalized_dict[s] = normalized_dict.get(s, 0.0) + norm_val

    for s, norm_val in normalized_dict.items():
        # Report an allele above the threshold, and always report shift 0 (WT)
        if norm_val >= min_allele_frequency or s == 0:
            predicted_efficiencies[format_shift_key(s)] = float(np.round(norm_val, 4))

    unedited_wt = normalized_dict.get(0, 0.0)
    total_editing = max(0.0, 1.0 - unedited_wt) if total_coeff > 0 else 0.0

    return DeconvolutionResult(
        r_squared=float(np.round(r2, 4)),
        predicted_indel_efficiencies=predicted_efficiencies,
        total_editing_efficiency=float(np.round(total_editing, 4)),
        unedited_wt_efficiency=float(np.round(unedited_wt, 4)),
        coefficients=coefficients_dict,
        normalized_coefficients=normalized_dict,
        shifts=shifts,
        residuals_norm=float(rnorm),
        cleavage_site_ed=system.cleavage_site_ed,
        cleavage_site_wt=system.cleavage_site_wt,
        window_start_ed=system.window_start_ed,
        window_length=system.window_length,
        fitted_signal=[float(v) for v in y_pred],
        observed_signal=[float(v) for v in y],
        column_coefficients=[float(v) for v in coeffs],
    )


def deconvolve_bidirectional(
    fwd_edited: TraceData,
    fwd_wt: TraceData,
    rev_edited: TraceData,
    rev_wt: TraceData,
    fwd_cleavage_ed: Optional[int] = None,
    fwd_cleavage_wt: Optional[int] = None,
    rev_cleavage_ed: Optional[int] = None,
    rev_cleavage_wt: Optional[int] = None,
    shift_range: Tuple[int, int] = (-15, 10),
    window_length: int = 60,
    window_start_offset: int = 4,
    apply_baseline_subtraction: bool = True,
    normalize_channels: bool = True,
    min_allele_frequency: float = 0.005,
) -> DeconvolutionResult:
    """Joint NNLS over a forward and a reverse read of the same clone.

    Each read is modelled against a wild-type read sequenced with the same primer.
    An indel of net length k has the same k in both reading directions, so both
    systems share one coefficient vector. Each block is scaled to unit norm so the
    two reads carry equal weight. Coordinates in the result refer to the forward read.
    """
    common = dict(
        shift_range=shift_range, window_length=window_length, window_start_offset=window_start_offset,
        apply_baseline_subtraction=apply_baseline_subtraction, normalize_channels=normalize_channels,
    )
    fwd = build_deconvolution_system(fwd_edited, fwd_wt, None, fwd_cleavage_ed, fwd_cleavage_wt, **common)
    rev = build_deconvolution_system(rev_edited, rev_wt, None, rev_cleavage_ed, rev_cleavage_wt, **common)
    blocks = []
    for sysm in (fwd, rev):
        norm = float(np.linalg.norm(sysm.y)) or 1.0
        blocks.append((sysm.y / norm, sysm.X / norm))
    y = np.concatenate([b[0] for b in blocks])
    X = np.vstack([b[1] for b in blocks])
    return solve_deconvolution(y, X, fwd, min_allele_frequency)


def deconvolve_dual_sgrna(
    edited_trace: TraceData,
    wt_trace: TraceData,
    cleavage1_ed: int,
    cleavage1_wt: int,
    cleavage2_wt: int,
    junction_slack: int = 3,
    shift_range: Tuple[int, int] = (-15, 10),
    window_length: int = 60,
    window_start_offset: int = 4,
    apply_baseline_subtraction: bool = True,
    normalize_channels: bool = True,
    min_allele_frequency: float = 0.005,
) -> DeconvolutionResult:
    """Decompose a read spanning two cuts into indels at either cut and excisions.

    Excising the segment between the cuts is a deletion of about cut2 - cut1 bases at
    the first cut, so excision alleles are extra shift columns (+/- `junction_slack` nt
    for end processing at the junction).

    Between the two cuts an allele edited only at the second cut still reads as wild
    type, so a fit anchored on the first cut cannot tell it from unedited and its
    signal lands on shift 0. Past the second cut that allele is shifted like any
    other indel. Both windows are therefore fitted at once, over one coefficient
    vector whose columns are allele classes: unedited, an indel at the first cut, an
    indel at the second cut, and excision. Each class has a known net length change
    in each window, which is what the two blocks of the matrix hold.
    """
    if cleavage2_wt <= cleavage1_wt:
        raise ValueError("The second cut must lie downstream of the first cut on the read")
    span = cleavage2_wt - cleavage1_wt
    excisions = [-(span + j) for j in range(-junction_slack, junction_slack + 1) if span + j > 0]

    # Block one: between the cuts, anchored on the first cut.
    between_length = window_length
    if span - window_start_offset >= 20:
        between_length = min(window_length, span - window_start_offset)
    common = dict(
        shift_range=shift_range,
        window_start_offset=window_start_offset,
        apply_baseline_subtraction=apply_baseline_subtraction,
        normalize_channels=normalize_channels,
        extra_shifts=excisions,
    )
    between = build_deconvolution_system(
        edited_trace, wt_trace, None, cleavage1_ed, cleavage1_wt,
        window_length=between_length, **common,
    )

    # Block two: past the second cut. The second cut is placed at the coordinate it
    # would have in an unedited allele, the same convention the single-cut fit uses,
    # so each class's net length change carries the shift.
    seq_offset = cleavage1_ed - cleavage1_wt
    try:
        beyond = build_deconvolution_system(
            edited_trace, wt_trace, None, cleavage2_wt + seq_offset, cleavage2_wt,
            window_length=window_length, **common,
        )
    except ValueError:
        # Not enough read past the second cut to fit it; fall back to the first cut
        # alone rather than reporting a fit that was never made.
        return solve_deconvolution(between.y, between.X, between, min_allele_frequency)

    classes = _dual_allele_classes(shift_range, excisions)
    blocks = [
        (system.y / norm, system.X / norm, {s: i for i, s in enumerate(system.shifts)})
        for system, norm in (
            (system, float(np.linalg.norm(system.y)) or 1.0) for system in (between, beyond)
        )
    ]
    (y_between, x_between, index_between), (y_beyond, x_beyond, index_beyond) = blocks

    columns = [
        np.concatenate(
            [
                x_between[:, index_between[allele.shift_between]],
                x_beyond[:, index_beyond[allele.shift_beyond]],
            ]
        )
        for allele in classes
    ]
    y = np.concatenate([y_between, y_beyond])
    X = np.column_stack(columns)

    # Solve over the class columns, labelling each by its net length change, so the
    # combined distribution stays keyed the way a single-cut fit is.
    labelled = DeconvolutionSystem(
        y=y, X=X, shifts=[allele.net_length_change for allele in classes],
        cleavage_site_ed=between.cleavage_site_ed, cleavage_site_wt=between.cleavage_site_wt,
        window_start_ed=between.window_start_ed, window_length=between.window_length,
    )
    result = solve_deconvolution(y, X, labelled, min_allele_frequency)
    result.shifts = sorted({allele.net_length_change for allele in classes})
    result.per_cut_efficiencies = _attribute_to_cuts(
        classes, result.column_coefficients or [], min_allele_frequency
    )
    return result


@dataclass(frozen=True)
class DualAllele:
    """One allele class of a paired-guide read.

    `shift_between` is the net length change seen in the window between the cuts and
    `shift_beyond` the one seen past the second cut. An allele edited only at the
    second cut reads as wild type between the cuts, which is the whole reason the
    second window is needed.
    """

    net_length_change: int
    shift_between: int
    shift_beyond: int
    cut: str  # "unedited", "first_cut", "second_cut" or "excision"


def _dual_allele_classes(
    shift_range: Tuple[int, int], excisions: Sequence[int]
) -> List[DualAllele]:
    """Allele classes for a pair of cuts: unedited, an indel at either cut, excision."""
    min_shift, max_shift = shift_range
    classes = [DualAllele(0, 0, 0, "unedited")]
    for k in range(min_shift, max_shift + 1):
        if k == 0 or k in excisions:
            continue
        classes.append(DualAllele(k, k, k, "first_cut"))
        classes.append(DualAllele(k, 0, k, "second_cut"))
    for e in excisions:
        classes.append(DualAllele(e, e, e, "excision"))
    return classes


def _attribute_to_cuts(
    classes: Sequence[DualAllele],
    coefficients: Sequence[float],
    min_allele_frequency: float,
) -> Dict[str, Dict[str, float]]:
    """Split the fitted frequencies into the cut each allele class was edited at."""
    total = float(np.sum(coefficients)) or 1.0
    per_cut: Dict[str, Dict[str, float]] = {
        "unedited": {}, "first_cut": {}, "second_cut": {}, "excision": {}
    }
    for allele, coeff in zip(classes, coefficients):
        fraction = float(coeff) / total
        if fraction < min_allele_frequency and allele.cut != "unedited":
            continue
        bucket = per_cut[allele.cut]
        key = format_shift_key(allele.net_length_change)
        bucket[key] = float(np.round(bucket.get(key, 0.0) + fraction, 4))
    return per_cut
