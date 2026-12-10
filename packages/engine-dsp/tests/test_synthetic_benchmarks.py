"""Verification test suite for 20 synthetic control traces ."""

import json
from pathlib import Path
import pytest

from tracepulse_dsp.deconvolution import deconvolve_trace
from tracepulse_dsp.metrics import extract_trace_metrics
from tracepulse_dsp.synthetic import (
    build_benchmark_suite,
    generate_synthetic_trace,
    run_and_export_synthetic_benchmarks,
)


def get_fixtures_dir() -> Path:
    possible = [
        Path(__file__).resolve().parents[3] / "tests" / "fixtures",
        Path(__file__).resolve().parents[1] / "tests" / "fixtures",
        Path("tests/fixtures"),
    ]
    for p in possible:
        if p.exists():
            return p
    target = Path("tests/fixtures")
    target.mkdir(parents=True, exist_ok=True)
    return target


class TestSyntheticBenchmarkSuite:
    """Test suite running 20 benchmark control traces across all rubric categories."""

    @pytest.fixture(scope="class")
    def benchmark_data(self):
        wt_ref, benchmarks = build_benchmark_suite()
        return wt_ref, benchmarks

    def test_suite_composition(self, benchmark_data):
        wt_ref, benchmarks = benchmark_data
        assert len(benchmarks) == 20
        assert wt_ref.sample_id == "WT_REFERENCE_CONTROL"

        # Check coverage of all genotype categories
        genotypes = [cfg.genotype_classification for cfg, _ in benchmarks]
        assert genotypes.count("UNEDITED_WILD_TYPE") == 8  # 5 pure WT + 3 failure modes
        assert genotypes.count("BIALLELIC_FRAME_SHIFT_KO") == 5
        assert genotypes.count("HETEROZYGOUS_KO_WT") == 3
        assert genotypes.count("IN_FRAME_EDIT_ONLY") == 2
        assert genotypes.count("POLYCLONAL_MOSAIC") == 2

        # Check coverage of failure modes
        failures = [cfg.failure_mode for cfg, _ in benchmarks]
        assert "LOW_TEMPLATE_CONCENTRATION" in failures
        assert "PRIMER_DIMER_SLIPPAGE" in failures
        assert "EARLY_DYE_BLOB" in failures

    def test_pure_wild_type_traces(self, benchmark_data):
        wt_ref, benchmarks = benchmark_data
        wt_benchmarks = [b for b in benchmarks if b[0].sample_id.startswith("SYN_0") and "WT" in b[0].sample_id]
        assert len(wt_benchmarks) == 5

        for cfg, trace in wt_benchmarks:
            metrics = extract_trace_metrics(
                trace_data=trace,
                wt_reference=wt_ref,
                cleavage_site_ed=cfg.cut_site,
                cleavage_site_wt=cfg.cut_site,
                shift_range=(-5, 5),
                deconv_window_length=45,
            )

            # High R^2 on clean WT
            assert metrics.deconvolution_r_squared >= 0.85
            # Unedited WT allele dominates
            assert metrics.predicted_indel_efficiencies.get("0", 0.0) > 0.85
            # High Phred scores
            assert metrics.mean_phred_score > 30.0

    def test_biallelic_ko_traces(self, benchmark_data):
        wt_ref, benchmarks = benchmark_data
        ko_benchmarks = [b for b in benchmarks if "KO" in b[0].sample_id]
        assert len(ko_benchmarks) == 5

        for cfg, trace in ko_benchmarks:
            metrics = extract_trace_metrics(
                trace_data=trace,
                wt_reference=wt_ref,
                cleavage_site_ed=cfg.cut_site,
                cleavage_site_wt=cfg.cut_site,
                shift_range=(-5, 5),
                deconv_window_length=45,
            )

            assert metrics.deconvolution_r_squared >= 0.85
            # Unedited WT should be near zero for biallelic KO
            assert metrics.predicted_indel_efficiencies.get("0", 0.0) < 0.10

            # Verify dominant indels match ground truth
            for shift, expected_weight in cfg.alleles.items():
                key = f"+{shift}" if shift > 0 else str(shift)
                pred = metrics.predicted_indel_efficiencies.get(key, 0.0)
                assert pytest.approx(pred, abs=0.15) == expected_weight

    def test_heterozygous_ko_wt_traces(self, benchmark_data):
        wt_ref, benchmarks = benchmark_data
        het_benchmarks = [b for b in benchmarks if "HET" in b[0].sample_id]
        assert len(het_benchmarks) == 3

        for cfg, trace in het_benchmarks:
            metrics = extract_trace_metrics(
                trace_data=trace,
                wt_reference=wt_ref,
                cleavage_site_ed=cfg.cut_site,
                cleavage_site_wt=cfg.cut_site,
                shift_range=(-5, 5),
                deconv_window_length=45,
            )

            assert metrics.deconvolution_r_squared >= 0.85
            # Both WT and indel should be approximately 40-60%
            wt_frac = metrics.predicted_indel_efficiencies.get("0", 0.0)
            assert 0.35 <= wt_frac <= 0.65

    def test_wet_lab_failure_modes(self, benchmark_data):
        wt_ref, benchmarks = benchmark_data

        # 1. Low Template Concentration
        low_temp_cfg, low_temp_trace = next(b for b in benchmarks if b[0].failure_mode == "LOW_TEMPLATE_CONCENTRATION")
        low_metrics = extract_trace_metrics(low_temp_trace, wt_reference=wt_ref)
        # SNR should be severely depressed (< 8.0)
        assert low_metrics.signal_to_noise_ratio < 8.0
        assert low_metrics.mean_phred_score < 25.0

        # 2. Primer Dimer / Capillary Slippage
        pd_cfg, pd_trace = next(b for b in benchmarks if b[0].failure_mode == "PRIMER_DIMER_SLIPPAGE")
        pd_metrics = extract_trace_metrics(pd_trace, wt_reference=wt_ref)
        # Peak spacing stdev should be elevated (> 5.0)
        assert pd_metrics.peak_spacing_stdev > 5.0

        # 3. Early Dye Blob
        blob_cfg, blob_trace = next(b for b in benchmarks if b[0].failure_mode == "EARLY_DYE_BLOB")
        blob_metrics = extract_trace_metrics(blob_trace, wt_reference=wt_ref)
        # Elevated uncalled secondary peaks due to blob
        assert blob_metrics.uncalled_secondary_peaks_ratio > 0.15

    def test_export_and_json_structure(self):
        fixtures_dir = get_fixtures_dir()
        out_json_path = fixtures_dir / "synthetic_20_traces_metrics.json"

        results = run_and_export_synthetic_benchmarks(out_json_path)

        assert len(results) == 20
        assert out_json_path.exists()

        # Check JSON loadability
        with open(out_json_path, "r") as f:
            data = json.load(f)

        assert len(data) == 20

        # Check that each entry has all 8 TraceMetricState fields
        required_schema_keys = {
            "sample_id",
            "mean_phred_score",
            "min_phred_in_window",
            "signal_to_noise_ratio",
            "peak_spacing_stdev",
            "uncalled_secondary_peaks_ratio",
            "deconvolution_r_squared",
            "predicted_indel_efficiencies",
        }

        for record in data:
            assert required_schema_keys.issubset(set(record.keys()))
            assert isinstance(record["sample_id"], str)
            assert isinstance(record["mean_phred_score"], (int, float))
            assert isinstance(record["min_phred_in_window"], (int, float))
            assert isinstance(record["signal_to_noise_ratio"], (int, float))
            assert isinstance(record["peak_spacing_stdev"], (int, float))
            assert isinstance(record["uncalled_secondary_peaks_ratio"], (int, float))
            assert isinstance(record["deconvolution_r_squared"], (int, float))
            assert isinstance(record["predicted_indel_efficiencies"], dict)
            assert "ground_truth" in record
