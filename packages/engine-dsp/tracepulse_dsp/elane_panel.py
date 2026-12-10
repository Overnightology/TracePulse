"""ELANE benchmark panel: simulated Sanger reads with a known allele composition.

The panel covers the four editing chemistries a severe congenital neutropenia
(SCN) programme actually runs at ELANE (chr19, GRCh38, ENSG00000197561,
canonical transcript ENST00000263621):

  M1  Cas9 RNP knockout at exon 2, a single guide, indel alleles
  M2  Cas9 RNP excision of 42 bp of the promoter with a pair of guides
  M3  cytosine base editing, CAG > TAG at Gln134 in exon 4
  M4  adenine base editing of the promoter TATA element
  M5  Cas9 plus ssODN knock-in of the recurrent SCN allele p.Gly214Arg
  M6  prime editing of the same p.Gly214Arg substitution

The M1, M2 and M4 guides come from the authors' published ELANE work; M2 and M4
share a guide, as that work does. The M3, M5 and M6 guides were designed for this
panel and are marked as such in the manifest.

Every guide, PAM, cut position and edit in this module is checked against the
reference sequence in ``tests/fixtures/elane`` when the panel is built, so a
transcription error fails loudly instead of producing a plausible wrong file.

The reads are simulated. They are a ground-truth set for testing analysis
software, not experimental data, and every file this module writes says so in its
sample comment.
"""

from __future__ import annotations

import argparse
import json
from dataclasses import dataclass, field
from pathlib import Path
from typing import Dict, List, Optional, Sequence, Tuple

from tracepulse_dsp.abif_writer import write_abif
from tracepulse_dsp.models import TraceData
from tracepulse_dsp.synthetic import mix_allele_traces

# --- Reference ---------------------------------------------------------------

REFERENCE_NAME = "ELANE_GRCh38_chr19_851800_856700.fa"
REFERENCE_START = 851_800  # 1-based plus-strand coordinate of the first base
CHROMOSOME = "chr19"

EXONS: Tuple[Tuple[int, int], ...] = (
    (852_303, 852_395),
    (852_876, 853_032),
    (853_262, 853_403),
    (855_564, 855_794),
    (855_958, 856_243),
)
CDS_START, CDS_END = 852_329, 856_164

_COMPLEMENT = str.maketrans("ACGTN", "TGCAN")


def reverse_complement(seq: str) -> str:
    return seq.translate(_COMPLEMENT)[::-1]


def find_reference(explicit: Optional[Path] = None) -> Path:
    """Return the path of the ELANE reference FASTA."""
    if explicit is not None:
        return Path(explicit)
    here = Path(__file__).resolve()
    for parent in here.parents:
        candidate = parent / "tests" / "fixtures" / "elane" / REFERENCE_NAME
        if candidate.exists():
            return candidate
    raise FileNotFoundError(f"could not find {REFERENCE_NAME} under tests/fixtures/elane")


def load_reference(path: Optional[Path] = None) -> str:
    lines = find_reference(path).read_text().splitlines()
    return "".join(line.strip() for line in lines if not line.startswith(">")).upper()


class Locus:
    """Plus-strand reference sequence addressed by genomic coordinate."""

    def __init__(self, sequence: str, start: int = REFERENCE_START):
        self.sequence = sequence
        self.start = start

    def slice(self, first: int, last: int) -> str:
        """Return the plus-strand sequence from ``first`` to ``last``, inclusive."""
        return self.sequence[first - self.start : last - self.start + 1]

    def cds_index(self, position: int) -> Optional[int]:
        """Return the 0-based CDS index of a genomic position, or None if not coding."""
        index = 0
        for exon_start, exon_end in EXONS:
            lo, hi = max(exon_start, CDS_START), min(exon_end, CDS_END)
            if lo > hi:
                continue
            if lo <= position <= hi:
                return index + position - lo
            index += hi - lo + 1
        return None

    def codon_of(self, position: int) -> Optional[Tuple[int, int]]:
        """Return (codon number, 1-based position within the codon) for a coding base."""
        cds_index = self.cds_index(position)
        if cds_index is None:
            return None
        return cds_index // 3 + 1, cds_index % 3 + 1


# --- Edits -------------------------------------------------------------------


@dataclass(frozen=True)
class Edit:
    """A change to the plus strand: bases ``first``..``last`` become ``replacement``."""

    first: int
    last: int
    replacement: str
    label: str = ""

    @property
    def length_change(self) -> int:
        return len(self.replacement) - (self.last - self.first + 1)


def substitution(position: int, new_base: str, label: str = "") -> Edit:
    return Edit(position, position, new_base, label)


def deletion(first: int, last: int, label: str = "") -> Edit:
    return Edit(first, last, "", label)


def insertion(after: int, bases: str, label: str = "") -> Edit:
    """Insert ``bases`` between ``after`` and ``after`` + 1, keeping ``after`` in place."""
    return Edit(after, after, "@" + bases, label)


def _apply(locus: Locus, first: int, last: int, edits: Sequence[Edit]) -> str:
    """Return the plus-strand span ``first``..``last`` with ``edits`` applied."""
    pieces: List[str] = []
    cursor = first
    for edit in sorted(edits, key=lambda e: e.first):
        if edit.first < first or edit.last > last:
            raise ValueError(f"edit {edit} falls outside the span {first}-{last}")
        if edit.first < cursor:
            raise ValueError(f"overlapping edits at {edit.first}")
        pieces.append(locus.slice(cursor, edit.first - 1) if edit.first > cursor else "")
        if edit.replacement.startswith("@"):
            pieces.append(locus.slice(edit.first, edit.last) + edit.replacement[1:])
        else:
            pieces.append(edit.replacement)
        cursor = edit.last + 1
    pieces.append(locus.slice(cursor, last))
    return "".join(pieces)


