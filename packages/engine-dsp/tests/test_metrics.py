"""Unit tests for quantitative trace quality metrics in tracepulse_dsp."""

from pathlib import Path
import pytest

from tracepulse_dsp.abi_parser import parse_abi
from tracepulse_dsp.metrics import (
    calculate_peak_spacing_metrics,
    calculate_phred_metrics,
    calculate_secondary_peak_ratios,
    calculate_snr_metrics,
    extract_trace_metrics,
)
from tracepulse_dsp.models import TraceMetrics


def find_fixture_path(filename: str) -> Path:
    """Resolve path to fixture file across different pytest execution roots."""
    possible_roots = [
        Path(__file__).resolve().parents[3] / "tests" / "fixtures" / filename,
        Path(__file__).resolve().parents[1] / "tests" / "fixtures" / filename,
        Path("tests/fixtures") / filename,
    ]
    for p in possible_roots:
        if p.exists():
            return p
    raise FileNotFoundError(f"Fixture file not found: {filename}")


class TestTraceMetrics:
    """Test suite for metrics calculation."""

    @pytest.fixture(scope="class")
    def wt_trace(self):
        return parse_abi(find_fixture_path("elane/M1_knockout_exon2/M1_01_WT_control.ab1"))

    @pytest.fixture(scope="class")
    def edited_trace(self):
        return parse_abi(find_fixture_path("elane/M1_knockout_exon2/M1_04_compound_het_del1_ins1.ab1"))

    def test_phred_metrics(self, wt_trace, edited_trace):
        wt_mean, wt_min_window = calculate_phred_metrics(wt_trace.phred_scores, window_size=20)
        assert 40.0 < wt_mean < 43.0
        assert wt_min_window > 35.0

        # Mixed alleles call ambiguous bases, which the basecaller scores low
        edited_mean, edited_min_window = calculate_phred_metrics(edited_trace.phred_scores, window_size=20)
        assert 26.0 < edited_mean < 31.0
        assert edited_min_window < wt_min_window

    def test_phred_metrics_edge_cases(self):
        # Empty scores
        mean_p, min_w = calculate_phred_metrics([])
        assert mean_p == 0.0
        assert min_w == 0.0

        # Scores shorter than window
        scores = [30, 40, 50]
        mean_p, min_w = calculate_phred_metrics(scores, window_size=20)
        assert mean_p == 40.0
        assert min_w == 40.0

        # Uniform scores
        uniform = [35] * 50
        mean_p, min_w = calculate_phred_metrics(uniform, window_size=20)
        assert mean_p == 35.0
        assert min_w == 35.0

    def test_peak_spacing_metrics(self, wt_trace, edited_trace):
        mean_wt, std_wt = calculate_peak_spacing_metrics(wt_trace.peak_locations)
        assert 11.5 < mean_wt < 13.0
        assert 1.5 < std_wt < 2.5

        mean_ed, std_ed = calculate_peak_spacing_metrics(edited_trace.peak_locations)
        assert 11.5 < mean_ed < 13.0
        assert 1.5 < std_ed < 2.5

    def test_peak_spacing_edge_cases(self):
        # Empty and single point
        assert calculate_peak_spacing_metrics([]) == (0.0, 0.0)
        assert calculate_peak_spacing_metrics([100]) == (0.0, 0.0)

        # Uniform spacing of 10
        plocs = [10, 20, 30, 40, 50]
        mean_sp, std_sp = calculate_peak_spacing_metrics(plocs)
        assert mean_sp == 10.0
        assert std_sp == 0.0

    def test_secondary_peaks_ratio(self, wt_trace, edited_trace):
        wt_sec_ratio, wt_per_peak = calculate_secondary_peak_ratios(
            wt_trace.channels, wt_trace.peak_locations, wt_trace.base_calls
        )
        # A single allele leaves clean primary peaks
        assert wt_sec_ratio < 0.15
        assert len(wt_per_peak) == wt_trace.num_bases

        edited_sec_ratio, ed_per_peak = calculate_secondary_peak_ratios(
            edited_trace.channels, edited_trace.peak_locations, edited_trace.base_calls
        )
        # Two indel alleles at the cut put a second peak under most of the read
        assert edited_sec_ratio > 5 * wt_sec_ratio
        assert len(ed_per_peak) == edited_trace.num_bases

    def test_snr_metrics(self, wt_trace, edited_trace):
        wt_snr, wt_ch_snrs, wt_peaks, wt_noises = calculate_snr_metrics(
            wt_trace.channels, wt_trace.peak_locations, wt_trace.base_calls
        )
        # A read this clean carries plenty of signal over its noise floor
        assert wt_snr > 15.0
        for b in ["A", "C", "G", "T"]:
            assert wt_ch_snrs[b] > 15.0
            assert wt_peaks[b] > 300.0
            assert wt_noises[b] > 0.0

        ed_snr, ed_ch_snrs, ed_peaks, ed_noises = calculate_snr_metrics(
            edited_trace.channels, edited_trace.peak_locations, edited_trace.base_calls
        )
        # A mixture shows up in the secondary peaks, not in the noise floor, so SNR stays usable
        assert ed_snr > 15.0

    def test_extract_trace_metrics(self, wt_trace):
        metrics = extract_trace_metrics(wt_trace, window_size=20)

        assert isinstance(metrics, TraceMetrics)
        assert metrics.sample_id == wt_trace.sample_id
        assert metrics.total_bases == wt_trace.num_bases
        assert metrics.mean_phred_score > 40.0
        assert metrics.signal_to_noise_ratio > 15.0
        assert metrics.peak_spacing_stdev < 3.0
        assert metrics.uncalled_secondary_peaks_ratio < 0.15

    def test_rules_trace_metric_state_conformance(self, wt_trace):
        """Verify output dictionary strictly matches the rule engine's TraceMetricState schema."""
        metrics = extract_trace_metrics(wt_trace)
        state = metrics.to_trace_metric_state()

        # Keys specified in packages/rules/src/schema.ts
        expected_keys = {
            "sample_id",
            "mean_phred_score",
            "min_phred_in_window",
            "signal_to_noise_ratio",
            "peak_spacing_stdev",
            "uncalled_secondary_peaks_ratio",
            "deconvolution_r_squared",
            "predicted_indel_efficiencies",
        }
        assert set(state.keys()) == expected_keys
        assert isinstance(state["sample_id"], str)
        assert isinstance(state["mean_phred_score"], float)
        assert isinstance(state["min_phred_in_window"], float)
        assert isinstance(state["signal_to_noise_ratio"], float)
        assert isinstance(state["peak_spacing_stdev"], float)
        assert isinstance(state["uncalled_secondary_peaks_ratio"], float)
        assert state["deconvolution_r_squared"] is None or isinstance(state["deconvolution_r_squared"], float)
        assert isinstance(state["predicted_indel_efficiencies"], dict)

    def test_trace_metrics_serialization(self, wt_trace):
        metrics = extract_trace_metrics(wt_trace)

        # to_dict
        d = metrics.to_dict()
        assert isinstance(d, dict)
        assert d["sample_id"] == metrics.sample_id

        # to_json and from_json
        json_str = metrics.to_json()
        assert isinstance(json_str, str)
        restored = TraceMetrics.from_json(json_str)

        assert restored.sample_id == metrics.sample_id
        assert pytest.approx(restored.mean_phred_score) == metrics.mean_phred_score
        assert pytest.approx(restored.signal_to_noise_ratio) == metrics.signal_to_noise_ratio
        assert pytest.approx(restored.peak_spacing_stdev) == metrics.peak_spacing_stdev
