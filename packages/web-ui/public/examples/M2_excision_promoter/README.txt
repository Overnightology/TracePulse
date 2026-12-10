TracePulse example: Knockout · paired-guide excision

These are simulated reads with a known allele composition, generated for testing.
They are not experimental data.

Shut ELANE off at the promoter rather than editing the protein. The two cuts lie 42 bp apart and the excised segment carries the TATAAG element at chr19:852,272-852,277, so both cuts and the joined product are visible in one read.

Enter these settings on the New analysis page:
  Reference:          M2_01_WT_control.ab1
  Edited samples:     every other .ab1 file in this folder
  Clone or pool:      Single-cell derived clone
  sgRNA:              GAGGCCGTTGCATTGCCCCA
  Second sgRNA:       GGGCTATAAGAGGAGCCGGG
  Editing type:       Knockout
  Species:            Human
  Gene or transcript: ENST00000263621