# --- Panel description -------------------------------------------------------


@dataclass(frozen=True)
class Guide:
    """An SpCas9 guide, recorded the way a design file records it."""

    name: str
    protospacer: str
    pam: str
    strand: int  # +1 plus strand, -1 minus strand
    span_start: int  # lowest plus-strand coordinate of the protospacer plus PAM
    cut_after: int  # blunt cut lies between this plus-strand base and the next
    source: str = ""  # where the guide came from, published work or this panel

    def verify(self, locus: Locus) -> None:
        span = locus.slice(self.span_start, self.span_start + 22)
        observed = span if self.strand == 1 else reverse_complement(span)
        expected = self.protospacer + self.pam
        if observed != expected:
            raise AssertionError(
                f"guide {self.name} does not match the reference: {observed} != {expected}"
            )
        expected_cut = self.span_start + 16 if self.strand == 1 else self.span_start + 5
        if self.cut_after != expected_cut:
            raise AssertionError(
                f"guide {self.name} cut position {self.cut_after} should be {expected_cut}"
            )


@dataclass(frozen=True)
class Allele:
    """One allele in a sample, with the frequency it was mixed at."""

    label: str
    frequency: float
    edits: Tuple[Edit, ...] = ()


@dataclass(frozen=True)
class Sample:
    sample_id: str
    module: str
    alleles: Tuple[Allele, ...]
    orientation: str = "forward"
    snr: float = 38.0
    failure_mode: str = "NONE"
    expected_genotype: str = ""
    expected_clone_action: str = ""
    note: str = ""
    seed: int = 11


@dataclass(frozen=True)
class Module:
    key: str
    title: str
    chemistry: str
    guides: Tuple[Guide, ...]
    read_start: int  # plus-strand coordinate where the read begins
    read_length: int
    samples: Tuple[Sample, ...] = ()
    reagents: Dict[str, str] = field(default_factory=dict)
    intent: str = ""


# Coordinates below were taken from the reference and are re-checked by verify().

PUBLISHED = "guide from the authors' published ELANE work"
DESIGNED_HERE = "designed for this panel, not from the published work"

KO_GUIDE = Guide(
    name="ELANE-ex2-g1",
    protospacer="CTGCGCGGAGGCCACTTCTG",
    pam="CGG",
    strand=1,
    span_start=852_953,
    cut_after=852_969,
    source=PUBLISHED,
)

# The two guides that excise the promoter both sit 5' of the coding sequence, and
# the 3' one is the guide the adenine base editor uses as well.
EXCISION_GUIDE_5P = Guide(
    name="ELANE-prom-g1",
    protospacer="GAGGCCGTTGCATTGCCCCA",
    pam="CGG",
    strand=-1,
    span_start=852_237,
    cut_after=852_242,
    source=PUBLISHED,
)

EXCISION_GUIDE_3P = Guide(
    name="ELANE-prom-g2",
    protospacer="GGGCTATAAGAGGAGCCGGG",
    pam="CGG",
    strand=1,
    span_start=852_268,
    cut_after=852_284,
    source=PUBLISHED,
)

ABE_GUIDE = EXCISION_GUIDE_3P

CBE_GUIDE = Guide(
    name="ELANE-ex4-CBE-g1",
    protospacer="CGTGCAGGTGGCCCAGCTGC",
    pam="CGG",
    strand=1,
    span_start=855_593,
    cut_after=855_609,
    source=DESIGNED_HERE,
)

G214R_GUIDE = Guide(
    name="ELANE-ex5-g1",
    protospacer="GTCTGCAACGGGCTAATCCA",
    pam="CGG",
    strand=1,
    span_start=855_979,
    cut_after=855_995,
    source=DESIGNED_HERE,
)

# Positions of the bases each chemistry is aimed at.
KO_CUT = 852_969  # blunt cut in exon 2, between this base and the next
EXCISION_FIRST, EXCISION_LAST = 852_243, 852_284  # the 42 bp the two cuts remove
CBE_TARGET_C = 855_597  # protospacer position 5
CBE_BYSTANDER_C = 855_605  # protospacer position 13, edited at low rate
TATA_FIRST, TATA_LAST = 852_272, 852_277  # the TATAAG element in the promoter
ABE_TARGET_A6 = 852_273  # protospacer position 6
ABE_TARGET_A8 = 852_275  # protospacer position 8
ABE_TARGET_A9 = 852_276  # protospacer position 9
G214R_POSITION = 856_000  # codon 214, base 1


def _kb(position: int) -> str:
    return f"{CHROMOSOME}:{position}"


