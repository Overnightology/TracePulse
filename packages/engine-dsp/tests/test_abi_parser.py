"""Unit tests for ABI .ab1 parser in tracepulse_dsp."""

import io
from pathlib import Path
import pytest
from Bio import SeqIO

from tracepulse_dsp.abi_parser import parse_abi, read_ab1
from tracepulse_dsp.models import TraceData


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


class TestAbiParser:
    """Test suite for parse_abi / read_ab1."""

    def test_parse_control_wt(self):
        fixture_path = find_fixture_path("elane/M1_knockout_exon2/M1_01_WT_control.ab1")
        trace = parse_abi(fixture_path)

        assert isinstance(trace, TraceData)
        assert trace.sample_id == "M1_01_WT_control"
        assert trace.num_bases == 480
        assert len(trace.phred_scores) == 480
        assert len(trace.peak_locations) == 480
        assert trace.filter_wheel_order == "GATC"

        # Check channel data
        assert set(trace.channels.keys()) == {"A", "C", "G", "T"}
        for ch in ["A", "C", "G", "T"]:
            assert len(trace.channels[ch]) == 5992
            assert all(isinstance(v, int) for v in trace.channels[ch][:10])

        # Verify dynamic mapping against FWO_1
        # FWO_1 is b'GATC' -> DATA9 is G, DATA10 is A, DATA11 is T, DATA12 is C
        assert trace.channel_tag_mapping["G"] == "DATA9"
        assert trace.channel_tag_mapping["A"] == "DATA10"
        assert trace.channel_tag_mapping["T"] == "DATA11"
        assert trace.channel_tag_mapping["C"] == "DATA12"

        # Check first 5 bases and peak locations
        assert trace.base_calls[:10] == "GATCCAGAGG"
        assert trace.peak_locations[:5] == [60, 72, 82, 92, 104]
        assert trace.phred_scores[:5] == [41, 37, 37, 40, 45]

        # Verify metadata
        assert trace.metadata.get("instrument_model") == "3730"
        assert trace.metadata.get("instrument_serial") == "TracePulse-sim"

    def test_parse_edited_read(self):
        fixture_path = find_fixture_path("elane/M1_knockout_exon2/M1_04_compound_het_del1_ins1.ab1")
        trace = read_ab1(fixture_path)

        assert isinstance(trace, TraceData)
        assert trace.sample_id == "M1_04_compound_het_del1_ins1"
        assert trace.num_bases == 480
        assert len(trace.phred_scores) == 480
        assert len(trace.peak_locations) == 480
        assert trace.filter_wheel_order == "GATC"

        # A mixture of alleles leaves ambiguous IUPAC calls through the read
        assert trace.base_calls[:10] == "GATCCAGAGG"
        assert set("MRWSYK") & set(trace.base_calls)

        # Check channels length
        for ch in ["A", "C", "G", "T"]:
            assert len(trace.channels[ch]) == 5978

    def test_fwo1_mapping_direct_biopython_match(self):
        """Verify that parsed channel values match raw SeqIO DATA tags exactly."""
        fixture_path = find_fixture_path("elane/M1_knockout_exon2/M1_01_WT_control.ab1")
        bio_rec = SeqIO.read(str(fixture_path), "abi")
        raw = bio_rec.annotations["abif_raw"]

        trace = parse_abi(fixture_path)

        # In FWO_1='GATC':
        # G -> DATA9, A -> DATA10, T -> DATA11, C -> DATA12
        assert list(trace.channels["G"]) == list(raw["DATA9"])
        assert list(trace.channels["A"]) == list(raw["DATA10"])
        assert list(trace.channels["T"]) == list(raw["DATA11"])
        assert list(trace.channels["C"]) == list(raw["DATA12"])

    def test_parse_from_pathlib(self):
        fixture_path = Path(find_fixture_path("elane/M1_knockout_exon2/M1_01_WT_control.ab1"))
        trace = parse_abi(fixture_path)
        assert trace.num_bases == 480

    def test_parse_from_binary_stream(self):
        fixture_path = find_fixture_path("elane/M1_knockout_exon2/M1_01_WT_control.ab1")
        with open(fixture_path, "rb") as fh:
            trace = parse_abi(fh)
        assert trace.num_bases == 480
        assert trace.sample_id == "M1_01_WT_control"

    def test_parse_from_bytes(self):
        fixture_path = find_fixture_path("elane/M1_knockout_exon2/M1_01_WT_control.ab1")
        with open(fixture_path, "rb") as fh:
            raw_bytes = fh.read()
        trace = parse_abi(raw_bytes)
        assert trace.num_bases == 480

    def test_sample_id_override(self):
        fixture_path = find_fixture_path("elane/M1_knockout_exon2/M1_01_WT_control.ab1")
        trace = parse_abi(fixture_path, sample_id="MY_CUSTOM_SAMPLE_001")
        assert trace.sample_id == "MY_CUSTOM_SAMPLE_001"

    def test_file_not_found(self):
        with pytest.raises(FileNotFoundError):
            parse_abi("non_existent_file_path_12345.ab1")

    def test_trace_data_serialization(self):
        fixture_path = find_fixture_path("elane/M1_knockout_exon2/M1_01_WT_control.ab1")
        trace = parse_abi(fixture_path)

        # Test to_dict
        d = trace.to_dict()
        assert isinstance(d, dict)
        assert d["sample_id"] == trace.sample_id
        assert d["base_calls"] == trace.base_calls
        assert len(d["phred_scores"]) == trace.num_bases
        assert len(d["channels"]["A"]) == 5992

        # Test to_json & from_json
        json_str = trace.to_json()
        assert isinstance(json_str, str)
        restored = TraceData.from_json(json_str)

        assert restored.sample_id == trace.sample_id
        assert restored.base_calls == trace.base_calls
        assert restored.phred_scores == trace.phred_scores
        assert restored.peak_locations == trace.peak_locations
        assert restored.channels["A"] == trace.channels["A"]
        assert restored.filter_wheel_order == trace.filter_wheel_order


