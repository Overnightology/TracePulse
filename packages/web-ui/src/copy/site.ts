/** Sentences on the submission page that are longer than a label. */
export const site = {
  tagline: "Analysis of genome editing outcome from Sanger sequencing data",
  examplesNote: "Simulated reads with a known composition, generated for testing.",
  examplesUnavailable: "The examples could not be loaded.",
  manualBlurb: "What to sequence, how to fill in the form and how to read the results.",
  historyEmpty: "No analyses yet.",
  failedRead: "This read failed quality control, so its alleles and editing are not interpreted. The Quality tab gives the measurements, and Rescue primers there help to sequence it again.",
  sourceSoon: "The source code of this version is available under the AGPL-3.0; ask the operator of this server for the link.",
  publicNotice: (days: number | null) =>
    `Results are kept for ${days ?? 5} days and then deleted. They can be downloaded as a report ` +
    "and shared with the analysis link. For research use only.",
  modelBlurb: "The language model that writes the assessment of each analysis, and its API key.",
} as const;
