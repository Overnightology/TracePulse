"""Unit tests for baseline correction and NNLS matrix deconvolution."""

from pathlib import Path
import numpy as np
import pytest

from tracepulse_dsp.abi_parser import parse_abi
from tracepulse_dsp.alignment import (
    determine_decomposition_window,
    find_cleavage_site_from_guide,
    find_cleavage_site_unsupervised,
    find_sequence_offset,
    reverse_complement,
)
from tracepulse_dsp.baseline import (
    calibrate_channel_scales,
    subtract_baseline,
    subtract_channel_baselines,
)
from tracepulse_dsp.deconvolution import (
    DeconvolutionResult,
    deconvolve_bidirectional,
    deconvolve_dual_sgrna,
    deconvolve_trace,
)
from tracepulse_dsp.guide import locate_guide
from tracepulse_dsp.metrics import extract_trace_metrics
from tracepulse_dsp.models import TraceData
from tracepulse_dsp.synthetic import render_mixture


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


class TestBaselineCorrection:
    """Test suite for baseline correction and trace normalization."""

    def test_subtract_baseline_synthetic(self):
        # Create synthetic peaks with constant baseline offset
        x = np.linspace(0, 1000, 1000)
        baseline = 100.0 + 0.05 * x
        peaks = 500.0 * np.exp(-((x - 300) ** 2) / (2 * 10**2)) + 600.0 * np.exp(-((x - 600) ** 2) / (2 * 10**2))
        noisy_signal = baseline + peaks

        corrected = subtract_baseline(noisy_signal, window_size=100, smooth_size=30)
        assert np.all(corrected >= 0.0)
        # In baseline regions (away from peaks), signal should be near 0
        assert np.mean(corrected[:200]) < 20.0
        assert np.mean(corrected[700:]) < 20.0
        # Peak amplitudes should be preserved
        assert corrected[300] > 450.0
        assert corrected[600] > 550.0

    def test_subtract_channel_baselines_fixture(self):
        wt = parse_abi(find_fixture_path("elane/M1_knockout_exon2/M1_01_WT_control.ab1"))
        corrected_ch = subtract_channel_baselines(wt.channels, method="rolling_min")

        assert set(corrected_ch.keys()) == {"A", "C", "G", "T"}
        for ch in ["A", "C", "G", "T"]:
            assert len(corrected_ch[ch]) == len(wt.channels[ch])
            assert np.all(corrected_ch[ch] >= 0.0)

    def test_calibrate_channel_scales(self):
        wt = parse_abi(find_fixture_path("elane/M1_knockout_exon2/M1_01_WT_control.ab1"))
        ed = parse_abi(find_fixture_path("elane/M1_knockout_exon2/M1_04_compound_het_del1_ins1.ab1"))

        scales = calibrate_channel_scales(
            wt_channels=wt.channels,
            edited_channels=ed.channels,
            wt_peak_locations=wt.peak_locations,
            edited_peak_locations=ed.peak_locations,
            wt_indices=list(range(40, 80)),
            edited_indices=list(range(42, 82)),
        )
        assert set(scales.keys()) == {"A", "C", "G", "T"}
        for s in scales.values():
            assert 0.5 < s < 2.0


