import type { EditingMode, SampleSource } from "../../api/types";
import { site } from "../../copy/site";
import type { FormPreset } from "./preset";

/** One entry of public/examples/examples.json, written by scripts/build-examples.mjs. Paths are relative to examples/. */
export interface ExampleEntry {
  key: string;
  title: string;
  summary: string;
  name: string;
  mode: EditingMode;
  sample_source: SampleSource;
  guide: string;
  guide2?: string;
  editor?: "CBE" | "ABE";
  window_start?: number;
  window_end?: number;
  donor?: string;
  pegrna_extension?: string;
  target: string;
  species: string;
  reference: string;
  reference_reverse?: string;
  samples: string[];
  zip: string;
}

export function exampleUrl(path: string): string {
  return `${import.meta.env.BASE_URL}examples/${path}`;
}

const baseName = (path: string) => path.split("/").pop() ?? path;

/** Offline, a wrong base path answered with the app's index.html, or a malformed index all read the same to the user. */
export async function listExamples(): Promise<ExampleEntry[]> {
  let list: unknown;
  try {
    const res = await fetch(exampleUrl("examples.json"));
    list = res.ok ? await res.json() : null;
  } catch {
    list = null;
  }
  if (!Array.isArray(list)) throw new Error(site.examplesUnavailable);
  return list as ExampleEntry[];
}

/** A trace as a File, or null when it cannot be fetched. */
async function fetchTrace(path: string): Promise<File | null> {
  try {
    const res = await fetch(exampleUrl(path));
    // A static host may answer a missing file with the app's index.html
    if (!res.ok || (res.headers.get("content-type") ?? "").includes("text/html")) return null;
    return new File([await res.blob()], baseName(path));
  } catch {
    return null;
  }
}

export async function loadExample(key: string): Promise<{ entry: ExampleEntry; preset: FormPreset; missing: string[] }> {
  const entry = (await listExamples()).find((e) => e.key === key);
  if (!entry) throw new Error(`There is no example called ${key}`);
  const paths = [entry.reference, entry.reference_reverse ?? null, ...entry.samples];
  const files = await Promise.all(paths.map((p) => (p ? fetchTrace(p) : Promise.resolve(null))));
  const missing = paths.filter((p, i): p is string => p !== null && files[i] === null).map(baseName);
  const [reference, reverseReference, ...samples] = files;
  return {
    entry,
    missing,
    preset: {
      mode: entry.mode,
      reference,
      reverseReference,
      samples: samples.filter((f): f is File => f !== null),
      source: entry.sample_source,
      guide: entry.guide,
      guide2: entry.guide2 ?? "",
      baseEditor: entry.editor ? { type: entry.editor, window_start: entry.window_start ?? 4, window_end: entry.window_end ?? 8 } : null,
      donor: entry.donor ?? "",
      pegrna: entry.pegrna_extension ?? "",
      species: entry.species,
      target: entry.target,
      uniprot: "",
      cellLine: "",
      locusCopies: "",
      name: entry.name,
    },
  };
}
