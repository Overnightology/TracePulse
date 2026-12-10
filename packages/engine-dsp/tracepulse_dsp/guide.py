"""sgRNA protospacer location on a Sanger read, with strand and PAM checks."""

from __future__ import annotations

from dataclasses import asdict, dataclass, replace
from typing import Any, Dict, Optional

from tracepulse_dsp.alignment import _matches_iupac, reverse_complement


class GuideNotFoundError(ValueError):
    """Raised when the guide (with an adjacent PAM) is absent from the reference."""


@dataclass(frozen=True)
class GuideHit:
    """Location of a protospacer on the reference read (0-based, half-open)."""

    strand: str
    protospacer_start: int
    protospacer_end: int
    pam_start: int
    cut_index: int
    guide: str
    pam_stripped: bool = False

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)


def normalize_guide(guide: str) -> str:
    """Upper-case, convert U to T, strip whitespace, and validate a guide sequence."""
    g = "".join(guide.split()).upper().replace("U", "T")
    if not g or set(g) - set("ACGT"):
        raise ValueError("Guide may only contain A, C, G, T (or U)")
    if not 17 <= len(g) <= 26:
        raise ValueError(f"Guide must be 17-23 nt (optionally with PAM); got {len(g)} nt")
    return g


def _search(seq: str, guide: str, pam: str) -> Optional[GuideHit]:
    n_pam = len(pam)
    pos = seq.find(guide)
    while pos != -1:
        end = pos + len(guide)
        if _matches_iupac(seq[end : end + n_pam], pam):
            return GuideHit("+", pos, end, end, end - 3, guide)
        pos = seq.find(guide, pos + 1)

    rc_guide = reverse_complement(guide)
    rc_pam = reverse_complement(pam)
    pos = seq.find(rc_guide)
    while pos != -1:
        if pos >= n_pam and _matches_iupac(seq[pos - n_pam : pos], rc_pam):
            return GuideHit("-", pos, pos + len(guide), pos - n_pam, pos + 3, guide)
        pos = seq.find(rc_guide, pos + 1)
    return None


def locate_guide(reference_seq: str, guide: str, pam: str = "NGG") -> GuideHit:
    """Find the guide on either strand of the reference read, requiring an adjacent PAM.

    A guide pasted with its PAM attached is accepted; the PAM is stripped and
    `pam_stripped` is set.
    """
    seq = reference_seq.upper()
    g = normalize_guide(guide)
    hit = _search(seq, g, pam)
    if hit is not None:
        return hit
    if len(g) > 20 and _matches_iupac(g[-len(pam):], pam):
        hit = _search(seq, g[: -len(pam)], pam)
        if hit is not None:
            return replace(hit, pam_stripped=True)
    raise GuideNotFoundError(
        f"Guide {g} with a {pam} PAM was not found on either strand of the reference read"
    )
