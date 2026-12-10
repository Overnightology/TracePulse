"""End-to-end analysis of a reference and edited Sanger reads for one editing experiment."""

from __future__ import annotations

import json
import re
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from tracepulse_dsp.abi_parser import parse_abi
from tracepulse_dsp.alignment import find_sequence_offset, is_reverse_orientation
from tracepulse_dsp.alleles import knockout_score, reconstruct_alleles
from tracepulse_dsp.base_editing import quantify_base_editing
from tracepulse_dsp.deconvolution import deconvolve_bidirectional, deconvolve_dual_sgrna, deconvolve_trace
from tracepulse_dsp.guide import GuideHit, GuideNotFoundError, locate_guide
from tracepulse_dsp.hdr import DonorDesignError, HdrDesign, design_hdr, quantify_hdr
from tracepulse_dsp.metrics import extract_trace_metrics
from tracepulse_dsp.prime_editing import PegDesign, PegDesignError, design_prime_edit
from tracepulse_dsp.models import TraceData

MODES = ("KNOCKOUT", "BASE_EDITING", "HDR", "PRIME_EDITING")
# Modes whose intended allele is a templated edit (donor or pegRNA), quantified like HDR
TEMPLATED_MODES = ("HDR", "PRIME_EDITING")


class AnalysisError(Exception):
    """Error with a stable machine-readable code (see the data contract)."""

    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code
        self.message = message


@dataclass
class SampleInput:
    sample_id: str
    path: str
    file_name: str
    well: Optional[str] = None
    # Decomposition overrides for a retry (the rule engine's adaptive DSP controller)
    shift_range: Optional[Tuple[int, int]] = None
    window_length: Optional[int] = None


@dataclass
class BaseEditorConfig:
    type: str = "CBE"
    window_start: int = 4
    window_end: int = 8


@dataclass
class AnalysisRequest:
    reference_path: str
    samples: List[SampleInput]
    guide: str
    mode: str = "KNOCKOUT"
    pam: str = "NGG"
    base_editor: Optional[BaseEditorConfig] = None
    donor_sequence: Optional[str] = None
    pegrna_extension: Optional[str] = None
    reverse_reference_path: Optional[str] = None
    guide2: Optional[str] = None

    @classmethod
    def from_dict(cls, data: Dict[str, Any]) -> "AnalysisRequest":
        mode = data.get("mode", "KNOCKOUT")
        if mode not in MODES:
            raise AnalysisError("BAD_REQUEST", f"mode must be one of {', '.join(MODES)}")
        be = data.get("base_editor")
        return cls(
            reference_path=data["reference_path"],
            samples=[
                SampleInput(**{**s, "shift_range": tuple(s["shift_range"]) if s.get("shift_range") else None})
                for s in data["samples"]
            ],
            guide=data["guide"],
            mode=mode,
            pam=data.get("pam") or "NGG",
            base_editor=BaseEditorConfig(**be) if be else None,
            donor_sequence=data.get("donor_sequence"),
            pegrna_extension=data.get("pegrna_extension"),
            reverse_reference_path=data.get("reverse_reference_path"),
            guide2=data.get("guide2") or None,
        )

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)


def trace_to_viewer_dict(trace: TraceData) -> Dict[str, Any]:
    return {
        "sample_id": trace.sample_id,
        "length": trace.trace_length,
        "channels": {b: list(trace.channels[b]) for b in ("A", "C", "G", "T")},
        "base_calls": trace.base_calls,
        "phred_scores": list(trace.phred_scores),
        "peak_locations": list(trace.peak_locations),
    }


_DIRECTION_SUFFIX = re.compile(r"[\s_.-]*(f|r|fw|fwd|rv|rev|forward|reverse)$", re.IGNORECASE)


