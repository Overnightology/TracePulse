"""TracePulse DSP Engine: Digital signal processing for Sanger electropherograms.

This package provides ABI .ab1 trace parsing, multi-channel extraction,
base calling inspection, peak spacing analysis, signal-to-noise calculation,
baseline correction, NNLS matrix deconvolution, and synthetic benchmark generation.
"""

from tracepulse_dsp.abi_parser import parse_abi, read_ab1
from tracepulse_dsp.alignment import (
    determine_decomposition_window,
    find_cleavage_site_from_guide,
    find_cleavage_site_unsupervised,
    find_sequence_offset,
)
from tracepulse_dsp.baseline import (
    calibrate_channel_scales,
    subtract_baseline,
    subtract_channel_baselines,
)
from tracepulse_dsp.deconvolution import (
    DeconvolutionResult,
    deconvolve_trace,
)
from tracepulse_dsp.metrics import (
    calculate_peak_spacing_metrics,
    calculate_phred_metrics,
    calculate_secondary_peak_ratios,
    calculate_snr_metrics,
    extract_trace_metrics,
)
from tracepulse_dsp.models import TraceData, TraceMetrics
from tracepulse_dsp.synthetic import (
    SyntheticConfig,
    build_benchmark_suite,
    generate_synthetic_trace,
    run_and_export_synthetic_benchmarks,
)

__version__ = "0.3.0"

__all__ = [
    "TraceData",
    "TraceMetrics",
    "DeconvolutionResult",
    "SyntheticConfig",
    "parse_abi",
    "read_ab1",
    "extract_trace_metrics",
    "calculate_phred_metrics",
    "calculate_peak_spacing_metrics",
    "calculate_secondary_peak_ratios",
    "calculate_snr_metrics",
    "subtract_baseline",
    "subtract_channel_baselines",
    "calibrate_channel_scales",
    "find_sequence_offset",
    "find_cleavage_site_from_guide",
    "find_cleavage_site_unsupervised",
    "determine_decomposition_window",
    "deconvolve_trace",
    "generate_synthetic_trace",
    "build_benchmark_suite",
    "run_and_export_synthetic_benchmarks",
]
