"""Trimmed QC region and MAD SNR (opt-in)."""

import pytest

from tests.test_abi_parser import find_fixture_path
from tracepulse_dsp.abi_parser import parse_abi
from tracepulse_dsp.metrics import extract_trace_metrics, quality_trim


def test_quality_trim_picks_max_scoring_segment():
    assert quality_trim([5, 5, 30, 30, 30, 5], cutoff=20) == (2, 5)
    assert quality_trim([5, 5, 5], cutoff=20) == (0, 0)


def test_wt_control_passes_on_trimmed_region():
    wt = parse_abi(find_fixture_path("elane/M1_knockout_exon2/M1_01_WT_control.ab1"))
    m = extract_trace_metrics(wt, trim_cutoff=20, snr_method="mad")
    # Nothing to trim: this read is above the cutoff from its first base to its last
    assert (m.qc_region_start, m.qc_region_end) == (0, wt.num_bases)
    assert m.min_phred_in_window >= 25.0
    assert m.signal_to_noise_ratio >= 15.0
    assert m.uncalled_secondary_peaks_ratio < 0.10


def test_edited_read_measured_upstream_of_cut():
    ed = parse_abi(find_fixture_path("elane/M1_knockout_exon2/M1_04_compound_het_del1_ins1.ab1"))
    m = extract_trace_metrics(ed, trim_cutoff=20, snr_method="mad", qc_cut_index=116)
    assert m.qc_region_end == 111
    assert m.mean_phred_score >= 35.0
    assert m.signal_to_noise_ratio >= 15.0
    assert m.uncalled_secondary_peaks_ratio < 0.15


def test_short_qc_region_falls_back_with_warning():
    ed = parse_abi(find_fixture_path("elane/M1_knockout_exon2/M1_04_compound_het_del1_ins1.ab1"))
    m = extract_trace_metrics(ed, trim_cutoff=20, snr_method="mad", qc_cut_index=40)
    assert m.qc_region_end - m.qc_region_start >= 40
    assert any("QC region" in w for w in m.warnings)


def test_defaults_unchanged():
    wt = parse_abi(find_fixture_path("elane/M1_knockout_exon2/M1_01_WT_control.ab1"))
    m = extract_trace_metrics(wt)
    assert (m.qc_region_start, m.qc_region_end) == (0, wt.num_bases)
    # Whole-read behaviour preserved: the metrics match the untrimmed read's own scores
    assert m.mean_phred_score == pytest.approx(sum(wt.phred_scores) / wt.num_bases, abs=0.01)
    assert m.warnings == []
