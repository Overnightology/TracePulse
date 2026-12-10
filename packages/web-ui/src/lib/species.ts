import type { Species } from "../api/types";

/** Offered until the server's list arrives, and alone if it never does. */
export const HUMAN: Species = {
  id: "homo_sapiens",
  label: "Human",
  assembly: "GRCh38",
  example: "ELANE or ENST…",
  taxon: 9606,
  variation: true,
  clinvar: true,
  depmap: true,
  regulation: true,
};

/** An Ensembl species name as a scientific name: "mus_musculus" → "Mus musculus". */
export function scientificName(id: string): string {
  const name = id.replace(/_/g, " ");
  return name.charAt(0).toUpperCase() + name.slice(1);
}
