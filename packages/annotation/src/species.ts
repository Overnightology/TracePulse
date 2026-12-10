/**
 * The species a target gene can come from. Ensembl serves every one of them through the same
 * REST endpoints; what differs is which of the other resources TracePulse uses cover it.
 * ClinVar and DepMap are human only, while Ensembl Variation also covers the model organisms.
 */

export interface Species {
  id: string;        // Ensembl production name, as used in REST paths
  label: string;
  assembly: string;  // the assembly Ensembl currently serves
  example: string;   // what to type, for the form's placeholder
  taxon: number;     // NCBI taxonomy ID, how MyGene names the species
  variation: boolean; // Ensembl Variation has known variants for it
  clinvar: boolean;
  depmap: boolean;
  regulation: boolean; // Ensembl's Regulatory Build annotates promoters and enhancers for it
}

export const DEFAULT_SPECIES = "homo_sapiens";

export const SPECIES: Species[] = [
  { id: "homo_sapiens", label: "Human", assembly: "GRCh38", example: "ELANE or ENST…", taxon: 9606, variation: true, clinvar: true, depmap: true, regulation: true },
  { id: "mus_musculus", label: "Mouse", assembly: "GRCm39", example: "Elane or ENSMUST…", taxon: 10090, variation: true, clinvar: false, depmap: false, regulation: true },
  { id: "rattus_norvegicus", label: "Rat", assembly: "mRatBN7.2", example: "Elane or ENSRNOT…", taxon: 10116, variation: true, clinvar: false, depmap: false, regulation: false },
  { id: "danio_rerio", label: "Zebrafish", assembly: "GRCz11", example: "ela2 or ENSDART…", taxon: 7955, variation: true, clinvar: false, depmap: false, regulation: false },
];

/** The species with this Ensembl name; human when the name is empty or not one TracePulse lists. */
export function getSpecies(id?: string | null): Species {
  const key = (id ?? "").trim().toLowerCase();
  return SPECIES.find((s) => s.id === key) ?? SPECIES[0];
}

/** An Ensembl stable gene or transcript ID of any species: ENSG…, ENSMUST…, ENSDARG… */
export const STABLE_TRANSCRIPT_ID = /^ENS[A-Z]*T\d+/i;
export const STABLE_GENE_ID = /^ENS[A-Z]*G\d+/i;
