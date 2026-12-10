TracePulse example: Base editing · ABE promoter

These are simulated reads with a known allele composition, generated for testing.
They are not experimental data.

Silence ELANE without cutting, by converting the adenines of the TATAAG element at chr19:852,272-852,277. The guide is the same one used as the 3' guide of the excision pair, and ABE8e converts more than one A in an A-rich window, so the products are a mixture of single, double and triple conversions.

Enter these settings on the New analysis page:
  Reference:          M4_01_WT_control.ab1
  Edited samples:     every other .ab1 file in this folder
  Clone or pool:      Pool of edited cells
  sgRNA:              GGGCTATAAGAGGAGCCGGG
  Editing type:       Base editing
  Editor:             ABE
  Window:             4 to 9
  Species:            Human
  Gene or transcript: ENST00000263621
