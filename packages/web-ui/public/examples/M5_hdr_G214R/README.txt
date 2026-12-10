TracePulse example: HDR knock-in · p.Gly214Arg

These are simulated reads with a known allele composition, generated for testing.
They are not experimental data.

Build an isogenic SCN model by installing c.640G>A, p.Gly214Arg (G185R in the legacy numbering that omits the propeptide). The edit destroys the CGG PAM, so the repaired allele is not cut again.

Enter these settings on the New analysis page:
  Reference:          M5_01_WT_control.ab1
  Edited samples:     every other .ab1 file in this folder
  Clone or pool:      Single-cell derived clone
  sgRNA:              GTCTGCAACGGGCTAATCCA
  Editing type:       HDR
  Donor ssODN:        CTGCCTCCACAGGGGGACTCCGGCAGCCCCTTGGTCTGCAACGGGCTAATCCACAGAATTGCCTCCTTCGTCCGGGGAGGCTGCGCCTCAGGGCTCTACC
  Species:            Human
  Gene or transcript: ENST00000263621
