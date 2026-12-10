import numpy as np
import pytest

from tracepulse_dsp.alignment import reverse_complement
from tracepulse_dsp.base_editing import quantify_base_editing
from tracepulse_dsp.guide import locate_guide
from tracepulse_dsp.synthetic import render_mixture

GUIDE = "GATCCTCACGCTAGCTTAGA"  # C at protospacer positions 4, 5, 7, 9, 11, 15


def _reference() -> str:
    rng = np.random.default_rng(3)
    ref = "".join(rng.choice(list("ACGT"), 300))
    return ref[:120] + GUIDE + "TGG" + ref[143:]


def _mutate(seq: str, start: int, positions, src="C", dst="T") -> str:
    s = list(seq)
    for p in positions:
        assert s[start + p - 1] == src
        s[start + p - 1] = dst
    return "".join(s)


def _conversions(result):
    return {p.protospacer_position: p.converted_fraction for p in result.positions if p.is_source_base}


def test_cbe_forward_strand():
    ref = _reference()
    hit = locate_guide(ref, GUIDE)
    mix = {ref: 0.4, _mutate(ref, 120, [5]): 0.3, _mutate(ref, 120, [5, 7]): 0.3}
    res = quantify_base_editing(render_mixture(mix, "BE"), render_mixture({ref: 1.0}, "WT", seed=11), hit, 0)
    conv = _conversions(res)
    assert conv[5] == pytest.approx(0.6, abs=0.06)
    assert conv[7] == pytest.approx(0.3, abs=0.06)
    assert conv[9] < 0.05 and conv[15] < 0.05
    assert res.target_conversion == pytest.approx(0.6, abs=0.06)
    assert res.bystander_max < 0.05


def test_cbe_reverse_strand():
    ref = _reference()
    mix = {ref: 0.4, _mutate(ref, 120, [5]): 0.3, _mutate(ref, 120, [5, 7]): 0.3}
    ref_rc = reverse_complement(ref)
    hit = locate_guide(ref_rc, GUIDE)
    assert hit.strand == "-"
    edited = render_mixture({reverse_complement(s): w for s, w in mix.items()}, "BErc")
    res = quantify_base_editing(edited, render_mixture({ref_rc: 1.0}, "WTrc", seed=11), hit, 0)
    conv = _conversions(res)
    assert conv[5] == pytest.approx(0.6, abs=0.06)
    assert conv[7] == pytest.approx(0.3, abs=0.06)


def test_bystander_outside_window():
    ref = _reference()
    hit = locate_guide(ref, GUIDE)
    mix = {ref: 0.7, _mutate(ref, 120, [15]): 0.3}
    res = quantify_base_editing(render_mixture(mix, "BY"), render_mixture({ref: 1.0}, "WT", seed=11), hit, 0)
    assert res.bystander_max == pytest.approx(0.3, abs=0.06)
    assert res.target_conversion < 0.05


def test_abe_reads_a_to_g():
    ref = _reference()
    hit = locate_guide(ref, GUIDE)
    a_positions = [i + 1 for i, b in enumerate(GUIDE) if b == "A" and 4 <= i + 1 <= 8]
    assert a_positions  # GUIDE has an A inside the default window
    mix = {ref: 0.5, _mutate(ref, 120, a_positions[:1], src="A", dst="G"): 0.5}
    res = quantify_base_editing(render_mixture(mix, "ABE"), render_mixture({ref: 1.0}, "WT", seed=11), hit, 0, editor="ABE")
    assert res.target_conversion == pytest.approx(0.5, abs=0.06)


def test_rejects_unknown_editor():
    ref = _reference()
    hit = locate_guide(ref, GUIDE)
    wt = render_mixture({ref: 1.0}, "WT")
    with pytest.raises(ValueError, match="CBE or ABE"):
        quantify_base_editing(wt, wt, hit, 0, editor="XBE")
