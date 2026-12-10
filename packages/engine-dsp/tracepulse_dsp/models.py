"""Data models for Sanger chromatogram traces and quality metrics.

This module provides structured, serializable dataclasses representing
raw and processed chromatogram traces, channel data, and quality metrics
compatible with the TracePulse rule engine's schema.
"""

from __future__ import annotations

import json
from dataclasses import asdict, dataclass, field
from typing import Any, Dict, List, Mapping, Optional, Sequence
import numpy as np


@dataclass
class TraceMetrics:
    """Quantitative trace quality metrics conforming to SangerQcRubric schema.

    Attributes:
        sample_id: Identifier of the sequenced sample.
        mean_phred_score: Arithmetic mean of Phred quality scores across all called bases.
        min_phred_in_window: Minimum rolling window average Phred score (e.g. window size 20).
        signal_to_noise_ratio: Overall average signal-to-noise ratio across all 4 channels.
        peak_spacing_mean: Mean distance (in trace sampling points) between consecutive peaks.
        peak_spacing_stdev: Standard deviation of distances between consecutive peaks.
        uncalled_secondary_peaks_ratio: Mean ratio of secondary peak height to primary peak
            height at called peak locations.
        channel_snrs: Individual signal-to-noise ratios for each nucleotide channel ('A', 'C', 'G', 'T').
        channel_peak_signals: Mean peak amplitude for each nucleotide channel.
        channel_noise_levels: Estimated baseline noise floor for each nucleotide channel.
        deconvolution_r_squared: Coefficient of determination from reference deconvolution .
        predicted_indel_efficiencies: Indel allele efficiencies decomposed from trace .
        window_size: Window size used for rolling min Phred calculation.
        total_bases: Total count of called bases.
        secondary_peak_ratios: Per-peak secondary peak ratios across all called positions.
        warnings: Non-fatal problems encountered during extraction (e.g. deconvolution skipped).
        qc_region_start/qc_region_end: Half-open base interval the QC metrics were computed on.
    """

    sample_id: str
    mean_phred_score: float
    min_phred_in_window: float
    signal_to_noise_ratio: float
    peak_spacing_mean: float
    peak_spacing_stdev: float
    uncalled_secondary_peaks_ratio: float
    channel_snrs: Dict[str, float] = field(default_factory=dict)
    channel_peak_signals: Dict[str, float] = field(default_factory=dict)
    channel_noise_levels: Dict[str, float] = field(default_factory=dict)
    deconvolution_r_squared: Optional[float] = None
    predicted_indel_efficiencies: Dict[str, float] = field(default_factory=dict)
    window_size: int = 20
    total_bases: int = 0
    secondary_peak_ratios: Optional[List[float]] = None
    warnings: List[str] = field(default_factory=list)
    qc_region_start: int = 0
    qc_region_end: int = 0

    def to_dict(self) -> Dict[str, Any]:
        """Convert metrics to a standard Python dictionary."""
        d = asdict(self)
        # Ensure floating point types are standard Python floats
        for k, v in d.items():
            if isinstance(v, (np.floating, float)):
                d[k] = float(v)
            elif isinstance(v, (np.integer, int)):
                d[k] = int(v)
        return d

    def to_trace_metric_state(self) -> Dict[str, Any]:
        """Convert metrics into the exact payload expected by the rule engine's TraceMetricState schema."""
        return {
            "sample_id": self.sample_id,
            "mean_phred_score": float(np.round(self.mean_phred_score, 4)),
            "min_phred_in_window": float(np.round(self.min_phred_in_window, 4)),
            "signal_to_noise_ratio": float(np.round(self.signal_to_noise_ratio, 4)),
            "peak_spacing_stdev": float(np.round(self.peak_spacing_stdev, 4)),
            "uncalled_secondary_peaks_ratio": float(np.round(self.uncalled_secondary_peaks_ratio, 4)),
            "deconvolution_r_squared": float(np.round(self.deconvolution_r_squared, 4)) if self.deconvolution_r_squared is not None else None,
            "predicted_indel_efficiencies": {
                k: float(np.round(v, 4)) for k, v in self.predicted_indel_efficiencies.items()
            },
        }

    def to_json(self, indent: int = 2) -> str:
        """Serialize metrics to formatted JSON string."""
        return json.dumps(self.to_dict(), indent=indent)

    @classmethod
    def from_dict(cls, data: Dict[str, Any]) -> TraceMetrics:
        """Construct TraceMetrics from dictionary."""
        valid_keys = {
            "sample_id",
            "mean_phred_score",
            "min_phred_in_window",
            "signal_to_noise_ratio",
            "peak_spacing_mean",
            "peak_spacing_stdev",
            "uncalled_secondary_peaks_ratio",
            "channel_snrs",
            "channel_peak_signals",
            "channel_noise_levels",
            "deconvolution_r_squared",
            "predicted_indel_efficiencies",
            "window_size",
            "total_bases",
            "secondary_peak_ratios",
            "warnings",
            "qc_region_start",
            "qc_region_end",
        }
        filtered = {k: v for k, v in data.items() if k in valid_keys}
        return cls(**filtered)

    @classmethod
    def from_json(cls, json_str: str) -> TraceMetrics:
        """Construct TraceMetrics from JSON string."""
        return cls.from_dict(json.loads(json_str))


