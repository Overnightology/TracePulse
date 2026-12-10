"""The ELANE panel must stay tied to the reference sequence it claims to describe."""

from pathlib import Path

import pytest

from tracepulse_dsp.abi_parser import parse_abi
from tracepulse_dsp.abif_writer import write_abif
from tracepulse_dsp.elane_panel import (
    ABE_TARGET_A6,
    ABE_TARGET_A8,
    CBE_TARGET_C,
    EXCISION_FIRST,
    EXCISION_LAST,
    G214R_POSITION,
    TATA_FIRST,
    TATA_LAST,
    Locus,
    build_modules,
    build_read,
    build_trace,
    load_reference,
    reverse_complement,
    verify_panel,
)


@pytest.fixture(scope="module")
def locus() -> Locus:
    return Locus(load_reference())


@pytest.fixture(scope="module")
def modules():
    return build_modules()


def test_guides_and_targets_match_the_reference(locus, modules):
    verify_panel(locus, modules)


def test_every_sample_has_frequencies_that_sum_to_one(modules):
    for module in modules:
        for sample in module.samples:
            total = sum(allele.frequency for allele in sample.alleles)
            assert total == pytest.approx(1.0), sample.sample_id


def test_wild_type_read_is_the_reference_sequence(locus, modules):
    module = modules[0]
    wild_type = module.samples[0]
    read = build_read(locus, module, wild_type.alleles[0])
    assert read == locus.slice(module.read_start, module.read_start + module.read_length - 1)


def test_reverse_read_is_the_reverse_complement(locus, modules):
    module = modules[0]
    forward = next(s for s in module.samples if s.sample_id == "M1_01_WT_control")
    reverse = next(s for s in module.samples if s.sample_id == "M1_09_WT_control_reverse")
    forward_trace = build_trace(locus, module, forward)
    reverse_trace = build_trace(locus, module, reverse)
    assert reverse_trace.base_calls == reverse_complement(forward_trace.base_calls)


def test_heterozygous_knock_in_reads_as_a_mixed_base(locus, modules):
    module = next(m for m in modules if m.key == "M5_hdr_G214R")
    sample = next(s for s in module.samples if s.sample_id == "M5_03_heterozygous_knockin")
    trace = build_trace(locus, module, sample)
    index = G214R_POSITION - module.read_start
    assert trace.base_calls[index] == "R"  # A and G together
    assert trace.phred_scores[index] < 20


def test_base_editing_peak_heights_track_the_allele_frequency(locus, modules):
    module = next(m for m in modules if m.key == "M3_cbe_exon4_stop")
    index = CBE_TARGET_C - module.read_start
    fractions = {}
    for sample_id in ("M3_01_WT_control", "M3_04_edited_50pct", "M3_02_edited_100pct"):
        sample = next(s for s in module.samples if s.sample_id == sample_id)
        trace = build_trace(locus, module, sample)
        peak = trace.peak_locations[index]
        c_signal = trace.channels["C"][peak]
        t_signal = trace.channels["T"][peak]
        fractions[sample_id] = t_signal / (c_signal + t_signal)
    assert fractions["M3_01_WT_control"] < 0.1
    assert 0.4 < fractions["M3_04_edited_50pct"] < 0.6
    assert fractions["M3_02_edited_100pct"] > 0.9


def test_trace_survives_a_round_trip_through_an_ab1_file(locus, modules, tmp_path: Path):
    module = modules[0]
    trace = build_trace(locus, module, module.samples[1])
    written = parse_abi(write_abif(trace, tmp_path / "round_trip.ab1"))
    assert written.base_calls == trace.base_calls
    assert written.phred_scores == trace.phred_scores
    assert written.peak_locations == trace.peak_locations
    assert all(written.channels[base] == trace.channels[base] for base in "ACGT")


def test_promoter_excision_joins_the_two_cuts(locus, modules):
    module = next(m for m in modules if m.key == "M2_excision_promoter")
    wild_type, excised = module.samples[0], module.samples[1]
    reference_read = build_read(locus, module, wild_type.alleles[0])
    excised_read = build_read(locus, module, excised.alleles[0])
    removed = EXCISION_LAST - EXCISION_FIRST + 1
    assert removed == 42
    junction = EXCISION_FIRST - module.read_start
    assert excised_read[:junction] == reference_read[:junction]
    assert locus.slice(TATA_FIRST, TATA_LAST) not in excised_read
    assert locus.slice(TATA_FIRST, TATA_LAST) in reference_read


def test_tata_adenines_read_as_converted_when_fully_edited(locus, modules):
    module = next(m for m in modules if m.key == "M4_abe_tata_box")
    sample = next(s for s in module.samples if s.sample_id == "M4_02_all_three_converted")
    trace = build_trace(locus, module, sample)
    start = TATA_FIRST - module.read_start
    assert trace.base_calls[start : start + 6] == "TGTGGG"


def test_partial_tata_editing_reads_as_mixed_bases(locus, modules):
    module = next(m for m in modules if m.key == "M4_abe_tata_box")
    sample = next(s for s in module.samples if s.sample_id == "M4_04_mixed_products_mid")
    trace = build_trace(locus, module, sample)
    for position in (ABE_TARGET_A6, ABE_TARGET_A8):
        assert trace.base_calls[position - module.read_start] == "R"  # A and G together
