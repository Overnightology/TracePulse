"""Write TraceData out as an ABIF (.ab1) file.

The file carries the tags a sequence analysis package needs to redraw a
chromatogram and re-call bases: the four analysed channels (DATA9-DATA12), the
filter wheel order (FWO_1), the called bases (PBAS1/PBAS2), their quality values
(PCON1/PCON2) and the peak positions (PLOC1/PLOC2), plus the run metadata that
viewers show in their sample panes.

Everything in ABIF is big-endian. The layout written here is: the 4-byte ABIF
marker and header, the tag data blocks from offset 128 onwards, then the
directory at the end of the file.
"""

from __future__ import annotations

import struct
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

from tracepulse_dsp.models import TraceData

_DIR_ENTRY = struct.Struct(">4sIHHIIII")
_HEADER = struct.Struct(">4sH4sIHHIIII")
_DATA_START = 128

# ABIF element type codes used here.
_BYTE = 1
_CHAR = 2
_SHORT = 4
_LONG = 5
_PSTRING = 18

_ELEMENT_SIZE = {_BYTE: 1, _CHAR: 1, _SHORT: 2, _LONG: 4, _PSTRING: 1}


class _Tag:
    """One directory entry and its payload."""

    __slots__ = ("name", "number", "elem_type", "elem_num", "payload")

    def __init__(self, name: str, number: int, elem_type: int, elem_num: int, payload: bytes):
        self.name = name.encode("ascii")
        self.number = number
        self.elem_type = elem_type
        self.elem_num = elem_num
        self.payload = payload


def _short_array(values: Sequence[int]) -> bytes:
    clipped = [max(-32768, min(32767, int(round(v)))) for v in values]
    return struct.pack(f">{len(clipped)}h", *clipped)


def _long_array(values: Sequence[int]) -> bytes:
    return struct.pack(f">{len(values)}i", *[int(v) for v in values])


def _pstring(text: str) -> bytes:
    raw = text.encode("latin-1", errors="replace")[:255]
    return bytes([len(raw)]) + raw


def _quality_bytes(scores: Sequence[int]) -> bytes:
    # Quality values are stored as one char each; keep them inside the printable
    # range so the tag survives a utf-8 decode by the reader.
    return bytes(max(0, min(93, int(q))) for q in scores)


def _tags_for(trace: TraceData, extra_metadata: Optional[Dict[str, Any]] = None) -> List[_Tag]:
    fwo = (trace.filter_wheel_order or "GATC").upper()
    if len(fwo) != 4 or not set(fwo) <= set("ACGT"):
        fwo = "GATC"

    n_points = max(len(v) for v in trace.channels.values())
    channels = {
        base: list(trace.channels.get(base, [0] * n_points)) for base in "ACGT"
    }
    for base, values in channels.items():
        if len(values) < n_points:
            values.extend([0] * (n_points - len(values)))

    bases = trace.base_calls.encode("ascii", errors="replace")
    quality = _quality_bytes(trace.phred_scores or [0] * len(trace.base_calls))
    if len(quality) < len(bases):
        quality += bytes(len(bases) - len(quality))
    ploc = _short_array(trace.peak_locations)

    metadata = dict(trace.metadata or {})
    if extra_metadata:
        metadata.update(extra_metadata)
    comment = str(metadata.get("comment", "Simulated trace - not experimental data"))

    tags: List[_Tag] = []

    # Analysed channel data, in filter wheel order.
    for index, base in enumerate(fwo):
        tags.append(
            _Tag("DATA", 9 + index, _SHORT, n_points, _short_array(channels[base]))
        )
    # Raw channel data. The generator has no separate raw stage, so the analysed
    # signal is repeated here; viewers that plot DATA1-DATA4 then show the trace.
    for index, base in enumerate(fwo):
        tags.append(
            _Tag("DATA", 1 + index, _SHORT, n_points, _short_array(channels[base]))
        )

    tags.append(_Tag("FWO_", 1, _CHAR, 4, fwo.encode("ascii")))
    for number in (1, 2):
        tags.append(_Tag("PBAS", number, _CHAR, len(bases), bases))
        tags.append(_Tag("PCON", number, _CHAR, len(quality), quality))
        tags.append(_Tag("PLOC", number, _SHORT, len(trace.peak_locations), ploc))

    tags.append(_Tag("SMPL", 1, _PSTRING, len(trace.sample_id) + 1, _pstring(trace.sample_id)))
    tags.append(_Tag("CMNT", 1, _PSTRING, len(comment) + 1, _pstring(comment)))
    tags.append(_Tag("MODL", 1, _CHAR, 4, b"3730"))
    tags.append(_Tag("MCHN", 1, _PSTRING, len("TracePulse-sim") + 1, _pstring("TracePulse-sim")))
    tags.append(_Tag("DySN", 1, _PSTRING, len("BigDyeV3") + 1, _pstring("BigDyeV3")))
    tags.append(_Tag("GTyp", 1, _PSTRING, len("POP7") + 1, _pstring("POP7")))
    tags.append(_Tag("LANE", 1, _SHORT, 1, struct.pack(">h", 1)))
    tags.append(_Tag("SPAC", 3, _LONG, 1, _long_array([int(round(_mean_spacing(trace)))])))
    tags.append(_Tag("NAVG", 1, _SHORT, 1, struct.pack(">h", 1)))

    tags.sort(key=lambda tag: (tag.name, tag.number))
    return tags


def _mean_spacing(trace: TraceData) -> float:
    locs = trace.peak_locations
    if len(locs) < 2:
        return 12.0
    return (locs[-1] - locs[0]) / (len(locs) - 1)


def write_abif(
    trace: TraceData,
    path: str | Path,
    extra_metadata: Optional[Dict[str, Any]] = None,
) -> Path:
    """Write ``trace`` to ``path`` as an ABIF v1.01 file and return the path."""
    out = Path(path)
    out.parent.mkdir(parents=True, exist_ok=True)

    tags = _tags_for(trace, extra_metadata)

    blocks: List[Tuple[_Tag, int]] = []
    offset = _DATA_START
    body = bytearray()
    for tag in tags:
        if len(tag.payload) <= 4:
            blocks.append((tag, 0))
            continue
        blocks.append((tag, offset))
        body += tag.payload
        pad = (-len(tag.payload)) % 4
        body += bytes(pad)
        offset += len(tag.payload) + pad

    dir_offset = _DATA_START + len(body)
    directory = bytearray()
    for tag, data_offset in blocks:
        size = len(tag.payload)
        if size <= 4:
            inline = tag.payload + bytes(4 - size)
            (data_offset_field,) = struct.unpack(">I", inline)
        else:
            data_offset_field = data_offset
        directory += _DIR_ENTRY.pack(
            tag.name,
            tag.number,
            tag.elem_type,
            _ELEMENT_SIZE.get(tag.elem_type, 1),
            tag.elem_num,
            size,
            data_offset_field,
            0,
        )

    header = _HEADER.pack(
        b"ABIF",
        101,
        b"tdir",
        1,
        1023,
        _DIR_ENTRY.size,
        len(blocks),
        len(blocks) * _DIR_ENTRY.size,
        dir_offset,
        0,
    )

    with open(out, "wb") as handle:
        handle.write(header)
        handle.write(bytes(_DATA_START - len(header)))
        handle.write(bytes(body))
        handle.write(bytes(directory))
    return out
