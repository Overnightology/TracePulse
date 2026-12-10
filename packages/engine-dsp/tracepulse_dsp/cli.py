"""JSON command-line interface used by the TracePulse server.

The last stdout line is always a JSON object with "status" = "ok" or "error".
Errors exit with code 2.
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Any, Dict, List, Optional

from tracepulse_dsp.abi_parser import parse_abi
from tracepulse_dsp.analysis import AnalysisError, AnalysisRequest, run_analysis
from tracepulse_dsp.guide import GuideNotFoundError, locate_guide
from tracepulse_dsp.hdr import DonorDesignError, design_hdr
from tracepulse_dsp.prime_editing import PegDesignError, design_prime_edit
from tracepulse_dsp.primers import PrimerDesignError, design_rescue_primers


def _emit(payload: Dict[str, Any], code: int = 0) -> int:
    print(json.dumps(payload))
    return code


def _error(code: str, message: str) -> int:
    return _emit({"status": "error", "code": code, "message": message}, 2)


def _read_reference(path: str):
    try:
        return parse_abi(path)
    except Exception as exc:
        raise AnalysisError("UNREADABLE_REFERENCE", f"Reference file could not be read: {exc}") from exc


def main(argv: Optional[List[str]] = None) -> int:
    parser = argparse.ArgumentParser(prog="tracepulse_dsp.cli")
    sub = parser.add_subparsers(dest="command", required=True)
    a = sub.add_parser("analyze")
    a.add_argument("--request", required=True)
    a.add_argument("--out-dir", required=True)
    g = sub.add_parser("guide")
    g.add_argument("--reference", required=True)
    g.add_argument("--guide", required=True)
    g.add_argument("--pam", default="NGG")
    d = sub.add_parser("donor")
    d.add_argument("--reference", required=True)
    d.add_argument("--donor", required=True)
    p = sub.add_parser("pegrna")
    p.add_argument("--reference", required=True)
    p.add_argument("--guide", required=True)
    p.add_argument("--pam", default="NGG")
    p.add_argument("--extension", required=True)
    r = sub.add_parser("primers")
    r.add_argument("--reference", required=True)
    # Plain sequence to design on instead of the reference read, e.g. the genomic region
    r.add_argument("--template")
    r.add_argument("--guide", required=True)
    r.add_argument("--pam", default="NGG")
    args = parser.parse_args(argv)

    try:
        if args.command == "analyze":
            request = AnalysisRequest.from_dict(json.loads(Path(args.request).read_text()))
            run_analysis(request, Path(args.out_dir))
            return _emit({"status": "ok", "core": str(Path(args.out_dir) / "core.json")})
        reference = _read_reference(args.reference)
        template = reference.base_calls
        if args.command == "primers" and args.template:
            template = Path(args.template).read_text().strip().upper()
        if args.command in ("guide", "pegrna", "primers"):
            try:
                hit = locate_guide(template, args.guide, args.pam)
            except GuideNotFoundError as exc:
                return _error("GUIDE_NOT_FOUND", str(exc))
            except ValueError as exc:
                return _error("INVALID_GUIDE", str(exc))
        if args.command == "primers":
            try:
                pairs = design_rescue_primers(template, hit.cut_index)
            except PrimerDesignError as exc:
                return _error("PRIMERS_NOT_FOUND", str(exc))
            return _emit({"status": "ok", "primer_pairs": [p.to_dict() for p in pairs]})
        if args.command == "pegrna":
            try:
                peg = design_prime_edit(reference.base_calls, hit, args.extension)
            except PegDesignError as exc:
                return _error("PEGRNA_INVALID", str(exc))
            return _emit({"status": "ok", "peg_design": peg.to_dict()})
        if args.command == "guide":
            return _emit({
                "status": "ok",
                "guide_hit": hit.to_dict(),
                "reference": {"sample_id": reference.sample_id, "length": reference.num_bases, "base_calls": reference.base_calls},
            })
        try:
            design = design_hdr(reference.base_calls, args.donor)
        except DonorDesignError as exc:
            return _error("DONOR_INVALID", str(exc))
        return _emit({"status": "ok", "design": design.to_dict()})
    except AnalysisError as exc:
        return _error(exc.code, exc.message)
    except (KeyError, TypeError, json.JSONDecodeError) as exc:
        return _error("BAD_REQUEST", f"Malformed request: {exc}")


if __name__ == "__main__":
    sys.exit(main())