class TestAlignment:
    """Test suite for sequence offset and cleavage site alignment."""

    @pytest.fixture(scope="class")
    def wt_trace(self):
        return parse_abi(find_fixture_path("elane/M1_knockout_exon2/M1_01_WT_control.ab1"))

    @pytest.fixture(scope="class")
    def edited_trace(self):
        return parse_abi(find_fixture_path("elane/M1_knockout_exon2/M1_04_compound_het_del1_ins1.ab1"))

    def test_find_sequence_offset(self, wt_trace, edited_trace):
        offset = find_sequence_offset(wt_trace.base_calls, edited_trace.base_calls)
        # Both reads start at the same base, so the sequences need no shift to line up
        assert offset == 0

    def test_find_cleavage_site_unsupervised(self, wt_trace, edited_trace):
        ed_cut, wt_cut = find_cleavage_site_unsupervised(edited_trace, wt_trace)
        # The traces diverge where the guide cuts, base 170 of the read
        assert 167 <= ed_cut <= 172
        assert 167 <= wt_cut <= 172
        assert ed_cut - wt_cut == 0

    def test_find_cleavage_site_from_guide(self, wt_trace):
        # The panel's exon 2 guide, on the plus strand of this read (CGG PAM 3' of it).
        # The cut lands where the edited trace diverges (unsupervised estimate: base 169).
        guide = "CTGCGCGGAGGCCACTTCTG"
        cut = find_cleavage_site_from_guide(wt_trace.base_calls, guide)
        assert cut == 170

    def test_find_cleavage_site_from_guide_requires_pam(self):
        protospacer = "GACTTCAGCTAGCATCGATC"
        seq = "A" * 30 + protospacer + "TTA" + "A" * 30  # no NGG after the protospacer
        assert find_cleavage_site_from_guide(seq, protospacer) is None
        assert find_cleavage_site_from_guide(seq, protospacer, require_pam=False) == 30 + 17

    def test_find_cleavage_site_from_guide_both_strands(self):
        from tracepulse_dsp.alignment import reverse_complement

        protospacer = "GACTTCAGCTAGCATCGATC"
        fwd = "A" * 30 + protospacer + "TGG" + "A" * 30
        assert find_cleavage_site_from_guide(fwd, protospacer) == 30 + 17

        rev = "T" * 30 + "CCA" + reverse_complement(protospacer) + "T" * 30
        assert find_cleavage_site_from_guide(rev, protospacer) == 33 + 3

    def test_find_cleavage_site_from_guide_iupac_pam(self):
        protospacer = "GACTTCAGCTAGCATCGATC"
        seq = "A" * 30 + protospacer + "CAGT" + "A" * 30
        assert find_cleavage_site_from_guide(seq, protospacer, pam="NGG") is None
        assert find_cleavage_site_from_guide(seq, protospacer, pam="NRG") == 30 + 17

    def test_short_trace_raises_value_error(self, wt_trace):
        short = TraceData(
            sample_id="short",
            base_calls=wt_trace.base_calls[:30],
            phred_scores=wt_trace.phred_scores[:30],
            peak_locations=wt_trace.peak_locations[:30],
            channels=wt_trace.channels,
        )
        with pytest.raises(ValueError, match="too short"):
            deconvolve_trace(short, wt_trace, cleavage_site_ed=25, cleavage_site_wt=25)

    def test_short_trace_metrics_skip_deconvolution(self, wt_trace):
        short = TraceData(
            sample_id="short",
            base_calls=wt_trace.base_calls[:30],
            phred_scores=wt_trace.phred_scores[:30],
            peak_locations=wt_trace.peak_locations[:30],
            channels=wt_trace.channels,
        )
        metrics = extract_trace_metrics(
            short, wt_reference=wt_trace, cleavage_site_ed=25, cleavage_site_wt=25
        )
        assert metrics.deconvolution_r_squared is None
        assert metrics.to_trace_metric_state()["deconvolution_r_squared"] is None
        assert any("too short" in w for w in metrics.warnings)

    def test_determine_decomposition_window(self):
        ed_start, ed_end, wt_start, wt_end = determine_decomposition_window(
            cleavage_site_ed=116,
            cleavage_site_wt=114,
            max_ed_len=555,
            max_wt_len=589,
            window_length=60,
            start_offset=4,
            shift_range=(-15, 10),
        )
        assert ed_start == 120
        assert ed_end == 180
        assert wt_start == 118
        assert wt_end == 178
        assert ed_end - ed_start == 60


