import numpy as np
import pytest

from tracepulse_dsp.alignment import reverse_complement
from tracepulse_dsp.guide import locate_guide
from tracepulse_dsp.hdr import quantify_hdr
from tracepulse_dsp.prime_editing import PegDesignError, design_prime_edit
from tracepulse_dsp.synthetic import render_mixture

SWAP = {"A": "C", "C": "G", "G": "T", "T": "A"}


def _setup(edit=None, pbs=13, rtt=15):
    """Reference with a + strand guide and a pegRNA extension (5'-RTT-PBS-3') encoding `edit`."""
    rng = np.random.default_rng(7)
    ref = "".join(rng.choice(list("ACGT"), 320))
    guide = ref[130:150]
    ref = ref[:150] + "AGG" + ref[153:]
    hit = locate_guide(ref, guide)
    nick = hit.cut_index
    edited = edit(ref, nick) if edit else ref[:nick + 3] + SWAP[ref[nick + 3]] + ref[nick + 4:]
    extension = reverse_complement(edited[nick:nick + rtt]) + reverse_complement(ref[nick - pbs:nick])
    return ref, guide, hit, edited, extension


def test_substitution_edit():
    ref, _, hit, edited, ext = _setup()
    d = design_prime_edit(ref, hit, ext)
    assert d.pbs_length == 13
    assert d.edit.net_length_change == 0
    assert [e["reference_index"] for e in d.edit.intended_edits] == [hit.cut_index + 3]
    assert d.edit.hdr_sequence == edited


def test_deletion_edit():
    ref, _, hit, edited, ext = _setup(edit=lambda r, n: r[:n + 2] + r[n + 5:])
    d = design_prime_edit(ref, hit, ext)
    assert d.edit.net_length_change == -3
    assert d.edit.hdr_sequence == edited


def test_insertion_edit_accepts_rna():
    ref, _, hit, edited, ext = _setup(edit=lambda r, n: r[:n + 1] + "GAATTC" + r[n + 1:], rtt=20)
    d = design_prime_edit(ref, hit, ext.replace("T", "U").lower())
    assert d.edit.net_length_change == 6
    assert d.edit.hdr_sequence == edited


def test_minus_strand_guide_mirrors_plus_strand():
    ref, guide, hit, edited, ext = _setup()
    rc_ref = reverse_complement(ref)
    rc_hit = locate_guide(rc_ref, guide)
    assert rc_hit.strand == "-"
    d = design_prime_edit(rc_ref, rc_hit, ext)
    assert d.edit.hdr_sequence == reverse_complement(edited)


def test_rejects_pbs_that_does_not_pair_at_the_nick():
    ref, _, hit, _, ext = _setup()
    with pytest.raises(PegDesignError, match="primer binding site"):
        design_prime_edit(ref, hit, ext[:-13] + "ACGTACGTACGTA")


def test_rejects_extension_without_edit():
    ref, _, hit, _, _ = _setup()
    n = hit.cut_index
    silent = reverse_complement(ref[n:n + 15]) + reverse_complement(ref[n - 13:n])
    with pytest.raises(PegDesignError, match="no change"):
        design_prime_edit(ref, hit, silent)


def test_rejects_non_nucleotides():
    ref, _, hit, _, _ = _setup()
    with pytest.raises(PegDesignError, match="only contain"):
        design_prime_edit(ref, hit, "ACGTNNACGTACGTACGT")


def test_quantifies_prime_edit_mixture():
    ref, _, hit, edited, ext = _setup()
    d = design_prime_edit(ref, hit, ext)
    del2 = ref[:hit.cut_index] + ref[hit.cut_index + 2:] + "AA"
    sample = render_mixture({ref: 0.45, edited: 0.4, del2: 0.15}, "PE")
    res = quantify_hdr(sample, render_mixture({ref: 1.0}, "WT", seed=11), d.edit, hit.cut_index)
    assert res.hdr_fraction == pytest.approx(0.40, abs=0.05)
    assert res.wt_fraction == pytest.approx(0.45, abs=0.05)
    assert res.indel_efficiencies["-2"] == pytest.approx(0.15, abs=0.05)
