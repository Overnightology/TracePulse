import numpy as np
import pytest

from tracepulse_dsp.alignment import reverse_complement
from tracepulse_dsp.primers import PrimerDesignError, design_rescue_primers


def _ref(n=650, seed=4):
    return "".join(np.random.default_rng(seed).choice(list("ACGT"), n))


def test_pairs_span_the_cut_with_room_on_both_sides():
    ref, cut = _ref(), 300
    pairs = design_rescue_primers(ref, cut)
    assert 1 <= len(pairs) <= 3
    for p in pairs:
        f, r = p.forward, p.reverse
        assert ref[f.start:f.start + f.length] == f.sequence
        assert reverse_complement(ref[r.start:r.start + r.length]) == r.sequence
        assert f.start + f.length <= cut - 80 and r.start >= cut + 80
        assert p.product_size == r.start + r.length - f.start
        assert p.cut_distance_forward == cut - (f.start + f.length)
        assert p.cut_distance_reverse == r.start - cut
        assert 57 <= f.tm <= 63 and 57 <= r.tm <= 63


def test_short_reads_are_rejected():
    with pytest.raises(PrimerDesignError, match="too little sequence"):
        design_rescue_primers(_ref(200), 100)


def test_unprimable_sequence_is_reported():
    with pytest.raises(PrimerDesignError, match="no primer pair"):
        design_rescue_primers("AT" * 325, 300)


def test_ambiguous_base_calls_are_accepted():
    ref = list(_ref())
    ref[150] = "K"
    ref[450] = "Y"
    pairs = design_rescue_primers("".join(ref), 300)
    assert all("K" not in p.forward.sequence + p.reverse.sequence for p in pairs)


def test_cut_near_the_read_start_uses_a_shorter_distance():
    pairs = design_rescue_primers(_ref(), 110)
    assert all(45 <= p.cut_distance_forward < 80 for p in pairs)