@dataclass
class TraceData:
    """Structured representation of a 4-channel Sanger electropherogram trace.

    Attributes:
        sample_id: Sample identifier extracted from SMPL tag or filename.
        base_calls: Nucleotide sequence string called from the trace (from PBAS2/PBAS1).
        phred_scores: Per-base Phred quality scores (from PCON2/PCON1).
        peak_locations: Trace index coordinates for each base peak (from PLOC2/PLOC1).
        channels: Analyzed 4-channel trace signals ('A', 'C', 'G', 'T') from DATA9-12 mapped via
            FWO_1. Peak locations index into these.
        raw_channels: Raw (unprocessed) 4-channel trace signals from DATA1-4 if available.
        filter_wheel_order: The 4-character filter wheel order string (e.g. 'GATC').
        channel_tag_mapping: Mapping of nucleotide channel to analyzed ABI DATA tag.
        metadata: Additional instrument, run, and capillary metadata.
    """

    sample_id: str
    base_calls: str
    phred_scores: List[int]
    peak_locations: List[int]
    channels: Dict[str, List[int]]
    raw_channels: Optional[Dict[str, List[int]]] = None
    filter_wheel_order: str = "GATC"
    channel_tag_mapping: Dict[str, str] = field(default_factory=dict)
    metadata: Dict[str, Any] = field(default_factory=dict)

    @property
    def num_bases(self) -> int:
        """Return total number of called bases in the trace."""
        return len(self.base_calls)

    @property
    def trace_length(self) -> int:
        """Return trace length in sampling points (from the first channel)."""
        for ch in self.channels.values():
            return len(ch)
        return 0

    def get_channel_array(self, channel: str) -> np.ndarray:
        """Return trace channel intensity values as a numpy array."""
        ch_upper = channel.upper()
        if ch_upper not in self.channels:
            raise KeyError(f"Channel '{channel}' not found. Available channels: {list(self.channels.keys())}")
        return np.asarray(self.channels[ch_upper], dtype=float)

    def get_peak_locations_array(self) -> np.ndarray:
        """Return peak locations as a numpy array."""
        return np.asarray(self.peak_locations, dtype=int)

    def get_phred_scores_array(self) -> np.ndarray:
        """Return Phred quality scores as a numpy array."""
        return np.asarray(self.phred_scores, dtype=int)

    def to_dict(self) -> Dict[str, Any]:
        """Convert trace data to JSON-serializable dictionary."""
        def _sanitize(val: Any) -> Any:
            if isinstance(val, np.ndarray):
                return val.tolist()
            if isinstance(val, (bytes, bytearray)):
                return val.decode("latin-1", errors="replace")
            if isinstance(val, dict):
                return {k: _sanitize(v) for k, v in val.items()}
            if isinstance(val, (list, tuple)):
                return [_sanitize(x) for x in val]
            if isinstance(val, (np.integer, int)):
                return int(val)
            if isinstance(val, (np.floating, float)):
                return float(val)
            return str(val) if not isinstance(val, (str, bool, type(None))) else val

        return {
            "sample_id": self.sample_id,
            "base_calls": self.base_calls,
            "phred_scores": [int(x) for x in self.phred_scores],
            "peak_locations": [int(x) for x in self.peak_locations],
            "channels": {k: [int(x) for x in v] for k, v in self.channels.items()},
            "raw_channels": (
                {k: [int(x) for x in v] for k, v in self.raw_channels.items()}
                if self.raw_channels is not None
                else None
            ),
            "filter_wheel_order": self.filter_wheel_order,
            "channel_tag_mapping": self.channel_tag_mapping,
            "metadata": _sanitize(self.metadata),
        }

    def to_json(self, indent: int = 2) -> str:
        """Serialize trace data to JSON string."""
        return json.dumps(self.to_dict(), indent=indent)

    @classmethod
    def from_dict(cls, data: Dict[str, Any]) -> TraceData:
        """Construct TraceData from dictionary."""
        # Accept the pre-rename key "processed_channels" from older saved JSON
        raw_channels_data = data.get("raw_channels", data.get("processed_channels"))
        return cls(
            sample_id=data.get("sample_id", "unknown"),
            base_calls=data.get("base_calls", ""),
            phred_scores=[int(x) for x in data.get("phred_scores", [])],
            peak_locations=[int(x) for x in data.get("peak_locations", [])],
            channels={k: [int(x) for x in v] for k, v in data.get("channels", {}).items()},
            raw_channels=(
                {k: [int(x) for x in v] for k, v in raw_channels_data.items()}
                if raw_channels_data is not None
                else None
            ),
            filter_wheel_order=data.get("filter_wheel_order", "GATC"),
            channel_tag_mapping=data.get("channel_tag_mapping", {}),
            metadata=data.get("metadata", {}),
        )

    @classmethod
    def from_json(cls, json_str: str) -> TraceData:
        """Construct TraceData from JSON string."""
        return cls.from_dict(json.loads(json_str))

    def deconvolve(self, wt_reference: TraceData, **kwargs: Any) -> Any:
        """Perform NNLS matrix deconvolution against a wild-type reference trace.

        Args:
            wt_reference: Wild-type reference TraceData.
            **kwargs: Additional parameters passed to deconvolve_trace.

        Returns:
            DeconvolutionResult with R^2 and predicted indel efficiencies.
        """
        from tracepulse_dsp.deconvolution import deconvolve_trace
        return deconvolve_trace(edited_trace=self, wt_trace=wt_reference, **kwargs)


    def compute_metrics(self, **kwargs: Any) -> TraceMetrics:
        """Extract quantitative quality metrics for this trace.

        Args:
            **kwargs: Additional parameters passed to extract_trace_metrics
                (e.g. wt_reference, guide_rna, window_size).

        Returns:
            Populated TraceMetrics instance.
        """
        from tracepulse_dsp.metrics import extract_trace_metrics
        return extract_trace_metrics(self, **kwargs)