def pair_key(file_name: str) -> str:
    """Name shared by the forward and reverse read of one clone: clone3_F.ab1 and clone3_R.ab1 -> clone3."""
    stem = re.sub(r"\.ab1$", "", file_name, flags=re.IGNORECASE)
    return _DIRECTION_SUFFIX.sub("", stem).lower() or stem.lower()


@dataclass
class ReversePartner:
    """Reverse read of a clone and the reverse-primer reference it is modelled against."""

    edited: TraceData
    reference: TraceData
    hit: GuideHit
    file_name: str
    trace_file: str


def _edit_region_start(hit: GuideHit, design: Optional[HdrDesign]) -> int:
    starts = [hit.protospacer_start, hit.pam_start, hit.cut_index]
    if design is not None:
        starts += [e["reference_index"] for e in design.intended_edits]
    return min(starts)


def analyze_sample(
    reference: TraceData,
    edited: TraceData,
    hit: GuideHit,
    request: AnalysisRequest,
    design: Optional[HdrDesign],
    sample_id: str,
    file_name: str,
    well: Optional[str],
    partner: Optional[ReversePartner] = None,
    hit2: Optional[GuideHit] = None,
    shift_range: Tuple[int, int] = (-15, 10),
    window_length: int = 60,
) -> Dict[str, Any]:
    """Analyse one edited read; raises AnalysisError with a sample-level code on failure.

    With a reverse partner, the indel decomposition is a joint fit of both reads. With a
    second guide (downstream of `hit`), it also models excision of the segment between the cuts.
    """
    if is_reverse_orientation(reference.base_calls, edited.base_calls):
        raise AnalysisError(
            "OPPOSITE_ORIENTATION",
            f"{file_name} reads in the opposite direction to the reference; use reads from the same primer",
        )
    offset = find_sequence_offset(reference.base_calls, edited.base_calls)
    cut_ed = hit.cut_index + offset
    metrics = extract_trace_metrics(
        edited, trim_cutoff=20, snr_method="mad",
        qc_cut_index=_edit_region_start(hit, design) + offset,
    )
    paired_read = None
    try:
        if hit2 is not None:
            deconv = deconvolve_dual_sgrna(
                edited, reference, cleavage1_ed=cut_ed, cleavage1_wt=hit.cut_index, cleavage2_wt=hit2.cut_index,
                shift_range=shift_range, window_length=window_length,
            )
        elif partner is None:
            deconv = deconvolve_trace(
                edited, reference, cleavage_site_ed=cut_ed, cleavage_site_wt=hit.cut_index,
                shift_range=shift_range, window_length=window_length,
            )
        else:
            rev_offset = find_sequence_offset(partner.reference.base_calls, partner.edited.base_calls)
            deconv = deconvolve_bidirectional(
                edited, reference, partner.edited, partner.reference,
                fwd_cleavage_ed=cut_ed, fwd_cleavage_wt=hit.cut_index,
                rev_cleavage_ed=partner.hit.cut_index + rev_offset, rev_cleavage_wt=partner.hit.cut_index,
                shift_range=shift_range, window_length=window_length,
            )
            # Each read fitted on its own too, so the rule engine can check that the two reads agree
            fwd_only = deconvolve_trace(
                edited, reference, cleavage_site_ed=cut_ed, cleavage_site_wt=hit.cut_index,
                shift_range=shift_range, window_length=window_length,
            )
            rev_only = deconvolve_trace(
                partner.edited, partner.reference,
                cleavage_site_ed=partner.hit.cut_index + rev_offset, cleavage_site_wt=partner.hit.cut_index,
                shift_range=shift_range, window_length=window_length,
            )
            paired_read = {
                "file_name": partner.file_name,
                "trace_file": partner.trace_file,
                "seq_offset": rev_offset,
                "cut_index_edited": partner.hit.cut_index + rev_offset,
                "cut_index_reference": partner.hit.cut_index,
                "forward_fit": _fit_summary(fwd_only),
                "reverse_fit": _fit_summary(rev_only),
            }
    except ValueError as exc:
        raise AnalysisError("WINDOW_TOO_SHORT", f"{file_name}: {exc}") from exc

    state = metrics.to_trace_metric_state()
    state["sample_id"] = sample_id
    state["deconvolution_r_squared"] = deconv.r_squared
    state["predicted_indel_efficiencies"] = dict(deconv.predicted_indel_efficiencies)
    state["editing_mode"] = request.mode
    state["base_edit_target_conversion"] = None
    state["base_edit_bystander_max"] = None
    state["hdr_efficiency"] = None
    state["prime_edit_efficiency"] = None
    efficiencies = dict(deconv.predicted_indel_efficiencies)

    base_editing = None
    hdr = None
    if request.mode == "BASE_EDITING":
        cfg = request.base_editor or BaseEditorConfig()
        be = quantify_base_editing(edited, reference, hit, offset, cfg.type, cfg.window_start, cfg.window_end)
        base_editing = be.to_dict()
        state["base_edit_target_conversion"] = be.target_conversion
        state["base_edit_bystander_max"] = be.bystander_max
    elif request.mode in TEMPLATED_MODES and design is not None:
        try:
            hq = quantify_hdr(
                edited, reference, design, hit.cut_index, seq_offset=offset,
                shift_range=shift_range, window_length=window_length,
            )
        except ValueError as exc:
            raise AnalysisError("WINDOW_TOO_SHORT", f"{file_name}: {exc}") from exc
        hdr = hq.to_dict()
        state["deconvolution_r_squared"] = hq.r_squared
        state["predicted_indel_efficiencies"] = dict(hq.indel_efficiencies)
        state["prime_edit_efficiency" if request.mode == "PRIME_EDITING" else "hdr_efficiency"] = hq.hdr_fraction
        efficiencies = dict(hq.indel_efficiencies)

    alleles = reconstruct_alleles(
        reference.base_calls, hit.cut_index, efficiencies,
        hdr=(design, hdr["hdr_fraction"]) if hdr is not None and design is not None else None,
        hdr_label="PE" if request.mode == "PRIME_EDITING" else "HDR",
    )
    return {
        "sample_id": sample_id,
        "file_name": file_name,
        "well": well,
        "error": None,
        "metric_state": state,
        "alignment": {
            "seq_offset": offset,
            "cut_index_edited": cut_ed,
            "cut_index_reference": hit.cut_index,
            "window_start": deconv.window_start_ed,
            "window_end": deconv.window_start_ed + deconv.window_length,
            "qc_region_start": metrics.qc_region_start,
            "qc_region_end": metrics.qc_region_end,
        },
        "indel_distribution": efficiencies,
        "knockout_score": knockout_score(efficiencies) if request.mode != "BASE_EDITING" else None,
        "excision_fraction": _excision_fraction(efficiencies, hit, hit2),
        "per_cut_indels": deconv.per_cut_efficiencies,
        "alleles": [a.to_dict() for a in alleles],
        "base_editing": base_editing,
        "hdr": hdr,
        "warnings": list(metrics.warnings),
        "trace_file": None,
        "paired_read": paired_read,
    }