def build_modules() -> Tuple[Module, ...]:
    """Return the panel: six modules, each with its guides and sample list."""

    ko = Module(
        key="M1_knockout_exon2",
        title="Cas9 knockout at ELANE exon 2",
        chemistry="SpCas9 RNP, single guide",
        guides=(KO_GUIDE,),
        read_start=852_800,
        read_length=480,
        intent=(
            "Biallelic frameshift knockout of ELANE. The cut falls in exon 2, "
            "which carries the N terminus of the mature protease, so a frameshift "
            "here removes the enzyme."
        ),
        samples=(
            Sample(
                "M1_01_WT_control",
                "M1_knockout_exon2",
                (Allele("wild type", 1.0),),
                expected_genotype="unedited wild type",
                expected_clone_action="not a clone, reference control",
                note="untransfected control, the reference read for every M1 sample",
                seed=1101,
            ),
            Sample(
                "M1_02_homozygous_del1",
                "M1_knockout_exon2",
                (Allele("del 1 bp at the cut", 1.0, (deletion(852_969, 852_969, "1 bp deletion at the cut"),)),),
                expected_genotype="homozygous 1 bp deletion, frameshift",
                expected_clone_action="keep",
                seed=1102,
            ),
            Sample(
                "M1_03_heterozygous_del1",
                "M1_knockout_exon2",
                (
                    Allele("wild type", 0.5),
                    Allele("del 1 bp", 0.5, (deletion(852_969, 852_969),)),
                ),
                expected_genotype="heterozygous, one frameshift allele over wild type",
                expected_clone_action="discard, wild-type allele retained",
                seed=1103,
            ),
            Sample(
                "M1_04_compound_het_del1_ins1",
                "M1_knockout_exon2",
                (
                    Allele("del 1 bp", 0.5, (deletion(852_969, 852_969),)),
                    Allele("ins 1 bp (T)", 0.5, (insertion(852_969, "T"),)),
                ),
                expected_genotype="compound heterozygous, two frameshift alleles",
                expected_clone_action="keep",
                note="the two alleles shift the trace in opposite directions",
                seed=1104,
            ),
            Sample(
                "M1_05_compound_het_del5_del11",
                "M1_knockout_exon2",
                (
                    Allele("del 5 bp", 0.5, (deletion(852_966, 852_970),)),
                    Allele("del 11 bp", 0.5, (deletion(852_963, 852_973),)),
                ),
                expected_genotype="compound heterozygous, two frameshift alleles",
                expected_clone_action="keep",
                seed=1105,
            ),
            Sample(
                "M1_06_homozygous_del3_in_frame",
                "M1_knockout_exon2",
                (Allele("del 3 bp, in frame", 1.0, (deletion(852_968, 852_970),)),),
                expected_genotype="homozygous 3 bp deletion, in frame",
                expected_clone_action="discard, in-frame deletion is not a knockout",
                note="the trap case for a knockout screen: fully edited but in frame",
                seed=1106,
            ),
            Sample(
                "M1_07_mosaic_four_alleles",
                "M1_knockout_exon2",
                (
                    Allele("wild type", 0.30),
                    Allele("del 1 bp", 0.30, (deletion(852_969, 852_969),)),
                    Allele("ins 1 bp (T)", 0.20, (insertion(852_969, "T"),)),
                    Allele("del 4 bp", 0.20, (deletion(852_967, 852_970),)),
                ),
                expected_genotype="mosaic, more than two alleles",
                expected_clone_action="discard, not clonal",
                snr=34.0,
                seed=1107,
            ),
            Sample(
                "M1_08_bulk_pool_60pct_indel",
                "M1_knockout_exon2",
                (
                    Allele("wild type", 0.40),
                    Allele("del 1 bp", 0.35, (deletion(852_969, 852_969),)),
                    Allele("del 7 bp", 0.25, (deletion(852_965, 852_971),)),
                ),
                expected_genotype="bulk population, 60 percent indel",
                expected_clone_action="not a clone, editing efficiency readout",
                note="edited pool three days after nucleofection",
                snr=36.0,
                seed=1108,
            ),
            Sample(
                "M1_09_WT_control_reverse",
                "M1_knockout_exon2",
                (Allele("wild type", 1.0),),
                orientation="reverse",
                expected_genotype="unedited wild type",
                expected_clone_action="not a clone, reference control",
                note="reverse primer read of M1_01, for forward and reverse pairing",
                seed=1109,
            ),
            Sample(
                "M1_10_homozygous_del1_reverse",
                "M1_knockout_exon2",
                (Allele("del 1 bp at the cut", 1.0, (deletion(852_969, 852_969),)),),
                orientation="reverse",
                expected_genotype="homozygous 1 bp deletion, frameshift",
                expected_clone_action="keep",
                note="reverse primer read of M1_02",
                seed=1110,
            ),
            Sample(
                "M1_11_failed_read_low_template",
                "M1_knockout_exon2",
                (Allele("wild type", 1.0),),
                failure_mode="LOW_TEMPLATE_CONCENTRATION",
                snr=5.0,
                expected_genotype="not callable",
                expected_clone_action="repeat the read",
                note="too little template, the read should be rejected before it is called",
                seed=1111,
            ),
        ),
    )

    excision = Module(
        key="M2_excision_promoter",
        title="Paired-guide excision of the ELANE promoter",
        chemistry="SpCas9 RNP, two guides 5' of the coding sequence",
        guides=(EXCISION_GUIDE_5P, EXCISION_GUIDE_3P),
        read_start=852_080,
        read_length=560,
        intent=(
            "Shut ELANE off at the promoter rather than editing the protein. The "
            "two cuts lie 42 bp apart and the excised segment carries the TATAAG "
            "element at chr19:852,272-852,277, so both cuts and the joined product "
            "are visible in one read."
        ),
        reagents={
            "excised segment": f"{_kb(EXCISION_FIRST)}-{EXCISION_LAST}, 42 bp",
            "TATA element": f"{_kb(TATA_FIRST)}-{TATA_LAST}, TATAAG",
            "distance from the 3' cut to the ATG": "45 bp",
        },
        samples=(
            Sample(
                "M2_01_WT_control",
                "M2_excision_promoter",
                (Allele("wild type", 1.0),),
                expected_genotype="unedited wild type",
                expected_clone_action="not a clone, reference control",
                seed=1201,
            ),
            Sample(
                "M2_02_homozygous_excision",
                "M2_excision_promoter",
                (
                    Allele(
                        "excision of 42 bp, both cuts joined",
                        1.0,
                        (deletion(EXCISION_FIRST, EXCISION_LAST, "promoter segment excised"),),
                    ),
                ),
                expected_genotype="homozygous promoter excision",
                expected_clone_action="keep, confirm loss of expression",
                seed=1202,
            ),
            Sample(
                "M2_03_heterozygous_excision",
                "M2_excision_promoter",
                (
                    Allele("wild type", 0.5),
                    Allele("excision of 42 bp", 0.5, (deletion(EXCISION_FIRST, EXCISION_LAST),)),
                ),
                expected_genotype="heterozygous excision over wild type",
                expected_clone_action="discard, wild-type allele retained",
                seed=1203,
            ),
            Sample(
                "M2_04_excision_plus_indel",
                "M2_excision_promoter",
                (
                    Allele("excision of 42 bp", 0.40, (deletion(EXCISION_FIRST, EXCISION_LAST),)),
                    Allele(
                        "del 1 bp at the 5' cut only",
                        0.35,
                        (deletion(EXCISION_GUIDE_5P.cut_after, EXCISION_GUIDE_5P.cut_after),),
                    ),
                    Allele("wild type", 0.25),
                ),
                expected_genotype="mixed, excision and single-cut indel",
                expected_clone_action="discard, not clonal",
                note="the usual paired-guide outcome: only one cut repaired in some alleles",
                snr=35.0,
                seed=1204,
            ),
            Sample(
                "M2_05_single_cut_indels_only",
                "M2_excision_promoter",
                (
                    Allele(
                        "del 4 bp at the 3' cut",
                        0.45,
                        (deletion(EXCISION_GUIDE_3P.cut_after - 2, EXCISION_GUIDE_3P.cut_after + 1),),
                    ),
                    Allele(
                        "del 1 bp at the 5' cut",
                        0.30,
                        (deletion(EXCISION_GUIDE_5P.cut_after, EXCISION_GUIDE_5P.cut_after),),
                    ),
                    Allele("wild type", 0.25),
                ),
                expected_genotype="mixed, both cuts repaired separately, no excision",
                expected_clone_action="discard, not clonal and the segment is retained",
                note="the pair fired but the excision never formed, which must not be read as one",
                snr=35.0,
                seed=1205,
            ),
        ),
    )

    cbe = Module(
        key="M3_cbe_exon4_stop",
        title="Cytosine base editing, CAG to TAG at Gln134",
        chemistry="BE4max, SpCas9 nickase",
        guides=(CBE_GUIDE,),
        read_start=855_450,
        read_length=480,
        intent=(
            "Silence ELANE without a double-strand break. The target C sits at "
            "protospacer position 5 and is the only C in positions 4 to 8, so the "
            "C to T conversion can be read off one position."
        ),
        reagents={
            "target base": f"{_kb(CBE_TARGET_C)} C>T, protospacer position 5",
            "bystander base": f"{_kb(CBE_BYSTANDER_C)} C>T, protospacer position 13",
        },
        samples=(
            Sample(
                "M3_01_WT_control",
                "M3_cbe_exon4_stop",
                (Allele("wild type", 1.0),),
                expected_genotype="unedited wild type",
                expected_clone_action="not a clone, reference control",
                seed=1301,
            ),
            Sample(
                "M3_02_edited_100pct",
                "M3_cbe_exon4_stop",
                (
                    Allele(
                        "C>T on both alleles",
                        1.0,
                        (substitution(CBE_TARGET_C, "T", "CAG>TAG"),),
                    ),
                ),
                expected_genotype="homozygous premature stop at codon 134",
                expected_clone_action="keep",
                seed=1302,
            ),
            Sample(
                "M3_03_edited_75pct",
                "M3_cbe_exon4_stop",
                (
                    Allele("C>T", 0.75, (substitution(CBE_TARGET_C, "T"),)),
                    Allele("wild type", 0.25),
                ),
                expected_genotype="bulk population, 75 percent C to T",
                expected_clone_action="not a clone, editing efficiency readout",
                seed=1303,
            ),
            Sample(
                "M3_04_edited_50pct",
                "M3_cbe_exon4_stop",
                (
                    Allele("C>T", 0.50, (substitution(CBE_TARGET_C, "T"),)),
                    Allele("wild type", 0.50),
                ),
                expected_genotype="heterozygous stop, or a 50 percent pool",
                expected_clone_action="discard as a clone, wild-type allele retained",
                seed=1304,
            ),
            Sample(
                "M3_05_edited_25pct",
                "M3_cbe_exon4_stop",
                (
                    Allele("C>T", 0.25, (substitution(CBE_TARGET_C, "T"),)),
                    Allele("wild type", 0.75),
                ),
                expected_genotype="bulk population, 25 percent C to T",
                expected_clone_action="not a clone, editing efficiency readout",
                seed=1305,
            ),
            Sample(
                "M3_06_edited_10pct",
                "M3_cbe_exon4_stop",
                (
                    Allele("C>T", 0.10, (substitution(CBE_TARGET_C, "T"),)),
                    Allele("wild type", 0.90),
                ),
                expected_genotype="bulk population, 10 percent C to T",
                expected_clone_action="not a clone, near the limit of the read",
                note="tests the low end, where a shoulder is easy to miss",
                seed=1306,
            ),
            Sample(
                "M3_07_edited_with_bystander",
                "M3_cbe_exon4_stop",
                (
                    Allele(
                        "C>T at both target and bystander",
                        0.30,
                        (
                            substitution(CBE_TARGET_C, "T"),
                            substitution(CBE_BYSTANDER_C, "T"),
                        ),
                    ),
                    Allele("C>T at the target only", 0.45, (substitution(CBE_TARGET_C, "T"),)),
                    Allele("wild type", 0.25),
                ),
                expected_genotype="bulk population, 75 percent target editing with a bystander",
                expected_clone_action="not a clone, editing efficiency readout",
                note="the bystander must be reported separately from the target C",
                seed=1307,
            ),
        ),
    )

    abe = Module(
        key="M4_abe_tata_box",
        title="Adenine base editing of the ELANE promoter TATA element",
        chemistry="ABE8e, SpCas9 nickase",
        guides=(ABE_GUIDE,),
        read_start=852_120,
        read_length=480,
        intent=(
            "Silence ELANE without cutting, by converting the adenines of the "
            "TATAAG element at chr19:852,272-852,277. The guide is the same one "
            "used as the 3' guide of the excision pair, and ABE8e converts more "
            "than one A in an A-rich window, so the products are a mixture of "
            "single, double and triple conversions."
        ),
        reagents={
            "TATA element": f"{_kb(TATA_FIRST)}-{TATA_LAST}, TATAAG",
            "target adenines": (
                f"protospacer positions 6, 8 and 9: {_kb(ABE_TARGET_A6)}, "
                f"{_kb(ABE_TARGET_A8)}, {_kb(ABE_TARGET_A9)}"
            ),
            "intended outcome": "TATAAG read as TGTGGG when all three convert",
        },
        samples=(
            Sample(
                "M4_01_WT_control",
                "M4_abe_tata_box",
                (Allele("wild type", 1.0),),
                expected_genotype="unedited wild type",
                expected_clone_action="not a clone, reference control",
                seed=1401,
            ),
            Sample(
                "M4_02_all_three_converted",
                "M4_abe_tata_box",
                (
                    Allele(
                        "A6, A8 and A9 all converted",
                        1.0,
                        (
                            substitution(ABE_TARGET_A6, "G", "A6>G"),
                            substitution(ABE_TARGET_A8, "G", "A8>G"),
                            substitution(ABE_TARGET_A9, "G", "A9>G"),
                        ),
                    ),
                ),
                expected_genotype="homozygous TATA element disrupted at all three adenines",
                expected_clone_action="keep, confirm loss of expression",
                seed=1402,
            ),
            Sample(
                "M4_03_mixed_products_high",
                "M4_abe_tata_box",
                (
                    Allele(
                        "A6, A8 and A9 converted",
                        0.45,
                        (
                            substitution(ABE_TARGET_A6, "G"),
                            substitution(ABE_TARGET_A8, "G"),
                            substitution(ABE_TARGET_A9, "G"),
                        ),
                    ),
                    Allele(
                        "A6 and A8 converted",
                        0.30,
                        (
                            substitution(ABE_TARGET_A6, "G"),
                            substitution(ABE_TARGET_A8, "G"),
                        ),
                    ),
                    Allele("A6 converted only", 0.15, (substitution(ABE_TARGET_A6, "G"),)),
                    Allele("wild type", 0.10),
                ),
                expected_genotype="bulk population, 90 percent conversion at A6 and less at A8 and A9",
                expected_clone_action="not a clone, editing efficiency readout",
                note="the per-position pattern ABE8e usually gives on an A-rich window",
                seed=1403,
            ),
            Sample(
                "M4_04_mixed_products_mid",
                "M4_abe_tata_box",
                (
                    Allele(
                        "A6 and A8 converted",
                        0.30,
                        (
                            substitution(ABE_TARGET_A6, "G"),
                            substitution(ABE_TARGET_A8, "G"),
                        ),
                    ),
                    Allele("A6 converted only", 0.20, (substitution(ABE_TARGET_A6, "G"),)),
                    Allele("wild type", 0.50),
                ),
                expected_genotype="bulk population, 50 percent conversion at A6, 30 percent at A8",
                expected_clone_action="not a clone, editing efficiency readout",
                seed=1404,
            ),
            Sample(
                "M4_05_mixed_products_low",
                "M4_abe_tata_box",
                (
                    Allele(
                        "A6 and A8 converted",
                        0.10,
                        (
                            substitution(ABE_TARGET_A6, "G"),
                            substitution(ABE_TARGET_A8, "G"),
                        ),
                    ),
                    Allele("A6 converted only", 0.15, (substitution(ABE_TARGET_A6, "G"),)),
                    Allele("wild type", 0.75),
                ),
                expected_genotype="bulk population, 25 percent conversion at A6, 10 percent at A8",
                expected_clone_action="not a clone, near the limit of the read",
                seed=1405,
            ),
            Sample(
                "M4_06_heterozygous_full_conversion",
                "M4_abe_tata_box",
                (
                    Allele(
                        "A6, A8 and A9 converted on one allele",
                        0.50,
                        (
                            substitution(ABE_TARGET_A6, "G"),
                            substitution(ABE_TARGET_A8, "G"),
                            substitution(ABE_TARGET_A9, "G"),
                        ),
                    ),
                    Allele("wild type", 0.50),
                ),
                expected_genotype="heterozygous TATA element disruption",
                expected_clone_action="discard as a clone, wild-type promoter retained",
                seed=1406,
            ),
        ),
    )

    hdr = Module(
        key="M5_hdr_G214R",
        title="ssODN knock-in of the SCN allele p.Gly214Arg",
        chemistry="SpCas9 RNP with a 100 nt ssODN donor",
        guides=(G214R_GUIDE,),
        read_start=855_820,
        read_length=480,
        intent=(
            "Build an isogenic SCN model by installing c.640G>A, p.Gly214Arg "
            "(G185R in the legacy numbering that omits the propeptide). The edit "
            "destroys the CGG PAM, so the repaired allele is not cut again."
        ),
        reagents={
            "edit": f"{_kb(G214R_POSITION)} G>A, c.640G>A, p.Gly214Arg",
            "cut to edit distance": "5 bp",
            "donor": "100 nt ssODN centred on the cut, 50 nt of homology each side",
            "ssODN sense 5'-3'": (
                "CTGCCTCCACAGGGGGACTCCGGCAGCCCCTTGGTCTGCAACGGGCTAATCCACAGA"
                "ATTGCCTCCTTCGTCCGGGGAGGCTGCGCCTCAGGGCTCTACC"
            ),
            "ssODN antisense 5'-3'": (
                "GGTAGAGCCCTGAGGCGCAGCCTCCCCGGACGAAGGAGGCAATTCTGTGGATTAGCC"
                "CGTTGCAGACCAAGGGGCTGCCGGAGTCCCCCTGTGGAGGCAG"
            ),
        },
        samples=(
            Sample(
                "M5_01_WT_control",
                "M5_hdr_G214R",
                (Allele("wild type", 1.0),),
                expected_genotype="unedited wild type",
                expected_clone_action="not a clone, reference control",
                seed=1501,
            ),
            Sample(
                "M5_02_homozygous_knockin",
                "M5_hdr_G214R",
                (
                    Allele(
                        "c.640G>A on both alleles",
                        1.0,
                        (substitution(G214R_POSITION, "A", "c.640G>A"),),
                    ),
                ),
                expected_genotype="homozygous p.Gly214Arg",
                expected_clone_action="keep",
                seed=1502,
            ),
            Sample(
                "M5_03_heterozygous_knockin",
                "M5_hdr_G214R",
                (
                    Allele("c.640G>A", 0.5, (substitution(G214R_POSITION, "A"),)),
                    Allele("wild type", 0.5),
                ),
                expected_genotype="heterozygous p.Gly214Arg",
                expected_clone_action="keep, this is the patient genotype",
                note="SCN is dominant, so the heterozygote is the model that is wanted",
                seed=1503,
            ),
            Sample(
                "M5_04_knockin_with_indel",
                "M5_hdr_G214R",
                (
                    Allele("c.640G>A", 0.30, (substitution(G214R_POSITION, "A"),)),
                    Allele("del 1 bp at the cut", 0.40, (deletion(855_995, 855_995),)),
                    Allele("wild type", 0.30),
                ),
                expected_genotype="mixed, knock-in over an indel allele",
                expected_clone_action="discard, the second allele carries an indel",
                note="the common failure: one allele takes the donor, the other takes an indel",
                snr=35.0,
                seed=1504,
            ),
            Sample(
                "M5_05_knockin_10pct_pool",
                "M5_hdr_G214R",
                (
                    Allele("c.640G>A", 0.10, (substitution(G214R_POSITION, "A"),)),
                    Allele("del 1 bp at the cut", 0.25, (deletion(855_995, 855_995),)),
                    Allele("wild type", 0.65),
                ),
                expected_genotype="bulk population, 10 percent knock-in",
                expected_clone_action="not a clone, screen more clones",
                note="typical ssODN yield in a pool before single-cell cloning",
                snr=35.0,
                seed=1505,
            ),
        ),
    )

    prime = Module(
        key="M6_prime_G214R",
        title="Prime editing of the same p.Gly214Arg substitution",
        chemistry="PE3, pegRNA with a 13 nt PBS and a 16 nt RT template",
        guides=(G214R_GUIDE,),
        read_start=855_820,
        read_length=480,
        intent=(
            "Install c.640G>A with no double-strand break and no donor, for a "
            "side by side comparison with the ssODN samples at the same base."
        ),
        reagents={
            "edit": f"{_kb(G214R_POSITION)} G>A, c.640G>A, p.Gly214Arg",
            "nick": f"{_kb(G214R_GUIDE.cut_after)}, plus strand, 5 nt 5' of the edit",
            "PBS": "13 nt, ATTAGCCCGTTGC",
            "RT template": (
                "16 nt, GGAGGCAATTCTGTGG, which places the edit 5 nt from the nick "
                "and leaves 11 nt of homology beyond it"
            ),
            "pegRNA 3' extension 5'-3'": "GGAGGCAATTCTGTGGATTAGCCCGTTGC",
            "PE3 nicking guide": (
                "CCCTGTGGAGGCAGACAAGG TGG, minus strand, nick at chr19:855942, "
                "53 nt from the pegRNA nick"
            ),
        },
        samples=(
            Sample(
                "M6_01_WT_control",
                "M6_prime_G214R",
                (Allele("wild type", 1.0),),
                expected_genotype="unedited wild type",
                expected_clone_action="not a clone, reference control",
                seed=1601,
            ),
            Sample(
                "M6_02_precise_edit_50pct",
                "M6_prime_G214R",
                (
                    Allele("c.640G>A", 0.50, (substitution(G214R_POSITION, "A"),)),
                    Allele("wild type", 0.50),
                ),
                expected_genotype="heterozygous p.Gly214Arg",
                expected_clone_action="keep, this is the patient genotype",
                seed=1602,
            ),
            Sample(
                "M6_03_precise_edit_homozygous",
                "M6_prime_G214R",
                (Allele("c.640G>A", 1.0, (substitution(G214R_POSITION, "A"),)),),
                expected_genotype="homozygous p.Gly214Arg",
                expected_clone_action="keep",
                seed=1603,
            ),
            Sample(
                "M6_04_edit_plus_pe3_indel",
                "M6_prime_G214R",
                (
                    Allele("c.640G>A", 0.30, (substitution(G214R_POSITION, "A"),)),
                    Allele("del 1 bp at the nick", 0.15, (deletion(855_995, 855_995),)),
                    Allele("wild type", 0.55),
                ),
                expected_genotype="bulk population, 30 percent precise edit, 15 percent indel",
                expected_clone_action="not a clone, editing efficiency readout",
                note="the PE3 nicking guide raises indels, which must be reported apart from the edit",
                snr=36.0,
                seed=1604,
            ),
            Sample(
                "M6_05_edit_10pct_pool",
                "M6_prime_G214R",
                (
                    Allele("c.640G>A", 0.10, (substitution(G214R_POSITION, "A"),)),
                    Allele("wild type", 0.90),
                ),
                expected_genotype="bulk population, 10 percent precise edit",
                expected_clone_action="not a clone, screen more clones",
                seed=1605,
            ),
        ),
    )

    return (ko, excision, cbe, abe, hdr, prime)


