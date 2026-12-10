import json
import shutil
import subprocess
import sys
from pathlib import Path

import numpy as np
import pytest

from tests.test_abi_parser import find_fixture_path
from tracepulse_dsp.abi_parser import parse_abi
from tracepulse_dsp.alignment import is_reverse_orientation, reverse_complement
from tracepulse_dsp.analysis import AnalysisError, AnalysisRequest, analyze_sample, pair_key, run_analysis
from tracepulse_dsp.guide import locate_guide
from tracepulse_dsp.models import TraceData
from tracepulse_dsp.synthetic import render_mixture

GUIDE = "CTGCGCGGAGGCCACTTCTG"


def _request(tmp_path: Path, **overrides) -> AnalysisRequest:
    data = {
        "reference_path": str(find_fixture_path("elane/M1_knockout_exon2/M1_01_WT_control.ab1")),
        "samples": [{"sample_id": "s1", "path": str(find_fixture_path("elane/M1_knockout_exon2/M1_04_compound_het_del1_ins1.ab1")), "file_name": "elane/M1_knockout_exon2/M1_04_compound_het_del1_ins1.ab1", "well": "A1"}],
        "guide": GUIDE,
        "pam": "NGG",
        "mode": "KNOCKOUT",
        "base_editor": None,
        "donor_sequence": None,
    }
    data.update(overrides)
    return AnalysisRequest.from_dict(data)


def test_knockout_analysis_writes_core_and_traces(tmp_path):
    core = run_analysis(_request(tmp_path), tmp_path)
    assert (tmp_path / "core.json").exists()
    assert core["guide_hit"]["cut_index"] == 170
    s = core["samples"][0]
    assert s["error"] is None
    assert s["metric_state"]["editing_mode"] == "KNOCKOUT"
    assert s["metric_state"]["mean_phred_score"] >= 35.0
    assert s["knockout_score"] > 0.6
    assert s["alleles"] and s["alleles"][0]["label"] in {"-1", "+1"}
    assert (tmp_path / s["trace_file"]).exists()
    assert (tmp_path / core["reference"]["trace_file"]).exists()
    trace = json.loads((tmp_path / s["trace_file"]).read_text())
    assert set(trace["channels"]) == {"A", "C", "G", "T"}


def test_base_editing_mode_fills_mode_fields(tmp_path):
    req = _request(tmp_path, mode="BASE_EDITING", base_editor={"type": "CBE", "window_start": 4, "window_end": 8})
    s = run_analysis(req, tmp_path)["samples"][0]
    assert s["base_editing"]["editor"] == "CBE"
    assert len(s["base_editing"]["positions"]) == 20
    assert s["metric_state"]["base_edit_target_conversion"] is not None


def _pegrna_extension() -> str:
    ref = parse_abi(find_fixture_path("elane/M1_knockout_exon2/M1_01_WT_control.ab1")).base_calls
    hit = locate_guide(ref, GUIDE)
    ps = ref if hit.strand == "+" else reverse_complement(ref)
    nick = hit.cut_index if hit.strand == "+" else len(ref) - hit.cut_index
    swap = {"A": "C", "C": "G", "G": "T", "T": "A"}
    flap = ps[nick:nick + 2] + swap[ps[nick + 2]] + ps[nick + 3:nick + 16]
    return reverse_complement(flap) + reverse_complement(ps[nick - 13:nick])


def test_prime_editing_mode_quantifies_the_pegrna_edit(tmp_path):
    core = run_analysis(_request(tmp_path, mode="PRIME_EDITING", pegrna_extension=_pegrna_extension()), tmp_path)
    assert core["peg_design"]["pbs_length"] == 13
    assert len(core["hdr_design"]["intended_edits"]) == 1
    s = core["samples"][0]
    assert s["error"] is None
    # The sample is a knockout, so almost nothing carries the pegRNA edit
    assert s["metric_state"]["prime_edit_efficiency"] < 0.1
    assert s["metric_state"]["hdr_efficiency"] is None
    assert s["hdr"]["indel_fraction"] > 0.6


def test_prime_editing_needs_a_valid_extension(tmp_path):
    with pytest.raises(AnalysisError) as exc:
        run_analysis(_request(tmp_path, mode="PRIME_EDITING"), tmp_path)
    assert exc.value.code == "PEGRNA_INVALID"
    with pytest.raises(AnalysisError) as exc:
        run_analysis(_request(tmp_path, mode="PRIME_EDITING", pegrna_extension="ACGTACGTACGTACGTACGTACGT"), tmp_path)
    assert exc.value.code == "PEGRNA_INVALID"


