"""Quantitative trace quality metrics extraction for Sanger electropherograms.

This module computes key digital signal processing metrics:
- Rolling Phred quality score window statistics
- Peak spacing regularity and variance
- Signal-to-Noise Ratio (SNR) per channel and overall
- Uncalled secondary peak ratios for indel/heterozygosity detection
"""

from __future__ import annotations

from typing import Dict, List, Mapping, Optional, Sequence, Tuple
import numpy as np

from tracepulse_dsp.models import TraceData, TraceMetrics


def calculate_phred_metrics(
    phred_scores: Sequence[int],
    window_size: int = 20,
) -> Tuple[float, float]:
    """Calculate mean Phred score and minimum Phred score in a sliding window.

    Args:
        phred_scores: Sequence of per-base Phred quality scores (typically 0-60).
        window_size: Length of sliding window in bases (default: 20).

    Returns:
        Tuple of (mean_phred_score, min_phred_in_window).
    """
    if not phred_scores:
        return 0.0, 0.0

    scores_arr = np.asarray(phred_scores, dtype=float)
    mean_phred = float(np.mean(scores_arr))

    n = len(scores_arr)
    w = max(1, min(window_size, n))

    # Rolling window mean across window size w
    cumsum = np.cumsum(np.insert(scores_arr, 0, 0.0))
    window_means = (cumsum[w:] - cumsum[:-w]) / float(w)
    min_window_phred = float(np.min(window_means))

    return mean_phred, min_window_phred


def quality_trim(phred_scores: Sequence[int], cutoff: int = 20) -> Tuple[int, int]:
    """Return the half-open base interval kept by modified Mott trimming.

    Finds the contiguous segment maximising sum(phred - cutoff). Returns (0, 0) when
    no base exceeds the cutoff.
    """
    best_sum, best = 0.0, (0, 0)
    running, start = 0.0, 0
    for i, q in enumerate(phred_scores):
        running += q - cutoff
        if running <= 0:
            running, start = 0.0, i + 1
        elif running > best_sum:
            best_sum, best = running, (start, i + 1)
    return best


def calculate_peak_spacing_metrics(
    peak_locations: Sequence[int],
) -> Tuple[float, float]:
    """Calculate mean and standard deviation of peak spacing across trace locations.

    Regular Sanger traces exhibit uniform peak spacing (typically ~10-14 samples/base).
    High standard deviation indicates dye blobs, mobility slippage, or capillary stutter.

    Args:
        peak_locations: Positional sample indices of called peaks.

    Returns:
        Tuple of (peak_spacing_mean, peak_spacing_stdev).
    """
    if len(peak_locations) < 2:
        return 0.0, 0.0

    ploc_arr = np.asarray(peak_locations, dtype=float)
    spacings = np.diff(ploc_arr)

    # Filter out non-positive spacings if any anomaly occurred
    valid_spacings = spacings[spacings > 0]
    if len(valid_spacings) == 0:
        return 0.0, 0.0

    mean_spacing = float(np.mean(valid_spacings))
    std_spacing = float(np.std(valid_spacings))

    return mean_spacing, std_spacing


def calculate_secondary_peak_ratios(
    channels: Mapping[str, Sequence[int | float]],
    peak_locations: Sequence[int],
    base_calls: Sequence[str],
) -> Tuple[float, List[float]]:
    """Calculate ratio of secondary peak height to primary peak height at called peaks.

    In pure wild-type traces, uncalled secondary peaks are very low (< 0.15).
    In edited traces (e.g. CRISPR NHEJ indels) or mixed alleles, secondary peaks
    rise significantly (> 0.25 - 0.70).

    Args:
        channels: Dictionary mapping nucleotide ('A', 'C', 'G', 'T') to trace array.
        peak_locations: Positional indices for each called base.
        base_calls: Nucleotide sequence string or sequence of base characters.

    Returns:
        Tuple of (mean_uncalled_secondary_peaks_ratio, per_peak_ratios).
    """
    standard_bases = ["A", "C", "G", "T"]
    available_bases = [b for b in standard_bases if b in channels]
    if not available_bases or not peak_locations or not base_calls:
        return 0.0, []

    # Pre-convert channel data to numpy arrays for fast lookup
    ch_arrays = {b: np.asarray(channels[b], dtype=float) for b in available_bases}
    max_trace_len = min(len(arr) for arr in ch_arrays.values())

    per_peak_ratios: List[float] = []

    for p, b in zip(peak_locations, base_calls):
        if p < 0 or p >= max_trace_len:
            continue

        base_upper = b.upper()
        intensities = {ch: ch_arrays[ch][p] for ch in available_bases}

        if base_upper in intensities:
            primary_signal = float(intensities[base_upper])
            other_signals = [float(intensities[ch]) for ch in available_bases if ch != base_upper]
            secondary_signal = float(max(other_signals)) if other_signals else 0.0
        else:
            # Ambiguous base (e.g., 'N', 'M', 'R', etc.) -> rank top 2 peaks
            sorted_intensities = sorted(intensities.values(), reverse=True)
            primary_signal = float(sorted_intensities[0]) if len(sorted_intensities) > 0 else 0.0
            secondary_signal = float(sorted_intensities[1]) if len(sorted_intensities) > 1 else 0.0

        if primary_signal > 1e-3:
            ratio = max(0.0, secondary_signal / primary_signal)
        else:
            ratio = 0.0

        per_peak_ratios.append(ratio)

    if not per_peak_ratios:
        return 0.0, []

    mean_secondary_ratio = float(np.mean(per_peak_ratios))
    return mean_secondary_ratio, per_peak_ratios


