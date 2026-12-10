# ELANE benchmark panel

Thirty-nine simulated Sanger reads at human *ELANE* with a known allele composition,
covering the chemistries used in *ELANE* gene therapy and severe congenital
neutropenia (SCN) work: nuclease knockout, paired-guide excision of the promoter,
adenine base editing of the promoter TATA element, cytosine base editing to a stop
codon, ssODN knock-in and prime editing.

**These reads are simulated. They are a ground-truth set for testing analysis
software and they are not experimental data.** Every `.ab1` file carries that
statement in its sample comment (`CMNT1`). Do not report them as sequencing
results, and do not use them to make a claim about a real cell line or patient.

Files are plain ABIF v1.01 and open in any chromatogram viewer or analysis tool
(Sanger analysis packages, SnapGene, Chromas, Benchling, ICE, TIDE, DECODR,
EditR and so on), so the same panel can be run through several tools and the
answers compared against the same ground truth.

## Locus

| | |
|---|---|
| Gene | *ELANE*, ENSG00000197561 |
| Transcript | ENST00000263621, 5 exons, plus strand, 267 aa |
| Assembly | GRCh38 |
| Reference | `ELANE_GRCh38_chr19_851800_856700.fa`, chr19:851,800-856,700, retrieved from Ensembl |
| CDS | chr19:852,329-856,164, ATG at chr19:852,329-852,331 |

All coordinates below are GRCh38 plus-strand coordinates.

## Guides and edits

| Module | Chemistry | Protospacer (5'-3') | PAM | Strand | Cut or target | Source |
|---|---|---|---|---|---|---|
| M1 | SpCas9 RNP, exon 2 | `CTGCGCGGAGGCCACTTCTG` | CGG | + | blunt cut chr19:852,969/852,970 | published |
| M2 | SpCas9 RNP, promoter, 5' guide | `GAGGCCGTTGCATTGCCCCA` | CGG | − | cut chr19:852,242/852,243 | published |
| M2 | SpCas9 RNP, promoter, 3' guide | `GGGCTATAAGAGGAGCCGGG` | CGG | + | cut chr19:852,284/852,285, excising 42 bp | published |
| M3 | BE4max (CBE) | `CGTGCAGGTGGCCCAGCTGC` | CGG | + | C at chr19:855,597, position 5; c.400C>T, p.Gln134* | designed here |
| M4 | ABE8e | `GGGCTATAAGAGGAGCCGGG` | CGG | + | A at positions 6, 8 and 9: chr19:852,273, 852,275, 852,276 | published |
| M5 | SpCas9 RNP + 100 nt ssODN | `GTCTGCAACGGGCTAATCCA` | CGG | + | cut chr19:855,995/855,996; installs c.640G>A | designed here |
| M6 | PE3 | `GTCTGCAACGGGCTAATCCA` | CGG | + | nick chr19:855,995; installs c.640G>A | designed here |

"Published" means the guide comes from the authors' prior *ELANE* gene therapy
work. The other three were designed for this panel and are marked as such in the
manifest, so nothing here is misattributed.

### The promoter modules

M2 and M4 share the `GGGCTATAAGAGGAGCCGGG` guide, and both act on the promoter
rather than on the protein. The guide sits on the TATAAG element at
chr19:852,272-852,277, 45 bp 5' of the ATG:

```
chr19  852260  CCAGCACAGGGCTATAAGAGGAGCCGGGCG
                        ^^^^^^ TATAAG
protospacer        GGGCTATAAGAGGAGCCGGG  CGG
position           1234567890
                       ^ ^^        A6 852,273  A8 852,275  A9 852,276
```

M2 removes the 42 bp between the two cuts, chr19:852,243-852,284, which takes the
TATA element with it. M4 converts the adenines of that element instead, and
because ABE8e edits more than one A in an A-rich window the products are a
mixture: A6 alone, A6 with A8, and all three together. Fully converted, TATAAG
reads as TGTGGG.

### The coding modules

