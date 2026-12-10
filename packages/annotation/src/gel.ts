/**
 * Virtual agarose gel: expected PCR bands for a sample's alleles with a given primer pair.
 */

export interface GelBand {
  size_bp: number;
  fraction: number; // share of the lane's DNA
  label: string;    // allele(s) in the band, e.g. "WT, -1"
}

/** 100 bp ladder band sizes. */
export const LADDER_100BP = [100, 200, 300, 400, 500, 600, 700, 800, 900, 1000, 1500];

/** Smallest size difference a standard 2% agarose gel separates at a given size. */
export const gelResolution = (sizeBp: number): number => Math.max(8, Math.round(sizeBp * 0.03));

/**
 * Bands for a lane: each allele (net indel k, as in the indel distribution) gives a
 * product of productSize + k; alleles too close to resolve merge into one band.
 */
export function simulateAgaroseGel(productSize: number, distribution: Record<string, number>, minFraction = 0.02): GelBand[] {
  const alleles = Object.entries(distribution)
    .map(([k, f]) => ({ size: productSize + Number(k), fraction: f, label: Number(k) === 0 ? "WT" : k }))
    .filter((a) => a.fraction >= minFraction && a.size > 0)
    .sort((a, b) => b.size - a.size);
  const bands: GelBand[] = [];
  for (const a of alleles) {
    const last = bands[bands.length - 1];
    if (last && last.size_bp - a.size <= gelResolution(last.size_bp)) {
      const total = last.fraction + a.fraction;
      last.size_bp = Math.round((last.size_bp * last.fraction + a.size * a.fraction) / total);
      last.fraction = total;
      last.label = `${last.label}, ${a.label}`;
    } else {
      bands.push({ size_bp: a.size, fraction: a.fraction, label: a.label });
    }
  }
  const total = bands.reduce((s, b) => s + b.fraction, 0) || 1;
  return bands.map((b) => ({ ...b, fraction: Math.round((b.fraction / total) * 1000) / 1000 }));
}

/** Relative migration (0 = well, 1 = gel end) on a log-linear scale between 50 bp and 2 kb. */
export function migration(sizeBp: number, minBp = 50, maxBp = 2000): number {
  const clamped = Math.min(maxBp, Math.max(minBp, sizeBp));
  return (Math.log10(maxBp) - Math.log10(clamped)) / (Math.log10(maxBp) - Math.log10(minBp));
}
