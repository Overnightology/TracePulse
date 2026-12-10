from types import SimpleNamespace

from tracepulse_dsp.alleles import knockout_score, reconstruct_alleles
from tracepulse_dsp.deconvolution import allele_source_index

REF = "ACGTACGTAC"  # cut_index 5 -> cut between REF[4] and REF[5]


def test_allele_source_index_is_reference_upstream_of_cut():
    assert allele_source_index(10, -2, 50) == 10
    assert allele_source_index(60, -2, 50) == 62
    assert allele_source_index(60, 3, 50) == 57


def test_rows_for_wt_deletion_insertion():
    rows = reconstruct_alleles(REF, 5, {"0": 0.2, "-2": 0.5, "+1": 0.3}, flank=3)
    assert [r.label for r in rows] == ["-2", "+1", "WT"]
    dele, ins, wt = rows
    assert (dele.aligned_sequence, dele.reference_sequence, dele.n_deleted) == ("GTA--T", "GTACGT", 2)
    # +1 is modelled as duplication of the base 5' of the cut (REF[4] = 'A')
    assert (ins.aligned_sequence, ins.reference_sequence, ins.n_inserted) == ("GTAACGT", "GTA-CGT", 1)
    assert (wt.aligned_sequence, wt.reference_sequence, wt.category) == ("GTACGT", "GTACGT", "WT")
    assert {r.window_start for r in rows} == {2}


def test_multi_base_insertion_uses_n():
    rows = reconstruct_alleles(REF, 5, {"+3": 1.0}, flank=3)
    assert rows[0].aligned_sequence == "GTANNNCGT"
    assert rows[0].reference_sequence == "GTA---CGT"


def test_rare_alleles_are_grouped_as_other():
    rows = reconstruct_alleles(REF, 5, {"0": 0.95, "-1": 0.03, "+2": 0.005, "-4": 0.004}, flank=3)
    labels = [r.label for r in rows]
    assert labels == ["WT", "-1", "Other"]
    assert abs(rows[-1].frequency - 0.009) < 1e-9


def test_hdr_row_substitution():
    ref = "AAAACCCCGGGGTTTT"
    design = SimpleNamespace(ref_start=9, ref_end=10, insert="T")
    rows = reconstruct_alleles(ref, 8, {"0": 0.6}, flank=4, hdr=(design, 0.4))
    hdr = next(r for r in rows if r.category == "HDR")
    assert hdr.reference_sequence == "CCCCGGGG"
    assert hdr.aligned_sequence == "CCCCGTGG"
    assert hdr.n_mutated == 1 and hdr.frequency == 0.4


def test_hdr_row_insertion():
    ref = "AAAACCCCGGGGTTTT"
    design = SimpleNamespace(ref_start=8, ref_end=8, insert="TT")
    rows = reconstruct_alleles(ref, 8, {"0": 0.5}, flank=4, hdr=(design, 0.5))
    hdr = next(r for r in rows if r.category == "HDR")
    assert hdr.reference_sequence == "CCCC--GGGG"
    assert hdr.aligned_sequence == "CCCCTTGGGG"
    assert hdr.n_inserted == 2


def test_knockout_score_counts_frameshifts_and_large_indels():
    assert knockout_score({"0": 0.2, "-1": 0.5, "-3": 0.1, "-21": 0.2}) == 0.7
    assert knockout_score({}) == 0.0


def test_excision_row_is_clipped_to_the_shared_window():
    ref = "ACGT" * 60
    rows = reconstruct_alleles(ref, 100, {"0": 0.4, "-80": 0.6})
    assert {len(r.reference_sequence) for r in rows} == {40}
    excision = next(r for r in rows if r.label == "-80")
    assert excision.aligned_sequence == ref[80:100] + "-" * 20
    assert excision.n_deleted == 80
