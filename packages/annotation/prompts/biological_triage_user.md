# Sample {{SAMPLE_ID}} · {{GENE_SYMBOL}} ({{TRANSCRIPT_ID}}, UniProt {{UNIPROT_ACCESSION}})

The the quality gate passed this read. Everything TracePulse computed for it is in the JSON below:
read quality, the indel mixture, per-allele translation and NMD calls, protein domain impact,
the suggested confirmation assays and, when a predicted structure exists, `structure`: the model's
confidence (pLDDT) at the cut and the rule engine's notes on what the fold means for the alleles.

<assessment>
{{ASSESSMENT_JSON}}
</assessment>

The sample is a single-cell derived clone, unless `genotype_call` is `EDITED_POOL`, which means
it is a pool of edited cells: then describe the share of each outcome in the pool, not a genotype.

Write the biological assessment for a lab scientist, in Markdown:

1. **Summary**: two or three sentences on the genotype (or the pool's outcome) and whether it amounts to a functional knockout.
2. **Alleles**: what the main alleles do to the reading frame and the protein.
3. **mRNA and protein fate**: the NMD call for the frameshift alleles, with the 50–55 nt rule reasoning.
4. **Domain impact**: which domains, motifs and topology are lost or kept, and any `structure` notes.
5. **Confirmation**: the assays that would confirm the result. Do not tell the scientist to pick, expand or discard the clone.

Use only numbers, positions and calls that appear in the assessment; when something is not in it,
say it was not measured. Keep it under 400 words.