# --- Building the reads ------------------------------------------------------


def verify_panel(locus: Locus, modules: Sequence[Module]) -> None:
    """Check every guide and every intended base against the reference."""
    for module in modules:
        for guide in module.guides:
            guide.verify(locus)

    if locus.slice(CBE_TARGET_C, CBE_TARGET_C) != "C":
        raise AssertionError("the CBE target is not a C in the reference")
    if locus.slice(CBE_BYSTANDER_C, CBE_BYSTANDER_C) != "C":
        raise AssertionError("the CBE bystander is not a C in the reference")
    for position in (ABE_TARGET_A6, ABE_TARGET_A8, ABE_TARGET_A9):
        if locus.slice(position, position) != "A":
            raise AssertionError(f"the ABE target at {position} is not an A")
    if locus.slice(TATA_FIRST, TATA_LAST) != "TATAAG":
        raise AssertionError("the promoter TATA element is not TATAAG in the reference")
    if not TATA_FIRST <= ABE_TARGET_A6 <= TATA_LAST:
        raise AssertionError("the first ABE target is outside the TATA element")
    if ABE_GUIDE is not EXCISION_GUIDE_3P:
        raise AssertionError("the ABE guide should be the 3' guide of the excision pair")
    if not (EXCISION_FIRST == EXCISION_GUIDE_5P.cut_after + 1
            and EXCISION_LAST == EXCISION_GUIDE_3P.cut_after):
        raise AssertionError("the excised segment does not run between the two cuts")
    if not (TATA_FIRST >= EXCISION_FIRST and TATA_LAST <= EXCISION_LAST):
        raise AssertionError("the excised segment does not contain the TATA element")
    if KO_CUT != KO_GUIDE.cut_after:
        raise AssertionError("the knockout cut does not match its guide")
    if not (EXONS[1][0] <= KO_CUT <= EXONS[1][1]):
        raise AssertionError("the knockout cut is not inside exon 2")
    if locus.cds_index(KO_CUT) is None:
        raise AssertionError("the knockout cut is not in coding sequence")
    if locus.slice(G214R_POSITION, G214R_POSITION + 2) != "GGA":
        raise AssertionError("codon 214 is not GGA in the reference")
    if locus.codon_of(G214R_POSITION) != (214, 1):
        raise AssertionError("the p.Gly214Arg position is not codon 214 base 1")
    if locus.codon_of(CBE_TARGET_C) != (134, 1):
        raise AssertionError("the CBE target is not codon 134 base 1")
    if locus.slice(855_999, 856_001) != "CGG":
        raise AssertionError("the PAM used for the knock-in guide is not CGG")


