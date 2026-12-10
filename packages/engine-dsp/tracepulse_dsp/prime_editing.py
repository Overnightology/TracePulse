"""Prime editing: derive the intended edit from a pegRNA 3' extension.

A pegRNA 3' extension reads 5'-RTT-PBS-3'. The PBS pairs with the nicked
(protospacer) strand just 5' of the nick; reverse transcription then copies the
RTT, so the new flap on the protospacer strand is reverse_complement(RTT), starting
at the nick. The flap's 3' end is homologous to the reference downstream of the
nick and the edit lies between the nick and that homology.

The resulting allele is described with the same HdrDesign as an HDR donor edit, so
quantification reuses the HDR decomposition (prime-edited, indel and unedited alleles).
"""

from __future__ import annotations

from dataclasses import asdict, dataclass
from typing import Any, Dict

from tracepulse_dsp.alignment import reverse_complement
from tracepulse_dsp.guide import GuideHit
from tracepulse_dsp.hdr import DonorDesignError, HdrDesign, design_hdr

PBS_RANGE = (6, 20)
MIN_RTT_HOMOLOGY = 5
CONTEXT = 30


class PegDesignError(ValueError):
    """Raised when a pegRNA extension cannot be placed at the guide's nick."""


@dataclass
class PegDesign:
    pbs_length: int
    rtt_length: int
    rtt_homology_length: int
    edit: HdrDesign

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)


def normalize_extension(extension: str) -> str:
    ext = "".join(extension.split()).upper().replace("U", "T")
    if not ext or set(ext) - set("ACGT"):
        raise PegDesignError("pegRNA extension may only contain A, C, G, T (or U)")
    if len(ext) < PBS_RANGE[0] + MIN_RTT_HOMOLOGY + 1:
        raise PegDesignError(f"pegRNA extension is too short ({len(ext)} nt); give the RTT followed by the PBS")
    return ext


def design_prime_edit(reference_seq: str, hit: GuideHit, extension: str) -> PegDesign:
    """Place a pegRNA 3' extension (5'-RTT-PBS-3') at the guide's nick and derive the edit."""
    ref = reference_seq.upper()
    ext = normalize_extension(extension)
    # Work on the protospacer strand, where the nick is the first base 3' of the cut
    ps = ref if hit.strand == "+" else reverse_complement(ref)
    nick = hit.cut_index if hit.strand == "+" else len(ref) - hit.cut_index
    flap_with_pbs = reverse_complement(ext)  # = revcomp(PBS) + revcomp(RTT)

    pbs_len = next(
        (
            k
            for k in range(min(PBS_RANGE[1], len(ext) - MIN_RTT_HOMOLOGY - 1), PBS_RANGE[0] - 1, -1)
            if k <= nick and flap_with_pbs[:k] == ps[nick - k : nick]
        ),
        None,
    )
    if pbs_len is None:
        raise PegDesignError(
            "The primer binding site (3' end of the extension) does not pair with the sequence just 5' of the nick; "
            "check that the extension is written 5'→3' as RTT then PBS"
        )
    flap = flap_with_pbs[pbs_len:]

    # Homology: the longest 3' part of the flap found downstream of the nick
    search_end = nick + len(flap) + 60
    homology, rejoin = 0, -1
    for h in range(len(flap), MIN_RTT_HOMOLOGY - 1, -1):
        pos = ps.find(flap[-h:], nick, search_end)
        if pos != -1:
            homology, rejoin = h, pos + h
            break
    if rejoin < 0:
        raise PegDesignError(
            f"The RTT has no {MIN_RTT_HOMOLOGY}+ nt homology to the reference downstream of the nick"
        )
    if nick < CONTEXT or rejoin + CONTEXT > len(ps):
        raise PegDesignError("The edit is too close to the end of the reference read")

    # Full edited stretch on the protospacer strand; design_hdr anchors it on either strand
    donor = ps[nick - CONTEXT : nick] + flap + ps[rejoin : rejoin + CONTEXT]
    try:
        edit = design_hdr(ref, donor)
    except DonorDesignError as exc:
        if "no edit" in str(exc):
            raise PegDesignError("The pegRNA encodes no change to the reference") from exc
        raise PegDesignError(str(exc)) from exc
    return PegDesign(pbs_length=pbs_len, rtt_length=len(flap), rtt_homology_length=homology, edit=edit)
