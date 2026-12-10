"""Baseline correction and channel normalization algorithms for Sanger traces.

Electropherograms can suffer from baseline drift, dye blob residue, and cross-channel
fluorescence imbalance. This module provides baseline estimation and subtraction
using morphological filters and rolling statistics, as well as inter-trace channel
amplitude calibration.
"""

from __future__ import annotations

from typing import Dict, Mapping, Optional, Sequence, Tuple
import numpy as np
from scipy.ndimage import minimum_filter1d, uniform_filter1d


def subtract_baseline(
    signal: np.ndarray,
    method: str = "rolling_min",
    window_size: int = 150,
    smooth_size: int = 50,
) -> np.ndarray:
    """Subtract baseline from a 1D electropherogram signal.

    Args:
        signal: 1D array of intensity values.
        method: Baseline estimation method ('rolling_min' or 'tophat').
        window_size: Structural element / window size for rolling minimum (default: 150).
        smooth_size: Smoothing filter size applied to estimated baseline (default: 50).

    Returns:
        Baseline-subtracted 1D array (values clipped at 0.0).
    """
    arr = np.asarray(signal, dtype=float)
    if len(arr) == 0:
        return arr

    w = max(3, min(window_size, len(arr)))
    s = max(1, min(smooth_size, w))

    if method == "rolling_min":
        # Estimate lower envelope via rolling minimum, then smooth
        baseline = uniform_filter1d(minimum_filter1d(arr, size=w), size=s)
    elif method == "tophat":
        # Morphological opening (erosion then dilation)
        eroded = minimum_filter1d(arr, size=w)
        # Approximate dilation via negative min filter of negative
        baseline = -minimum_filter1d(-eroded, size=w)
        baseline = uniform_filter1d(baseline, size=s)
    else:
        raise ValueError(f"Unknown baseline subtraction method: {method}")

    corrected = np.maximum(0.0, arr - baseline)
    return corrected


def subtract_channel_baselines(
    channels: Mapping[str, Sequence[float]],
    method: str = "rolling_min",
    window_size: int = 150,
    smooth_size: int = 50,
) -> Dict[str, np.ndarray]:
    """Apply baseline subtraction across all 4 electropherogram channels ('A', 'C', 'G', 'T').

    Args:
        channels: Dictionary mapping base to intensity sequence.
        method: Baseline estimation method ('rolling_min' or 'tophat').
        window_size: Structural element / window size for rolling minimum.
        smooth_size: Smoothing filter size applied to estimated baseline.

    Returns:
        Dictionary mapping base to baseline-corrected numpy arrays.
    """
    corrected: Dict[str, np.ndarray] = {}
    for base, data in channels.items():
        arr = np.asarray(data, dtype=float)
        corrected[base] = subtract_baseline(
            arr,
            method=method,
            window_size=window_size,
            smooth_size=smooth_size,
        )
    return corrected


def calibrate_channel_scales(
    wt_channels: Mapping[str, Sequence[float]],
    edited_channels: Mapping[str, Sequence[float]],
    wt_peak_locations: Sequence[int],
    edited_peak_locations: Sequence[int],
    wt_indices: Sequence[int],
    edited_indices: Sequence[int],
) -> Dict[str, float]:
    """Calculate per-channel scaling factors between WT and edited traces in a control window.

    Due to differences in capillary loading, dye lot chemistry, or injection voltage,
    the absolute fluorescence of each channel can differ between runs. Calibrating the
    ratios in the unedited control window normalizes WT reference amplitudes to match
    the edited sample prior to matrix deconvolution.

    Args:
        wt_channels: WT trace channels.
        edited_channels: Edited sample channels.
        wt_peak_locations: Positional indices of WT peaks.
        edited_peak_locations: Positional indices of edited peaks.
        wt_indices: Base indices in the unedited upstream window for WT.
        edited_indices: Base indices in the unedited upstream window for Edited.

    Returns:
        Dictionary of channel scaling factors (edited / wt).
    """
    scales: Dict[str, float] = {}
    standard_bases = ["A", "C", "G", "T"]

    for base in standard_bases:
        if base not in wt_channels or base not in edited_channels:
            scales[base] = 1.0
            continue

        wt_arr = np.asarray(wt_channels[base], dtype=float)
        ed_arr = np.asarray(edited_channels[base], dtype=float)

        wt_vals = [
            wt_arr[wt_peak_locations[i]]
            for i in wt_indices
            if 0 <= i < len(wt_peak_locations) and 0 <= wt_peak_locations[i] < len(wt_arr)
        ]
        ed_vals = [
            ed_arr[edited_peak_locations[i]]
            for i in edited_indices
            if 0 <= i < len(edited_peak_locations) and 0 <= edited_peak_locations[i] < len(ed_arr)
        ]

        mean_wt = float(np.mean(wt_vals)) if wt_vals else 1.0
        mean_ed = float(np.mean(ed_vals)) if ed_vals else 1.0

        if mean_wt > 1e-3:
            scale = mean_ed / mean_wt
        else:
            scale = 1.0

        # Bound scale factor to avoid extreme amplification of degenerate channels
        scales[base] = float(np.clip(scale, 0.1, 10.0))

    return scales