def test_bad_guide_raises_analysis_error(tmp_path):
    with pytest.raises(AnalysisError) as exc:
        run_analysis(_request(tmp_path, guide="ACGTACGTACGTACGTACGT"), tmp_path)
    assert exc.value.code == "GUIDE_NOT_FOUND"


def test_unreadable_file_becomes_sample_error(tmp_path):
    bad = tmp_path / "bad.ab1"
    bad.write_bytes(b"not an ab1 file")
    req = _request(tmp_path, samples=[
        {"sample_id": "bad", "path": str(bad), "file_name": "bad.ab1", "well": None},
        {"sample_id": "ok", "path": str(find_fixture_path("elane/M1_knockout_exon2/M1_04_compound_het_del1_ins1.ab1")), "file_name": "elane/M1_knockout_exon2/M1_04_compound_het_del1_ins1.ab1", "well": None},
    ])
    core = run_analysis(req, tmp_path / "out")
    by_id = {s["sample_id"]: s for s in core["samples"]}
    assert by_id["bad"]["error"]["code"] == "UNREADABLE_FILE"
    assert "bad.ab1" in by_id["bad"]["error"]["message"]
    assert by_id["ok"]["error"] is None


def test_is_reverse_orientation():
    wt = parse_abi(find_fixture_path("elane/M1_knockout_exon2/M1_01_WT_control.ab1")).base_calls
    assert is_reverse_orientation(wt, reverse_complement(wt)) is True
    assert is_reverse_orientation(wt, wt) is False


def test_opposite_orientation_sample_is_rejected(tmp_path):
    ref = parse_abi(find_fixture_path("elane/M1_knockout_exon2/M1_01_WT_control.ab1"))
    flipped = TraceData(
        sample_id="flip", base_calls=reverse_complement(ref.base_calls),
        phred_scores=ref.phred_scores[::-1], peak_locations=ref.peak_locations, channels=ref.channels,
    )
    hit = locate_guide(ref.base_calls, GUIDE)
    with pytest.raises(AnalysisError) as exc:
        analyze_sample(ref, flipped, hit, _request(tmp_path), None, "flip", "flip.ab1", None)
    assert exc.value.code == "OPPOSITE_ORIENTATION"


def test_short_edited_read_is_sample_error(tmp_path):
    ref = parse_abi(find_fixture_path("elane/M1_knockout_exon2/M1_01_WT_control.ab1"))
    short = TraceData(
        sample_id="short", base_calls=ref.base_calls[:125], phred_scores=ref.phred_scores[:125],
        peak_locations=ref.peak_locations[:125], channels=ref.channels,
    )
    hit = locate_guide(ref.base_calls, GUIDE)
    with pytest.raises(AnalysisError) as exc:
        analyze_sample(ref, short, hit, _request(tmp_path), None, "short", "short.ab1", None)
    assert exc.value.code == "WINDOW_TOO_SHORT"


def test_cli_analyze_and_guide(tmp_path):
    req_path = tmp_path / "req.json"
    req_path.write_text(json.dumps(_request(tmp_path).to_dict()))
    out = subprocess.run(
        [sys.executable, "-m", "tracepulse_dsp.cli", "analyze", "--request", str(req_path), "--out-dir", str(tmp_path / "o")],
        capture_output=True, text=True, check=True,
    )
    assert json.loads(out.stdout.strip().splitlines()[-1])["status"] == "ok"

    g = subprocess.run(
        [sys.executable, "-m", "tracepulse_dsp.cli", "guide", "--reference", str(find_fixture_path("elane/M1_knockout_exon2/M1_01_WT_control.ab1")), "--guide", "ACGTACGTACGTACGTACGT"],
        capture_output=True, text=True,
    )
    assert g.returncode == 2
    assert json.loads(g.stdout.strip().splitlines()[-1])["code"] == "GUIDE_NOT_FOUND"


def test_pair_key_strips_direction_suffixes():
    assert pair_key("clone3_F.ab1") == pair_key("clone3_R.ab1") == "clone3"
    assert pair_key("A1-fwd.AB1") == pair_key("A1-rev.ab1") == "a1"
    assert pair_key("B07_forward.ab1") == pair_key("B07 reverse.ab1") == "b07"
    assert pair_key("clone3_F.ab1") != pair_key("clone4_R.ab1")