class TestFixtureMetrics:
    """End-to-end metric checks on the example panel's knockout reads."""

    def test_control_wt_metrics(self):
        trace = parse_abi(find_fixture_path("elane/M1_knockout_exon2/M1_01_WT_control.ab1"))
        metrics = trace.compute_metrics()
        assert metrics.mean_phred_score > 40.0
        assert metrics.signal_to_noise_ratio > 15.0
        assert metrics.peak_spacing_stdev < 3.0
        assert metrics.uncalled_secondary_peaks_ratio < 0.15

        state = metrics.to_trace_metric_state()
        assert state["sample_id"] == trace.sample_id
        for key in (
            "mean_phred_score",
            "min_phred_in_window",
            "signal_to_noise_ratio",
            "peak_spacing_stdev",
            "uncalled_secondary_peaks_ratio",
        ):
            assert key in state

    def test_edited_metrics(self):
        trace = parse_abi(find_fixture_path("elane/M1_knockout_exon2/M1_04_compound_het_del1_ins1.ab1"))
        assert set("MRWSYK") & set(trace.base_calls)
        metrics = trace.compute_metrics()
        assert metrics.mean_phred_score < 32.0
        assert metrics.uncalled_secondary_peaks_ratio > 0.3

    def test_deconvolution_pipeline(self):
        wt = parse_abi(find_fixture_path("elane/M1_knockout_exon2/M1_01_WT_control.ab1"))
        ed = parse_abi(find_fixture_path("elane/M1_knockout_exon2/M1_04_compound_het_del1_ins1.ab1"))
        metrics = ed.compute_metrics(wt_reference=wt)
        assert metrics.deconvolution_r_squared >= 0.85
        assert "+1" in metrics.predicted_indel_efficiencies
        assert "-1" in metrics.predicted_indel_efficiencies
        assert metrics.predicted_indel_efficiencies["+1"] > 0.15

        state = metrics.to_trace_metric_state()
        assert state["deconvolution_r_squared"] >= 0.85
        assert len(state["predicted_indel_efficiencies"]) > 0


class TestRawChannels:
    """DATA1-4 hold raw signal; DATA9-12 hold the analyzed signal that PLOC indexes."""

    def test_raw_and_analyzed_channels(self):
        fixture_path = find_fixture_path("elane/M1_knockout_exon2/M1_01_WT_control.ab1")
        raw = SeqIO.read(str(fixture_path), "abi").annotations["abif_raw"]
        trace = parse_abi(fixture_path)

        assert trace.raw_channels is not None
        assert len(trace.channels["A"]) == len(raw["DATA9"])
        # FWO_1 = GATC: G -> DATA1, A -> DATA2, T -> DATA3, C -> DATA4
        assert list(trace.raw_channels["G"]) == list(raw["DATA1"])
        assert list(trace.raw_channels["C"]) == list(raw["DATA4"])

    def test_from_dict_accepts_legacy_processed_channels_key(self):
        trace = parse_abi(find_fixture_path("elane/M1_knockout_exon2/M1_01_WT_control.ab1"))
        data = trace.to_dict()
        data["processed_channels"] = data.pop("raw_channels")
        restored = TraceData.from_dict(data)
        assert restored.raw_channels == trace.raw_channels