class TestNNLSDeconvolution:
    """Test suite for NNLS matrix deconvolution on fixtures."""

    @pytest.fixture(scope="class")
    def wt_trace(self):
        return parse_abi(find_fixture_path("elane/M1_knockout_exon2/M1_01_WT_control.ab1"))

    @pytest.fixture(scope="class")
    def edited_trace(self):
        return parse_abi(find_fixture_path("elane/M1_knockout_exon2/M1_04_compound_het_del1_ins1.ab1"))

    def test_deconvolve_wt_vs_wt(self, wt_trace):
        """Self-deconvolution on WT reference should return R^2=1.0 and 100% unedited WT."""
        res = deconvolve_trace(
            edited_trace=wt_trace,
            wt_trace=wt_trace,
            cleavage_site_ed=114,
            cleavage_site_wt=114,
            shift_range=(-10, 10),
            window_length=50,
        )
        assert res.r_squared > 0.99
        assert res.unedited_wt_efficiency > 0.99
        assert res.total_editing_efficiency < 0.01
        assert "0" in res.predicted_indel_efficiencies
        assert res.predicted_indel_efficiencies["0"] > 0.99

    def test_deconvolve_edited_read(self, wt_trace, edited_trace):
        """Deconvolution of the edited read should pass the rule engine's hard threshold (R^2 >= 0.85)."""
        res = deconvolve_trace(
            edited_trace=edited_trace,
            wt_trace=wt_trace,
            shift_range=(-15, 10),
            window_length=60,
        )

        # 1. Goodness of fit exceeds the rule engine's acceptance threshold (0.85)
        assert res.r_squared >= 0.85, f"R^2 was {res.r_squared}, expected >= 0.85"

        # 2. Total editing efficiency is high (> 90%)
        assert res.total_editing_efficiency > 0.90
        assert res.unedited_wt_efficiency < 0.10

        # 3. Major CRISPR indels detected (+1, -1, +4, +8)
        assert "+1" in res.predicted_indel_efficiencies
        assert "-1" in res.predicted_indel_efficiencies
        assert res.predicted_indel_efficiencies["+1"] > 0.15  # ~21%
        assert res.predicted_indel_efficiencies["-1"] > 0.15  # ~20%

        # 4. Residuals and fit vectors populated
        assert res.residuals_norm > 0.0
        assert len(res.fitted_signal) == len(res.observed_signal)

    def test_trace_metrics_integration_with_wt_reference(self, wt_trace, edited_trace):
        """Verify compute_metrics with wt_reference populates the rule engine's schema fields."""
        metrics = extract_trace_metrics(
            trace_data=edited_trace,
            wt_reference=wt_trace,
        )

        assert metrics.deconvolution_r_squared >= 0.85
        assert len(metrics.predicted_indel_efficiencies) > 0
        assert "+1" in metrics.predicted_indel_efficiencies
        assert "-1" in metrics.predicted_indel_efficiencies

        # Test schema payload conversion
        state = metrics.to_trace_metric_state()
        assert state["deconvolution_r_squared"] >= 0.85
        assert isinstance(state["predicted_indel_efficiencies"], dict)
        assert state["predicted_indel_efficiencies"]["+1"] > 0.15

    def test_trace_data_deconvolve_method(self, wt_trace, edited_trace):
        """Verify TraceData.deconvolve helper method."""
        res = edited_trace.deconvolve(wt_trace)
        assert isinstance(res, DeconvolutionResult)
        assert res.r_squared >= 0.85

    def test_deconvolution_result_serialization(self, wt_trace, edited_trace):
        """Test to_dict, to_json, from_dict, from_json serialization."""
        res = deconvolve_trace(edited_trace, wt_trace)

        d = res.to_dict()
        assert isinstance(d, dict)
        assert d["r_squared"] == res.r_squared
        assert d["total_editing_efficiency"] == res.total_editing_efficiency

        json_str = res.to_json()
        assert isinstance(json_str, str)

        restored = DeconvolutionResult.from_json(json_str)
        assert restored.r_squared == res.r_squared
        assert restored.total_editing_efficiency == res.total_editing_efficiency
        assert restored.predicted_indel_efficiencies == res.predicted_indel_efficiencies
        assert restored.cleavage_site_ed == res.cleavage_site_ed

    def test_indel_sign_convention(self):
        """Test that -1 means deletion and +2 means insertion, completely independently of _resolve_allele_base."""
        import numpy as np
        import copy
        from tracepulse_dsp.synthetic import SyntheticConfig, generate_synthetic_trace
        from tracepulse_dsp.deconvolution import deconvolve_trace
        
        rng = np.random.default_rng(42)
        wt_seq = "".join(rng.choice(["A", "C", "G", "T"], size=300))
        cut = 100
        
        del1_seq = wt_seq[:100] + wt_seq[101:]
        ins2_seq = wt_seq[:100] + "AC" + wt_seq[100:]
        
        cfg_wt = SyntheticConfig(sample_id="WT", template_sequence=wt_seq, cut_site=cut, alleles={0: 1.0}, random_seed=1)
        trace_wt = generate_synthetic_trace(cfg_wt)
        
        cfg_del = SyntheticConfig(sample_id="DEL", template_sequence=del1_seq, cut_site=cut, alleles={0: 1.0}, random_seed=1)
        trace_del = generate_synthetic_trace(cfg_del)
        
        cfg_ins = SyntheticConfig(sample_id="INS", template_sequence=ins2_seq, cut_site=cut, alleles={0: 1.0}, random_seed=1)
        trace_ins = generate_synthetic_trace(cfg_ins)
        
        res_del = deconvolve_trace(
            edited_trace=trace_del,
            wt_trace=trace_wt,
            cleavage_site_ed=cut,
            cleavage_site_wt=cut,
            shift_range=(-5, 5),
            window_length=50,
            apply_baseline_subtraction=False
        )
        assert "-1" in res_del.predicted_indel_efficiencies
        assert res_del.predicted_indel_efficiencies["-1"] > 0.8
        
        res_ins = deconvolve_trace(
            edited_trace=trace_ins,
            wt_trace=trace_wt,
            cleavage_site_ed=cut,
            cleavage_site_wt=cut,
            shift_range=(-5, 5),
            window_length=50,
            apply_baseline_subtraction=False
        )
        assert "+2" in res_ins.predicted_indel_efficiencies
        assert res_ins.predicted_indel_efficiencies["+2"] > 0.8
        
        mix_trace = copy.deepcopy(trace_del)
        min_len = min(len(trace_del.channels["A"]), len(trace_ins.channels["A"]))
        for ch in ["A", "C", "G", "T"]:
            arr_del = np.array(trace_del.channels[ch][:min_len])
            arr_ins = np.array(trace_ins.channels[ch][:min_len])
            mix_trace.channels[ch] = (0.5 * arr_del + 0.5 * arr_ins).tolist()
        mix_trace.peak_locations = [p for p in mix_trace.peak_locations if p < min_len]
        
        res_mix = deconvolve_trace(
            edited_trace=mix_trace,
            wt_trace=trace_wt,
            cleavage_site_ed=cut,
            cleavage_site_wt=cut,
            shift_range=(-5, 5),
            window_length=50,
            apply_baseline_subtraction=False
        )
        assert "-1" in res_mix.predicted_indel_efficiencies
        assert res_mix.predicted_indel_efficiencies["-1"] > 0.35
        assert "+2" in res_mix.predicted_indel_efficiencies
        assert res_mix.predicted_indel_efficiencies["+2"] > 0.35