def test_reverse_reads_are_paired_and_fitted_jointly(tmp_path, monkeypatch):
    rng = np.random.default_rng(3)
    ref = "".join(rng.choice(list("ACGT"), 300))
    guide = ref[130:150]
    ref = ref[:150] + "AGG" + ref[153:]
    c = locate_guide(ref, guide).cut_index
    del1 = ref[:c] + ref[c + 1:]
    traces = {
        "wt_F.ab1": render_mixture({ref: 1.0}, "wtF", seed=11),
        "wt_R.ab1": render_mixture({reverse_complement(ref): 1.0}, "wtR", seed=13),
        "clone1_F.ab1": render_mixture({ref: 0.5, del1 + "A": 0.5}, "c1F"),
        "clone1_R.ab1": render_mixture({reverse_complement(ref): 0.5, reverse_complement(del1) + "A": 0.5}, "c1R", seed=5),
        "clone2_R.ab1": render_mixture({reverse_complement(ref): 1.0}, "c2R", seed=5),
    }
    monkeypatch.setattr("tracepulse_dsp.analysis.parse_abi", lambda path, sample_id=None: traces[Path(path).name])
    sample = lambda name: {"sample_id": name, "path": name, "file_name": name, "well": None}
    req = AnalysisRequest.from_dict({
        "reference_path": "wt_F.ab1", "reverse_reference_path": "wt_R.ab1", "guide": guide, "mode": "KNOCKOUT",
        "samples": [sample("clone1_R.ab1"), sample("clone1_F.ab1"), sample("clone2_R.ab1")],
    })
    core = run_analysis(req, tmp_path)
    assert core["reverse_reference"]["guide_hit"]["strand"] == "-"
    # clone1's reverse read is merged into its forward sample; clone2 has no forward read
    assert [s["file_name"] for s in core["samples"]] == ["clone1_F.ab1", "clone2_R.ab1"]
    paired, orphan = core["samples"]
    assert paired["paired_read"]["file_name"] == "clone1_R.ab1"
    assert (tmp_path / paired["paired_read"]["trace_file"]).exists()
    assert paired["indel_distribution"]["-1"] == pytest.approx(0.5, abs=0.07)
    # Each read is also fitted alone, and both see the same -1 deletion
    for fit in ("forward_fit", "reverse_fit"):
        assert paired["paired_read"][fit]["r_squared"] > 0.8
        assert paired["paired_read"][fit]["indel_efficiencies"]["-1"] == pytest.approx(0.5, abs=0.1)
    assert orphan["error"]["code"] == "OPPOSITE_ORIENTATION"
    assert "no forward read" in orphan["error"]["message"]


def test_second_guide_reports_the_excision(tmp_path, monkeypatch):
    rng = np.random.default_rng(8)
    ref = "".join(rng.choice(list("ACGT"), 420))
    ref = ref[:120] + "AGG" + ref[123:220] + "TGG" + ref[223:]
    g1, g2 = ref[100:120], ref[200:220]
    c1, c2 = locate_guide(ref, g1).cut_index, locate_guide(ref, g2).cut_index
    excised = (ref[:c1] + ref[c2:] + "ACGT" * 30)[: len(ref)]
    traces = {"wt.ab1": render_mixture({ref: 1.0}, "wt", seed=11), "clone.ab1": render_mixture({ref: 0.4, excised: 0.6}, "c")}
    monkeypatch.setattr("tracepulse_dsp.analysis.parse_abi", lambda path, sample_id=None: traces[Path(path).name])
    req = AnalysisRequest.from_dict({
        "reference_path": "wt.ab1", "guide": g2, "guide2": g1, "mode": "KNOCKOUT",  # given downstream-first
        "samples": [{"sample_id": "s1", "path": "clone.ab1", "file_name": "clone.ab1", "well": None}],
    })
    core = run_analysis(req, tmp_path)
    assert core["guide_hit"]["cut_index"] == c1 and core["guide_hit_2"]["cut_index"] == c2
    s = core["samples"][0]
    assert s["excision_fraction"] == pytest.approx(0.6, abs=0.07)
    assert s["alleles"][0]["label"] == f"-{c2 - c1}"


def test_second_guide_is_knockout_only(tmp_path):
    with pytest.raises(AnalysisError) as exc:
        run_analysis(_request(tmp_path, mode="BASE_EDITING", guide2="ACGTACGTACGTACGTACGT"), tmp_path)
    assert exc.value.code == "BAD_REQUEST"


def test_sample_decomposition_overrides_reach_the_fit(tmp_path):
    req = _request(tmp_path)
    req.samples[0].shift_range = (-30, 20)
    req.samples[0].window_length = 40
    wide = run_analysis(req, tmp_path)["samples"][0]
    assert wide["alignment"]["window_end"] - wide["alignment"]["window_start"] == 40
    parsed = AnalysisRequest.from_dict({**_request(tmp_path).to_dict(), "samples": [
        {"sample_id": "s1", "path": "x", "file_name": "x.ab1", "shift_range": [-30, 20], "window_length": 40},
    ]})
    assert parsed.samples[0].shift_range == (-30, 20)