def calculate_snr_metrics(
    channels: Mapping[str, Sequence[int | float]],
    peak_locations: Sequence[int],
    base_calls: Sequence[str],
    method: str = "cross_channel",
) -> Tuple[float, Dict[str, float], Dict[str, float], Dict[str, float]]:
    """Compute Signal-to-Noise Ratio (SNR) for each channel and overall average.

    Peak signal is computed from the mean intensity at called peak positions for each base.
    Baseline noise is computed from:
    - 'cross_channel': Mean intensity of uncalled channels at peak locations (inter-channel cross-talk).
    - 'baseline_std': Standard deviation of non-peak regions in the trace.
    - 'mad': Median absolute deviation of inter-peak baseline points.

    Args:
        channels: Dictionary mapping nucleotide ('A', 'C', 'G', 'T') to trace array.
        peak_locations: Positional indices for each called base.
        base_calls: Nucleotide sequence string or sequence of base characters.
        method: Noise estimation algorithm ('cross_channel', 'baseline_std', or 'mad').

    Returns:
        Tuple of (overall_snr, channel_snrs, channel_peak_signals, channel_noise_levels).
    """
    standard_bases = ["A", "C", "G", "T"]
    available_bases = [b for b in standard_bases if b in channels]
    if not available_bases or not peak_locations or not base_calls:
        return 0.0, {}, {}, {}

    ch_arrays = {b: np.asarray(channels[b], dtype=float) for b in available_bases}
    max_trace_len = min(len(arr) for arr in ch_arrays.values())

    channel_snrs: Dict[str, float] = {}
    channel_peak_signals: Dict[str, float] = {}
    channel_noise_levels: Dict[str, float] = {}

    # Group peak locations by base call
    valid_pairs = [
        (p, b.upper())
        for p, b in zip(peak_locations, base_calls)
        if 0 <= p < max_trace_len
    ]

    for base in available_bases:
        peak_vals = [ch_arrays[base][p] for p, b in valid_pairs if b == base]
        mean_peak_signal = float(np.mean(peak_vals)) if peak_vals else 0.0
        channel_peak_signals[base] = mean_peak_signal

        if method == "baseline_std" or method == "mad":
            # Estimate noise from regions away from all peaks
            ploc_set = set(p for p, _ in valid_pairs)
            if valid_pairs:
                min_p = min(p for p, _ in valid_pairs)
                max_p = max(p for p, _ in valid_pairs)
            else:
                min_p, max_p = 0, max_trace_len

            # Points >= 4 samples away from any peak
            mask = np.ones(max_p - min_p, dtype=bool)
            for p in ploc_set:
                start = max(0, p - min_p - 3)
                end = min(len(mask), p - min_p + 4)
                mask[start:end] = False

            baseline_pts = ch_arrays[base][min_p:max_p][mask]
            if len(baseline_pts) > 10:
                if method == "mad":
                    med = np.median(baseline_pts)
                    noise = float(np.median(np.abs(baseline_pts - med)) * 1.4826)
                else:
                    noise = float(np.std(baseline_pts))
            else:
                noise = 1.0
        else:
            # Default: cross_channel background at peaks of other called bases
            bg_vals = [ch_arrays[base][p] for p, b in valid_pairs if b in available_bases and b != base]
            noise = float(np.mean(bg_vals)) if bg_vals else 1.0

        # Enforce floor on noise level to prevent division by zero
        noise = max(noise, 1.0)
        channel_noise_levels[base] = noise
        channel_snrs[base] = float(mean_peak_signal / noise)

    # Overall SNR is the average across all active channels
    active_snrs = list(channel_snrs.values())
    overall_snr = float(np.mean(active_snrs)) if active_snrs else 0.0

    return overall_snr, channel_snrs, channel_peak_signals, channel_noise_levels