def _bidirectional_setup(fwd_snr: float = 40.0):
    rng = np.random.default_rng(21)
    ref = "".join(rng.choice(list("ACGT"), 300))
    guide = ref[130:150]
    ref = ref[:150] + "AGG" + ref[153:]
    fwd_hit = locate_guide(ref, guide)
    c = fwd_hit.cut_index
    del2 = ref[:c] + ref[c + 2:] + "AC"
    rc_ref = reverse_complement(ref)
    rev_hit = locate_guide(rc_ref, guide)
    rc_del2 = reverse_complement(ref[:c] + ref[c + 2:]) + "AC"
    reads = dict(
        fwd_edited=render_mixture({ref: 0.5, del2: 0.5}, "F", snr=fwd_snr),
        fwd_wt=render_mixture({ref: 1.0}, "FWT", seed=11),
        rev_edited=render_mixture({rc_ref: 0.5, rc_del2: 0.5}, "R", seed=5),
        rev_wt=render_mixture({rc_ref: 1.0}, "RWT", seed=13),
    )
    cuts = dict(
        fwd_cleavage_ed=c, fwd_cleavage_wt=c,
        rev_cleavage_ed=rev_hit.cut_index, rev_cleavage_wt=rev_hit.cut_index,
    )
    return reads, cuts