`c.640G>A, p.Gly214Arg` is the recurrent SCN allele, reported as G185R in the
legacy numbering that omits the 29-residue signal and propeptide. The edit
destroys the CGG PAM at chr19:855,999-856,001, so a repaired allele is not cut
again. M5 and M6 install the same base by two chemistries, which makes their
outputs directly comparable.

The M3 target cytosine is the only C in positions 4 to 8 of its protospacer, so
the conversion can be read from a single position.

ssODN (sense, 100 nt, 50 nt of homology each side of the cut):

```
CTGCCTCCACAGGGGGACTCCGGCAGCCCCTTGGTCTGCAACGGGCTAATCCACAGAATTGCCTCCTTCGTCCGGGGAGGCTGCGCCTCAGGGCTCTACC
```

pegRNA: spacer `GTCTGCAACGGGCTAATCCA`, 3' extension `GGAGGCAATTCTGTGGATTAGCCCGTTGC`
(16 nt RT template plus 13 nt PBS). PE3 nicking guide `CCCTGTGGAGGCAGACAAGG` TGG,
minus strand, nick at chr19:855,942.

## What each module contains

| Module | Reads | Read span | Covers |
|---|---|---|---|
| `M1_knockout_exon2` | 11 | 480 b | wild type, homozygous and compound heterozygous frameshifts, an in-frame 3 bp deletion, a four-allele mosaic, a 60 percent bulk pool, a forward and reverse pair, and one read that failed for lack of template |
| `M2_excision_promoter` | 5 | 560 b | homozygous and heterozygous 42 bp excision, excision mixed with a single-cut indel, and one sample where both cuts were repaired separately and no excision formed |
| `M3_cbe_exon4_stop` | 7 | 480 b | 0, 10, 25, 50, 75 and 100 percent C to T, and one sample with a bystander C |
| `M4_abe_tata_box` | 6 | 480 b | wild type, all three adenines converted, three graded mixtures of single, double and triple conversion products, and a heterozygous clone |
| `M5_hdr_G214R` | 5 | 480 b | homozygous and heterozygous knock-in, knock-in over an indel allele, and a 10 percent pool |
| `M6_prime_G214R` | 5 | 480 b | precise edit at 10, 50 and 100 percent, and a precise edit mixed with a PE3 indel |

`manifest.json` holds the full ground truth for every read: the guides with their
provenance, the edit coordinates, every allele with the frequency it was mixed at,
the read span, and the genotype and clone decision the read should support. The
first read in each module is the untransfected control and is the reference read
for that module.

## How the reads were made

Each allele is built from the reference sequence with its edits applied, then cut
to the read length, so a deletion pulls real downstream sequence into the read
rather than shortening it. The alleles are rendered on one peak grid and summed
by frequency, and the base calls and quality values are re-derived from the
mixture, so a 50:50 position reads as an IUPAC code with a low quality value. The
traces carry Gaussian peaks with variable spacing, 1-4 percent spectral cross-talk
between dye channels, baseline drift and instrument noise, the way a capillary
instrument does. One read simulates a low-template failure.

Rebuild the panel with:

```bash
python -m tracepulse_dsp.elane_panel --out tests/fixtures/elane
```

The build re-checks every protospacer, PAM, cut position and target base against
the reference FASTA, confirms that the excised segment runs between the two cuts
and contains the TATA element, and fails rather than writing a file if any of
them has drifted.

## Limits

The reads are a model of a capillary trace, not a resampling of real ones. They
carry no dye blobs, no mixed template from a second locus, no primer dimer and no
mobility shift, and quality values are drawn from the mixture rather than from a
basecaller. A tool that does well here still has to be shown to work on real
reads from the bench, against an orthogonal measurement such as amplicon
sequencing.

One read is worth knowing about before it surprises anyone.
`M2_05_single_cut_indels_only` carries a 4 bp deletion at the 3' cut and a 1 bp
deletion at the 5' cut, with no excision. Decomposing it from the 5' cut, as a
single-guide analysis does, recovers the 1 bp deletion and folds the 4 bp deletion
at the far cut into the unedited fraction. That is a property of decomposing a
paired-guide read from one anchor, and the read is in the panel so that the
behaviour is measured rather than assumed.
