import numpy as np
import pytest

from tracepulse_dsp.alignment import reverse_complement
from tracepulse_dsp.guide import locate_guide
from tracepulse_dsp.hdr import DonorDesignError, design_hdr, quantify_hdr
from tracepulse_dsp.synthetic import render_mixture


def _setup():
    rng = np.random.default_rng(5)
    ref = "".join(rng.choice(list("ACGT"), 320))
    guide = ref[130:150]
    ref = ref[:150] + "AGG" + ref[153:]
    hit = locate_guide(ref, guide)
    swap = {"A": "C", "C": "G", "G": "T", "T": "A"}
    hdr_seq = list(ref)
    hdr_seq[hit.cut_index + 2] = swap[ref[hit.cut_index + 2]]  # intended SNV
    hdr_seq[151] = "C"                                           # PAM-blocking G>C
    hdr_seq = "".join(hdr_seq)
    donor = hdr_seq[hit.cut_index - 50 : hit.cut_index + 50]
    return ref, hit, donor


def test_design_sense_donor():
    ref, hit, donor = _setup()
    d = design_hdr(ref, donor)
    assert d.donor_orientation == "sense"
    assert d.net_length_change == 0
    assert [e["reference_index"] for e in d.intended_edits] == [hit.cut_index + 2, 151]
    assert d.left_arm_length >= 15 and d.right_arm_length >= 15


def test_design_antisense_donor_gives_same_edits():
    ref, _, donor = _setup()
    assert design_hdr(ref, reverse_complement(donor)).intended_edits == design_hdr(ref, donor).intended_edits
    assert design_hdr(ref, reverse_complement(donor)).donor_orientation == "antisense"


def test_design_insertion_donor():
    ref, hit, _ = _setup()
    knock_in = ref[: hit.cut_index] + "GAATTC" + ref[hit.cut_index :]
    d = design_hdr(ref, knock_in[hit.cut_index - 40 : hit.cut_index + 46])
    assert d.net_length_change == 6
    assert len(d.hdr_sequence) == len(ref) + 6


def test_design_deletion_inside_repeat():
    ref, hit, _ = _setup()
    c = hit.cut_index
    ref = ref[:c] + "GGAAGG" + ref[c + 6 :]
    deleted = ref[: c + 2] + ref[c + 5 :]  # GGAAGG -> GGG: the arms overlap on the donor
    d = design_hdr(ref, deleted[c - 40 : c + 40])
    assert d.net_length_change == -3
    assert d.hdr_sequence == deleted


def test_design_rejects_identical_donor():
    ref, _, _ = _setup()
    with pytest.raises(DonorDesignError, match="no edit"):
        design_hdr(ref, ref[100:180])


def test_design_rejects_unrelated_donor():
    ref, _, _ = _setup()
    with pytest.raises(DonorDesignError, match="homology"):
        design_hdr(ref, "ACGT" * 20)


def test_quantify_mixture():
    ref, hit, donor = _setup()
    d = design_hdr(ref, donor)
    del1 = ref[: hit.cut_index] + ref[hit.cut_index + 1 :] + "A"
    edited = render_mixture({ref: 0.4, d.hdr_sequence: 0.35, del1: 0.25}, "HDR")
    res = quantify_hdr(edited, render_mixture({ref: 1.0}, "WT", seed=11), d, hit.cut_index)
    assert res.hdr_fraction == pytest.approx(0.35, abs=0.05)
    assert res.wt_fraction == pytest.approx(0.40, abs=0.05)
    assert res.indel_efficiencies["-1"] == pytest.approx(0.25, abs=0.05)
    assert res.r_squared > 0.9


def test_quantify_pure_wt_has_low_hdr():
    ref, hit, donor = _setup()
    d = design_hdr(ref, donor)
    res = quantify_hdr(render_mixture({ref: 1.0}, "W", seed=3), render_mixture({ref: 1.0}, "WT", seed=11), d, hit.cut_index)
    assert res.hdr_fraction < 0.08