def test_bidirectional_joint_fit_recovers_the_mixture():
    reads, cuts = _bidirectional_setup()
    res = deconvolve_bidirectional(**reads, **cuts)
    assert res.predicted_indel_efficiencies["0"] == pytest.approx(0.5, abs=0.06)
    assert res.predicted_indel_efficiencies["-2"] == pytest.approx(0.5, abs=0.06)
    assert res.r_squared > 0.9
    assert res.cleavage_site_ed == cuts["fwd_cleavage_ed"]


def test_bidirectional_fit_is_steadier_than_a_noisy_forward_read():
    reads, cuts = _bidirectional_setup(fwd_snr=4.0)
    fwd_only = deconvolve_trace(
        reads["fwd_edited"], reads["fwd_wt"],
        cleavage_site_ed=cuts["fwd_cleavage_ed"], cleavage_site_wt=cuts["fwd_cleavage_wt"],
    )
    joint = deconvolve_bidirectional(**reads, **cuts)
    err = lambda r: abs(r.predicted_indel_efficiencies.get("-2", 0.0) - 0.5)
    assert err(joint) <= err(fwd_only) + 1e-9
    assert err(joint) < 0.08


def _dual_setup():
    rng = np.random.default_rng(8)
    ref = "".join(rng.choice(list("ACGT"), 420))
    ref = ref[:120] + "AGG" + ref[123:220] + "TGG" + ref[223:]
    hit1, hit2 = locate_guide(ref, ref[100:120]), locate_guide(ref, ref[200:220])
    c1, c2 = hit1.cut_index, hit2.cut_index
    pad = lambda s: s + "ACGT" * ((len(ref) - len(s)) // 4 + 1)
    excised = pad(ref[:c1] + ref[c2:])[: len(ref)]
    del1 = pad(ref[:c1] + ref[c1 + 1:])[: len(ref)]
    return ref, c1, c2, excised, del1


def test_dual_sgrna_quantifies_excision_and_small_indels():
    ref, c1, c2, excised, del1 = _dual_setup()
    edited = render_mixture({ref: 0.3, excised: 0.5, del1: 0.2}, "dual")
    wt = render_mixture({ref: 1.0}, "WT", seed=11)
    res = deconvolve_dual_sgrna(edited, wt, cleavage1_ed=c1, cleavage1_wt=c1, cleavage2_wt=c2)
    span = c2 - c1
    assert res.predicted_indel_efficiencies[f"-{span}"] == pytest.approx(0.5, abs=0.06)
    assert res.predicted_indel_efficiencies["0"] == pytest.approx(0.3, abs=0.06)
    assert res.predicted_indel_efficiencies["-1"] == pytest.approx(0.2, abs=0.06)
    assert res.window_length <= span - 4  # window stops before the second cut


def test_dual_sgrna_rejects_cuts_in_the_wrong_order():
    ref, c1, c2, _, _ = _dual_setup()
    wt = render_mixture({ref: 1.0}, "WT", seed=11)
    with pytest.raises(ValueError, match="downstream"):
        deconvolve_dual_sgrna(wt, wt, cleavage1_ed=c2, cleavage1_wt=c2, cleavage2_wt=c1)
