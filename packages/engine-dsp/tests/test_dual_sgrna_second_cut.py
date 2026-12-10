"""A paired-guide read must report indels at the second cut, not fold them into wild type.

Between the two cuts an allele edited only at the second cut still reads as
wild type, so a fit anchored on the first cut alone cannot see it. These tests use
the ELANE promoter pair from the benchmark panel, where the allele composition is
known by construction.
"""

from pathlib import Path

import pytest

from tracepulse_dsp.abi_parser import parse_abi
from tracepulse_dsp.deconvolution import deconvolve_dual_sgrna
from tracepulse_dsp.guide import locate_guide

PANEL = Path(__file__).resolve().parents[3] / "tests" / "fixtures" / "elane" / "M2_excision_promoter"
GUIDE_5P = "GAGGCCGTTGCATTGCCCCA"
GUIDE_3P = "GGGCTATAAGAGGAGCCGGG"


@pytest.fixture(scope="module")
def reference():
    return parse_abi(PANEL / "M2_01_WT_control.ab1")


@pytest.fixture(scope="module")
def cuts(reference):
    first = locate_guide(reference.base_calls, GUIDE_5P, "NGG")
    second = locate_guide(reference.base_calls, GUIDE_3P, "NGG")
    return first.cut_index, second.cut_index


def decompose(reference, cuts, file_name: str):
    edited = parse_abi(PANEL / file_name)
    cut1, cut2 = cuts
    return deconvolve_dual_sgrna(
        edited, reference, cleavage1_ed=cut1, cleavage1_wt=cut1, cleavage2_wt=cut2
    )


def test_indel_at_the_second_cut_is_reported_by_its_own_length(reference, cuts):
    # 45 percent 4 bp deletion at the 3' cut, 30 percent 1 bp deletion at the 5' cut,
    # 25 percent unedited, and no excision.
    result = decompose(reference, cuts, "M2_05_single_cut_indels_only.ab1")
    efficiencies = result.predicted_indel_efficiencies
    assert efficiencies.get("-4", 0.0) == pytest.approx(0.45, abs=0.10)
    assert efficiencies.get("-1", 0.0) == pytest.approx(0.30, abs=0.10)
    assert efficiencies.get("0", 0.0) == pytest.approx(0.25, abs=0.10)


def test_the_second_cut_indel_is_attributed_to_the_second_cut(reference, cuts):
    result = decompose(reference, cuts, "M2_05_single_cut_indels_only.ab1")
    per_cut = result.per_cut_efficiencies
    assert per_cut is not None
    assert per_cut["second_cut"].get("-4", 0.0) == pytest.approx(0.45, abs=0.10)
    assert per_cut["first_cut"].get("-1", 0.0) == pytest.approx(0.30, abs=0.10)
    assert per_cut["first_cut"].get("-4", 0.0) < 0.10
    assert per_cut["second_cut"].get("-1", 0.0) < 0.10


def test_excision_is_still_recovered(reference, cuts):
    homozygous = decompose(reference, cuts, "M2_02_homozygous_excision.ab1")
    assert homozygous.predicted_indel_efficiencies.get("-42", 0.0) > 0.85
    heterozygous = decompose(reference, cuts, "M2_03_heterozygous_excision.ab1")
    assert heterozygous.predicted_indel_efficiencies.get("-42", 0.0) == pytest.approx(0.5, abs=0.10)
    assert heterozygous.predicted_indel_efficiencies.get("0", 0.0) == pytest.approx(0.5, abs=0.10)


def test_excision_mixed_with_a_first_cut_indel(reference, cuts):
    # 40 percent excision, 35 percent 1 bp deletion at the 5' cut, 25 percent unedited.
    result = decompose(reference, cuts, "M2_04_excision_plus_indel.ab1")
    efficiencies = result.predicted_indel_efficiencies
    assert efficiencies.get("-42", 0.0) == pytest.approx(0.40, abs=0.10)
    assert efficiencies.get("-1", 0.0) == pytest.approx(0.35, abs=0.10)
    assert efficiencies.get("0", 0.0) == pytest.approx(0.25, abs=0.10)


def test_an_unedited_read_stays_unedited(reference, cuts):
    result = decompose(reference, cuts, "M2_01_WT_control.ab1")
    assert result.predicted_indel_efficiencies.get("0", 0.0) > 0.85
    assert result.r_squared > 0.85