def _fit_summary(deconv: Any) -> Dict[str, Any]:
    return {"r_squared": deconv.r_squared, "indel_efficiencies": dict(deconv.predicted_indel_efficiencies)}


def _excision_fraction(efficiencies: Dict[str, float], hit: GuideHit, hit2: Optional[GuideHit], slack: int = 3) -> Optional[float]:
    """Share of alleles deleting the segment between the two cuts (None with one guide)."""
    if hit2 is None:
        return None
    span = hit2.cut_index - hit.cut_index
    return round(sum(v for k, v in efficiencies.items() if -int(k) >= span - slack), 4)


def _error_sample(inp: SampleInput, code: str, message: str) -> Dict[str, Any]:
    return {
        "sample_id": inp.sample_id, "file_name": inp.file_name, "well": inp.well,
        "error": {"code": code, "message": message}, "metric_state": None, "alignment": None,
        "indel_distribution": {}, "knockout_score": None, "alleles": [], "base_editing": None,
        "hdr": None, "warnings": [], "trace_file": None, "paired_read": None, "excision_fraction": None,
        "per_cut_indels": None,
    }


def run_analysis(request: AnalysisRequest, out_dir: Path) -> Dict[str, Any]:
    """Run the whole analysis and write core.json plus per-trace JSON files into out_dir."""
    out_dir = Path(out_dir)
    (out_dir / "traces").mkdir(parents=True, exist_ok=True)
    try:
        reference = parse_abi(request.reference_path)
    except Exception as exc:  # Biopython raises several types for corrupt files
        raise AnalysisError("UNREADABLE_REFERENCE", f"Reference file could not be read: {exc}") from exc
    try:
        hit = locate_guide(reference.base_calls, request.guide, request.pam)
    except GuideNotFoundError as exc:
        raise AnalysisError("GUIDE_NOT_FOUND", str(exc)) from exc
    except ValueError as exc:
        raise AnalysisError("INVALID_GUIDE", str(exc)) from exc

    hit2: Optional[GuideHit] = None
    if request.guide2:
        if request.mode != "KNOCKOUT":
            raise AnalysisError("BAD_REQUEST", "A second guide is supported in knockout analyses only")
        try:
            hit2 = locate_guide(reference.base_calls, request.guide2, request.pam)
        except GuideNotFoundError as exc:
            raise AnalysisError("GUIDE_NOT_FOUND", f"Second guide: {exc}") from exc
        except ValueError as exc:
            raise AnalysisError("INVALID_GUIDE", f"Second guide: {exc}") from exc
        if hit2.cut_index == hit.cut_index:
            raise AnalysisError("INVALID_GUIDE", "Both guides cut at the same position")
        if hit2.cut_index < hit.cut_index:  # guide 1 is always the upstream cut on the read
            hit, hit2 = hit2, hit

    design: Optional[HdrDesign] = None
    peg: Optional[PegDesign] = None
    if request.mode == "PRIME_EDITING":
        if not request.pegrna_extension:
            raise AnalysisError("PEGRNA_INVALID", "Prime editing needs the pegRNA 3' extension (RTT + PBS)")
        try:
            peg = design_prime_edit(reference.base_calls, hit, request.pegrna_extension)
        except PegDesignError as exc:
            raise AnalysisError("PEGRNA_INVALID", str(exc)) from exc
        design = peg.edit
    elif request.mode == "HDR":
        if not request.donor_sequence:
            raise AnalysisError("DONOR_INVALID", "HDR mode needs a donor (ssODN) sequence")
        try:
            design = design_hdr(reference.base_calls, request.donor_sequence)
        except DonorDesignError as exc:
            raise AnalysisError("DONOR_INVALID", str(exc)) from exc

    reverse_reference: Optional[TraceData] = None
    reverse_hit: Optional[GuideHit] = None
    if request.reverse_reference_path:
        try:
            reverse_reference = parse_abi(request.reverse_reference_path)
        except Exception as exc:
            raise AnalysisError("UNREADABLE_REFERENCE", f"Reverse reference could not be read: {exc}") from exc
        if not is_reverse_orientation(reference.base_calls, reverse_reference.base_calls):
            raise AnalysisError("REVERSE_REFERENCE_INVALID", "The reverse reference reads in the same direction as the reference")
        try:
            reverse_hit = locate_guide(reverse_reference.base_calls, request.guide, request.pam)
        except GuideNotFoundError as exc:
            raise AnalysisError("GUIDE_NOT_FOUND", f"Reverse reference: {exc}") from exc
        (out_dir / "traces" / "reference_reverse.json").write_text(json.dumps(trace_to_viewer_dict(reverse_reference)))

    (out_dir / "traces" / "reference.json").write_text(json.dumps(trace_to_viewer_dict(reference)))
    results: Dict[int, Dict[str, Any]] = {}  # by upload index, so samples keep their upload order
    parsed: Dict[int, TraceData] = {}
    for index, inp in enumerate(request.samples):
        try:
            parsed[index] = parse_abi(inp.path, sample_id=inp.sample_id)
        except Exception as exc:
            results[index] = _error_sample(inp, "UNREADABLE_FILE", f"{inp.file_name} is not a readable .ab1 file ({exc})")

    # Reverse reads are fitted jointly with the forward read of the same clone (knockout only)
    partners: Dict[int, ReversePartner] = {}
    if reverse_reference is not None and reverse_hit is not None:
        forward_by_key = {
            pair_key(request.samples[i].file_name): i
            for i, tr in parsed.items()
            if not is_reverse_orientation(reference.base_calls, tr.base_calls)
        }
        for i, tr in list(parsed.items()):
            if not is_reverse_orientation(reference.base_calls, tr.base_calls):
                continue
            inp = request.samples[i]
            fwd = forward_by_key.get(pair_key(inp.file_name))
            if request.mode != "KNOCKOUT" or hit2 is not None:
                message = f"{inp.file_name} is a reverse read; paired reverse reads are used in single-guide knockout analyses only"
            elif fwd is None or fwd in partners:
                message = f"{inp.file_name} is a reverse read with no forward read of the same clone (name them like clone1_F.ab1 and clone1_R.ab1)"
            else:
                trace_file = f"traces/{fwd}_reverse.json"
                (out_dir / trace_file).write_text(json.dumps(trace_to_viewer_dict(tr)))
                partners[fwd] = ReversePartner(tr, reverse_reference, reverse_hit, inp.file_name, trace_file)
                del parsed[i]
                continue
            results[i] = _error_sample(inp, "OPPOSITE_ORIENTATION", message)
            del parsed[i]

    for index, edited in parsed.items():
        inp = request.samples[index]
        try:
            result = analyze_sample(
                reference, edited, hit, request, design, inp.sample_id, inp.file_name, inp.well, partners.get(index), hit2,
                shift_range=inp.shift_range or (-15, 10), window_length=inp.window_length or 60,
            )
        except AnalysisError as exc:
            results[index] = _error_sample(inp, exc.code, exc.message)
            continue
        except Exception as exc:  # keep the other samples running
            results[index] = _error_sample(inp, "ANALYSIS_FAILED", f"{inp.file_name}: {exc}")
            continue
        trace_file = f"traces/{index}.json"
        (out_dir / trace_file).write_text(json.dumps(trace_to_viewer_dict(edited)))
        result["trace_file"] = trace_file
        results[index] = result
    samples = [results[i] for i in sorted(results)]

    core = {
        "version": 1,
        "mode": request.mode,
        "pam": request.pam,
        "guide_hit": hit.to_dict(),
        "guide_hit_2": hit2.to_dict() if hit2 is not None else None,
        "hdr_design": design.to_dict() if design is not None else None,
        "peg_design": peg.to_dict() if peg is not None else None,
        "reference": {
            "sample_id": reference.sample_id,
            "file_name": Path(request.reference_path).name,
            "base_calls": reference.base_calls,
            "trace_file": "traces/reference.json",
        },
        "reverse_reference": {
            "sample_id": reverse_reference.sample_id,
            "file_name": Path(request.reverse_reference_path).name,
            "base_calls": reverse_reference.base_calls,
            "trace_file": "traces/reference_reverse.json",
            "guide_hit": reverse_hit.to_dict(),
        } if reverse_reference is not None and reverse_hit is not None and request.reverse_reference_path else None,
        "samples": samples,
    }
    (out_dir / "core.json").write_text(json.dumps(core))
    return core
