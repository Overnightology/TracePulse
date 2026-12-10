TracePulse example: Base editing · CBE stop codon

These are simulated reads with a known allele composition, generated for testing.
They are not experimental data.

Silence ELANE without a double-strand break. The target C sits at protospacer position 5 and is the only C in positions 4 to 8, so the C to T conversion can be read off one position.

Enter these settings on the New analysis page:
  Reference:          M3_01_WT_control.ab1
  Edited samples:     every other .ab1 file in this folder
  Clone or pool:      Pool of edited cells
  sgRNA:              CGTGCAGGTGGCCCAGCTGC
  Editing type:       Base editing
  Editor:             CBE
  Window:             4 to 8
  Species:            Human
  Gene or transcript: ENST00000263621