def build_read(locus: Locus, module: Module, allele: Allele) -> str:
    """Return the read sequence for one allele of one sample."""
    # Build a span longer than the read so that deletions pull real downstream
    # sequence into the read instead of running off the end.
    pad = 400 + module.read_length
    span = _apply(locus, module.read_start, module.read_start + pad, allele.edits)
    read = span[: module.read_length]
    if len(read) != module.read_length:
        raise ValueError(f"read for {allele.label} is short: {len(read)}")
    return read


def build_trace(locus: Locus, module: Module, sample: Sample) -> TraceData:
    total = sum(allele.frequency for allele in sample.alleles)
    if abs(total - 1.0) > 1e-9:
        raise ValueError(f"{sample.sample_id}: allele frequencies sum to {total}")

    reads: List[Tuple[str, float]] = []
    for allele in sample.alleles:
        read = build_read(locus, module, allele)
        if sample.orientation == "reverse":
            read = reverse_complement(read)
        reads.append((read, allele.frequency))

    metadata = {
        "simulated": True,
        "comment": (
            "Simulated Sanger read from the TracePulse ELANE benchmark panel. "
            "Not experimental data."
        ),
        "module": module.key,
        "chemistry": module.chemistry,
        "orientation": sample.orientation,
        "guides": [guide.name for guide in module.guides],
        "ground_truth_alleles": {
            allele.label: allele.frequency for allele in sample.alleles
        },
        "expected_genotype": sample.expected_genotype,
        "expected_clone_action": sample.expected_clone_action,
    }
    return mix_allele_traces(
        reads,
        sample_id=sample.sample_id,
        seed=sample.seed,
        snr=sample.snr,
        failure_mode=sample.failure_mode,
        metadata=metadata,
    )


