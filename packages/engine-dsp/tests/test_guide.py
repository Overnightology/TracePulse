import pytest

from tests.test_abi_parser import find_fixture_path
from tracepulse_dsp.abi_parser import parse_abi
from tracepulse_dsp.alignment import reverse_complement
from tracepulse_dsp.guide import GuideNotFoundError, locate_guide, normalize_guide

PROTO = "GACTTCAGCTAGCATCGATC"
ELANE_GUIDE = "CTGCGCGGAGGCCACTTCTG"


def test_forward_strand_hit():
    seq = "A" * 30 + PROTO + "TGG" + "A" * 30
    hit = locate_guide(seq, PROTO)
    assert (hit.strand, hit.protospacer_start, hit.protospacer_end, hit.pam_start) == ("+", 30, 50, 50)
    assert hit.cut_index == 47


def test_reverse_strand_hit():
    seq = "T" * 30 + "CCA" + reverse_complement(PROTO) + "T" * 30
    hit = locate_guide(seq, PROTO)
    assert (hit.strand, hit.protospacer_start, hit.protospacer_end, hit.pam_start) == ("-", 33, 53, 30)
    assert hit.cut_index == 36


def test_guide_on_the_forward_read():
    wt = parse_abi(find_fixture_path("elane/M1_knockout_exon2/M1_01_WT_control.ab1"))
    hit = locate_guide(wt.base_calls, ELANE_GUIDE)
    assert hit.strand == "+"
    assert hit.cut_index == 170


def test_same_guide_on_the_reverse_read():
    """The reverse read of the same locus carries the guide on its minus strand."""
    rev = parse_abi(find_fixture_path("elane/M1_knockout_exon2/M1_09_WT_control_reverse.ab1"))
    hit = locate_guide(rev.base_calls, ELANE_GUIDE)
    assert hit.strand == "-"
    assert hit.cut_index == 310


def test_guide_with_pam_is_stripped():
    wt = parse_abi(find_fixture_path("elane/M1_knockout_exon2/M1_01_WT_control.ab1"))
    hit = locate_guide(wt.base_calls, ELANE_GUIDE + "CGG")
    assert hit.pam_stripped is True
    assert hit.guide == ELANE_GUIDE
    assert hit.cut_index == 170


def test_lowercase_rna_guide():
    seq = "A" * 30 + PROTO + "TGG" + "A" * 30
    hit = locate_guide(seq, PROTO.lower().replace("t", "u"))
    assert hit.cut_index == 47


def test_guide_not_found():
    with pytest.raises(GuideNotFoundError, match="not found"):
        locate_guide("A" * 100, PROTO)


def test_guide_without_pam_is_not_found():
    with pytest.raises(GuideNotFoundError):
        locate_guide("A" * 30 + PROTO + "TTA" + "A" * 30, PROTO)


def test_normalize_rejects_bad_input():
    with pytest.raises(ValueError, match="A, C, G, T"):
        normalize_guide("ACGTXACGTACGTACGTACG")
    with pytest.raises(ValueError, match="17"):
        normalize_guide("ACGTACGT")