def extract_trace_metrics(
    trace_data: TraceData,
    window_size: int = 20,
    snr_method: str = "cross_channel",
    wt_reference: Optional[TraceData] = None,
    guide_rna: Optional[str] = None,
    cleavage_site_ed: Optional[int] = None,
    cleavage_site_wt: Optional[int] = None,
    shift_range: Tuple[int, int] = (-15, 10),
    deconv_window_length: int = 60,
    trim_cutoff: Optional[int] = None,
    qc_cut_index: Optional[int] = None,
    **deconv_kwargs,
) -> TraceMetrics:
    """Extract complete quantitative quality metrics for a TraceData object.

    Args:
        trace_data: Parsed TraceData instance.
        window_size: Window size in bases for rolling min Phred computation.
        snr_method: Noise estimation algorithm ('cross_channel', 'baseline_std', or 'mad').
        wt_reference: Optional wild-type reference TraceData for NNLS matrix deconvolution.
        guide_rna: Optional guide RNA protospacer for cleavage site determination.
        cleavage_site_ed: Explicit cleavage site base index on edited trace (optional).
        cleavage_site_wt: Explicit cleavage site base index on WT trace (optional).
        shift_range: Indel shift range for deconvolution (min_shift, max_shift); meaning deletions up to 15 bp and insertions up to 10 bp.
        deconv_window_length: Window size for deconvolution.
        trim_cutoff: If set, compute QC metrics only on the modified-Mott trimmed read
            (Phred cutoff). None (default) uses the whole read.
        qc_cut_index: If set, also end the QC region 5 bases before this edited-read index
            (the start of the edited region). Falls back to the trimmed read, with a
            warning, when fewer than 40 bases would remain.
        **deconv_kwargs: Additional parameters passed to deconvolve_trace.

    Returns:
        Populated TraceMetrics instance ready for conversion to the rule engine's state.
    """
    warnings: List[str] = []
    n = trace_data.num_bases
    region_start, region_end = 0, n
    if trim_cutoff is not None:
        region_start, region_end = quality_trim(trace_data.phred_scores, cutoff=trim_cutoff)
        if qc_cut_index is not None:
            clipped_end = min(region_end, qc_cut_index - 5)
            if clipped_end - region_start >= 40:
                region_end = clipped_end
            else:
                warnings.append(
                    "QC region upstream of the edit is shorter than 40 bases; using the full trimmed read"
                )
        if region_end - region_start < 40:
            warnings.append("Trimmed read is shorter than 40 bases; QC uses the whole read")
            region_start, region_end = 0, n

    phred = trace_data.phred_scores[region_start:region_end]
    plocs = trace_data.peak_locations[region_start:region_end]
    calls = trace_data.base_calls[region_start:region_end]

    mean_phred, min_phred_window = calculate_phred_metrics(phred, window_size=window_size)
    peak_spacing_mean, peak_spacing_stdev = calculate_peak_spacing_metrics(plocs)
    uncalled_sec_ratio, per_peak_ratios = calculate_secondary_peak_ratios(
        trace_data.channels, plocs, calls
    )
    overall_snr, channel_snrs, peak_signals, noise_levels = calculate_snr_metrics(
        trace_data.channels, plocs, calls, method=snr_method
    )

    deconvolution_r_squared: Optional[float] = None
    predicted_indel_efficiencies: Dict[str, float] = {}

    if wt_reference is not None:
        from tracepulse_dsp.deconvolution import deconvolve_trace

        try:
            deconv_res = deconvolve_trace(
                edited_trace=trace_data,
                wt_trace=wt_reference,
                guide_rna=guide_rna,
                cleavage_site_ed=cleavage_site_ed,
                cleavage_site_wt=cleavage_site_wt,
                shift_range=shift_range,
                window_length=deconv_window_length,
                **deconv_kwargs,
            )
        except ValueError as exc:
            warnings.append(f"Deconvolution skipped: {exc}")
        else:
            deconvolution_r_squared = deconv_res.r_squared
            predicted_indel_efficiencies = deconv_res.predicted_indel_efficiencies

    return TraceMetrics(
        sample_id=trace_data.sample_id,
        mean_phred_score=mean_phred,
        min_phred_in_window=min_phred_window,
        signal_to_noise_ratio=overall_snr,
        peak_spacing_mean=peak_spacing_mean,
        peak_spacing_stdev=peak_spacing_stdev,
        uncalled_secondary_peaks_ratio=uncalled_sec_ratio,
        channel_snrs=channel_snrs,
        channel_peak_signals=peak_signals,
        channel_noise_levels=noise_levels,
        deconvolution_r_squared=deconvolution_r_squared,
        predicted_indel_efficiencies=predicted_indel_efficiencies,
        window_size=window_size,
        total_bases=trace_data.num_bases,
        secondary_peak_ratios=per_peak_ratios,
        warnings=warnings,
        qc_region_start=region_start,
        qc_region_end=region_end,
    )