def _guide_record(locus: Locus, guide: Guide) -> Dict[str, object]:
    return {
        "name": guide.name,
        "protospacer_5_to_3": guide.protospacer,
        "pam": guide.pam,
        "strand": "+" if guide.strand == 1 else "-",
        "protospacer_span": (
            f"{_kb(guide.span_start)}-{guide.span_start + 19}"
            if guide.strand == 1
            else f"{_kb(guide.span_start + 3)}-{guide.span_start + 22}"
        ),
        "pam_span": (
            f"{_kb(guide.span_start + 20)}-{guide.span_start + 22}"
            if guide.strand == 1
            else f"{_kb(guide.span_start)}-{guide.span_start + 2}"
        ),
        "blunt_cut_between": f"{_kb(guide.cut_after)} and {guide.cut_after + 1}",
        "gc_fraction": round(
            (guide.protospacer.count("G") + guide.protospacer.count("C")) / 20, 2
        ),
        "source": guide.source,
    }


def _sample_record(locus: Locus, module: Module, sample: Sample) -> Dict[str, object]:
    alleles = []
    for allele in sample.alleles:
        edits = [
            {
                "span": f"{_kb(edit.first)}-{edit.last}",
                "replacement": edit.replacement.lstrip("@") or "(deleted)",
                "length_change": edit.length_change,
                "label": edit.label,
            }
            for edit in allele.edits
        ]
        alleles.append(
            {
                "label": allele.label,
                "frequency": allele.frequency,
                "edits": edits,
            }
        )
    return {
        "sample_id": sample.sample_id,
        "file": f"{module.key}/{sample.sample_id}.ab1",
        "orientation": sample.orientation,
        "read_span": f"{_kb(module.read_start)}-{module.read_start + module.read_length - 1}",
        "signal_to_noise_target": sample.snr,
        "failure_mode": sample.failure_mode,
        "alleles": alleles,
        "expected_genotype": sample.expected_genotype,
        "expected_clone_action": sample.expected_clone_action,
        "note": sample.note,
    }


