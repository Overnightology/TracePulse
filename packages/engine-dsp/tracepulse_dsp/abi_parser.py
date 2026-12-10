"""ABI .ab1 Sanger electropherogram parser using Biopython.

This module provides parsing functions to extract 4-channel raw/processed traces,
base calls, Phred quality scores, and peak positional indices from ABI format files.
"""

from __future__ import annotations

import io
import os
from pathlib import Path
from typing import Any, BinaryIO, Dict, List, Optional, Tuple, Union

from Bio import SeqIO

from tracepulse_dsp.models import TraceData


def _decode_bytes_if_needed(val: Any) -> Any:
    """Helper to decode byte strings into utf-8 / latin-1 strings."""
    if isinstance(val, (bytes, bytearray)):
        try:
            return val.decode("utf-8")
        except UnicodeDecodeError:
            return val.decode("latin-1", errors="replace")
    return val


def parse_abi(
    source: Union[str, os.PathLike, BinaryIO, bytes],
    sample_id: Optional[str] = None,
) -> TraceData:
    """Parse an ABI .ab1 trace file into a structured TraceData object.

    Args:
        source: File path (str or Path), open binary file-like object, or raw bytes.
        sample_id: Optional sample identifier override. If not specified, extracted
            from SMPL1 tag, record ID, or filename.

    Returns:
        TraceData instance containing mapped 4-channel raw/analyzed traces,
        called bases, Phred scores, peak locations, and instrument metadata.

    Raises:
        FileNotFoundError: If a file path is provided and does not exist.
        ValueError: If source format cannot be parsed as an ABI file.
    """
    file_stem: Optional[str] = None

    if isinstance(source, (str, os.PathLike)):
        file_path = Path(source)
        if not file_path.exists():
            raise FileNotFoundError(f"ABI file not found: {source}")
        file_stem = file_path.stem
        record = SeqIO.read(str(file_path), "abi")
    elif isinstance(source, bytes):
        record = SeqIO.read(io.BytesIO(source), "abi")
    elif hasattr(source, "read"):
        record = SeqIO.read(source, "abi")
    else:
        raise TypeError(f"Unsupported source type: {type(source)}")

    abif_raw: Dict[str, Any] = record.annotations.get("abif_raw", {})

    # 1. Extract Filter Wheel Order (FWO_1) tag
    fwo_raw = abif_raw.get("FWO_1")
    if fwo_raw is not None:
        fwo = _decode_bytes_if_needed(fwo_raw).strip().upper()
    else:
        fwo = "GATC"

    if len(fwo) != 4 or not set(fwo).issubset(set("ACGTN")):
        fwo = "GATC"

    # 2. Extract analyzed 4-channel traces (DATA9, DATA10, DATA11, DATA12)
    # These are the traces PLOC peak locations index into. The 4 characters of
    # FWO_1 map directly to DATA9, DATA10, DATA11, DATA12.
    analyzed_data_tags = ["DATA9", "DATA10", "DATA11", "DATA12"]
    channels: Dict[str, List[int]] = {}
    channel_tag_mapping: Dict[str, str] = {}

    for idx, base in enumerate(fwo):
        tag = analyzed_data_tags[idx]
        channel_tag_mapping[base] = tag
        raw_vals = abif_raw.get(tag, ())
        channels[base] = [int(x) for x in raw_vals]

    # Ensure all four standard bases are present in channels
    max_trace_len = max((len(c) for c in channels.values()), default=0)
    for standard_base in ["A", "C", "G", "T"]:
        if standard_base not in channels:
            channels[standard_base] = [0] * max_trace_len

    # 3. Extract raw (unprocessed) 4-channel traces (DATA1 - DATA4) if present
    raw_data_tags = ["DATA1", "DATA2", "DATA3", "DATA4"]
    raw_channels: Optional[Dict[str, List[int]]] = None
    if all(tag in abif_raw for tag in raw_data_tags):
        raw_channels = {}
        for idx, base in enumerate(fwo):
            tag = raw_data_tags[idx]
            raw_vals = abif_raw.get(tag, ())
            raw_channels[base] = [int(x) for x in raw_vals]
        # Fill missing bases if any
        raw_max_len = max((len(c) for c in raw_channels.values()), default=0)
        for standard_base in ["A", "C", "G", "T"]:
            if standard_base not in raw_channels:
                raw_channels[standard_base] = [0] * raw_max_len

    # 4. Extract Base Calls (PBAS2 with fallback to PBAS1 or record.seq)
    base_calls = ""
    if "PBAS2" in abif_raw and abif_raw["PBAS2"]:
        pbas = _decode_bytes_if_needed(abif_raw["PBAS2"])
        base_calls = str(pbas).strip()
    elif "PBAS1" in abif_raw and abif_raw["PBAS1"]:
        pbas = _decode_bytes_if_needed(abif_raw["PBAS1"])
        base_calls = str(pbas).strip()
    elif record.seq:
        base_calls = str(record.seq).strip()

    # 5. Extract Phred Quality Scores (PCON2 with fallback to PCON1 or letter_annotations)
    phred_scores: List[int] = []
    if "PCON2" in abif_raw and len(abif_raw["PCON2"]) > 0:
        pcon = abif_raw["PCON2"]
        phred_scores = [int(x) for x in pcon]
    elif "PCON1" in abif_raw and len(abif_raw["PCON1"]) > 0:
        pcon = abif_raw["PCON1"]
        phred_scores = [int(x) for x in pcon]
    elif "phred_quality" in record.letter_annotations:
        phred_scores = [int(x) for x in record.letter_annotations["phred_quality"]]

    # 6. Extract Peak Locations (PLOC2 with fallback to PLOC1 / PPO tags)
    peak_locations: List[int] = []
    if "PLOC2" in abif_raw and len(abif_raw["PLOC2"]) > 0:
        peak_locations = [int(x) for x in abif_raw["PLOC2"]]
    elif "PLOC1" in abif_raw and len(abif_raw["PLOC1"]) > 0:
        peak_locations = [int(x) for x in abif_raw["PLOC1"]]
    else:
        for ppo_tag in ["PPO2", "PPO1", "PPO_2", "PPO_1", "PPO"]:
            if ppo_tag in abif_raw and len(abif_raw[ppo_tag]) > 0:
                peak_locations = [int(x) for x in abif_raw[ppo_tag]]
                break

    # 7. Extract Sample ID
    extracted_sample_id: str
    if sample_id is not None and str(sample_id).strip():
        extracted_sample_id = str(sample_id).strip()
    elif "SMPL1" in abif_raw and abif_raw["SMPL1"]:
        smpl = _decode_bytes_if_needed(abif_raw["SMPL1"])
        extracted_sample_id = str(smpl).strip()
    elif record.name and record.name.strip():
        extracted_sample_id = record.name.strip()
    elif record.id and record.id.strip():
        extracted_sample_id = record.id.strip()
    elif file_stem:
        extracted_sample_id = file_stem
    else:
        extracted_sample_id = "unknown_sample"

    # 8. Extract Instrument & Run Metadata
    metadata: Dict[str, Any] = {
        "instrument_model": _decode_bytes_if_needed(abif_raw.get("MODL1")),
        "instrument_serial": _decode_bytes_if_needed(abif_raw.get("MCHN1")),
        "run_date": str(abif_raw.get("RUND1")) if "RUND1" in abif_raw else None,
        "run_time": str(abif_raw.get("RUNT1")) if "RUNT1" in abif_raw else None,
        "lane": abif_raw.get("LANE1"),
        "dye_name": _decode_bytes_if_needed(abif_raw.get("DYEN1")),
        "gel_name": _decode_bytes_if_needed(abif_raw.get("GELN1")),
        "record_id": record.id,
        "record_name": record.name,
        "record_description": record.description,
    }

    return TraceData(
        sample_id=extracted_sample_id,
        base_calls=base_calls,
        phred_scores=phred_scores,
        peak_locations=peak_locations,
        channels=channels,
        raw_channels=raw_channels,
        filter_wheel_order=fwo,
        channel_tag_mapping=channel_tag_mapping,
        metadata={k: v for k, v in metadata.items() if v is not None},
    )


# Convenience alias matching Biopython / SeqIO style
read_ab1 = parse_abi