def write_panel(out_dir: Path, reference: Optional[Path] = None) -> Dict[str, object]:
    """Write every .ab1 file and the manifest, and return the manifest."""
    locus = Locus(load_reference(reference))
    modules = build_modules()
    verify_panel(locus, modules)

    out_dir = Path(out_dir)
    manifest: Dict[str, object] = {
        "panel": "TracePulse ELANE benchmark panel",
        "status": "simulated reads, not experimental data",
        "gene": {
            "symbol": "ELANE",
            "ensembl_gene": "ENSG00000197561",
            "transcript": "ENST00000263621",
            "assembly": "GRCh38",
            "reference_fasta": REFERENCE_NAME,
            "reference_span": f"{_kb(REFERENCE_START)}-{REFERENCE_START + len(locus.sequence) - 1}",
        },
        "modules": [],
    }

    for module in modules:
        module_dir = out_dir / module.key
        module_dir.mkdir(parents=True, exist_ok=True)
        records = []
        for sample in module.samples:
            trace = build_trace(locus, module, sample)
            write_abif(trace, module_dir / f"{sample.sample_id}.ab1")
            records.append(_sample_record(locus, module, sample))
        manifest["modules"].append(  # type: ignore[union-attr]
            {
                "key": module.key,
                "title": module.title,
                "chemistry": module.chemistry,
                "intent": module.intent,
                "guides": [_guide_record(locus, guide) for guide in module.guides],
                "reagents": module.reagents,
                "read_span": f"{_kb(module.read_start)}-{module.read_start + module.read_length - 1}",
                "read_length": module.read_length,
                "samples": records,
            }
        )

    (out_dir / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n")
    return manifest


def main(argv: Optional[Sequence[str]] = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--out",
        default="tests/fixtures/elane",
        help="directory the panel is written to",
    )
    parser.add_argument("--reference", default=None, help="path to the ELANE reference FASTA")
    args = parser.parse_args(argv)

    manifest = write_panel(
        Path(args.out), Path(args.reference) if args.reference else None
    )
    total = sum(len(module["samples"]) for module in manifest["modules"])  # type: ignore[index]
    print(f"wrote {total} reads across {len(manifest['modules'])} modules to {args.out}")  # type: ignore[arg-type]
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
