"""Synthetic electropherogram generator for controlled CRISPR Sanger benchmark suites.

Simulates 4-channel ABI chromatogram traces with:
- Configurable base template sequence and Cas cleavage cut site.
- Exact multi-allele indel mixtures with known ground truth frequencies.
- Biophysical Gaussian peak modeling, inter-channel spectral cross-talk,
  baseline drift, and Poisson/Gaussian instrument noise.
- Realistic base calling and Phred quality score calculation.
- Wet-lab failure mode emulation: LOW_TEMPLATE_CONCENTRATION,
  PRIMER_DIMER_SLIPPAGE, EARLY_DYE_BLOB.
"""

from __future__ import annotations

import json
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple
import numpy as np

from tracepulse_dsp.deconvolution import deconvolve_trace
from tracepulse_dsp.metrics import extract_trace_metrics
from tracepulse_dsp.models import TraceData, TraceMetrics

# 220 nt of human ELANE exon 2 and its flanks (GRCh38 chr19:852,860-853,079)
DEFAULT_TEMPLATE_SEQUENCE = (
    "ACCCGGTGTGTCCCCAGGCACCGCGCTGGCCTCGGAGATTGTGGGGGGCCGGCGAGCGCGGCCCCACGCGTGGC"
    "CCTTCATGGTGTCCCTGCAGCTGCGCGGAGGCCACTTCTGCGGCGCCACCCTGATTGCGCCCAACTTCGTCATG"
    "TCGGCCGCGCACTGCGTGGCGAATGTGTGAGTAGCCGGGAGTGTGCGCGCCCGGCTCGGACCCCGCGTCCCG"
)


@dataclass
class SyntheticConfig:
    """Configuration for synthesizing a 4-channel Sanger trace with ground truth labels.

    Attributes:
        sample_id: Unique identifier for the trace.
        alleles: Dictionary mapping integer indel shift k to frequency w_k (summing to 1.0).
            k=0 is unedited WT, k=-1 is 1bp deletion, k=+1 is 1bp insertion.
        cut_site: Base index where Cas cleavage occurs (default: 75).
        template_sequence: Nucleotide sequence of the WT locus.
        snr: Desired signal-to-noise ratio (default: 35.0).
        spacing_mean: Average peak spacing in sampling points (default: 12.0).
        spacing_stdev: Standard deviation of peak spacing (default: 1.8).
        baseline_drift_amplitude: Amplitude of low-frequency baseline drift (default: 20.0).
        failure_mode: Simulated wet-lab failure mode ('NONE', 'LOW_TEMPLATE_CONCENTRATION',
            'PRIMER_DIMER_SLIPPAGE', 'EARLY_DYE_BLOB').
        genotype_classification: Target genotype call matching SangerQcRubric.
        clone_action: Target clonal recommendation ('PICK_AND_EXPAND', 'RE_SEQUENCE', 'DISCARD').
        qc_status: Target QC decision ('PASS', 'WARN_MARGINAL_QUALITY', 'FAIL_UNREADABLE').
        random_seed: Random seed for reproducibility.
    """

    sample_id: str
    alleles: Dict[int, float] = field(default_factory=lambda: {0: 1.0})
    cut_site: int = 75
    template_sequence: str = DEFAULT_TEMPLATE_SEQUENCE
    snr: float = 35.0
    spacing_mean: float = 12.0
    spacing_stdev: float = 1.8
    baseline_drift_amplitude: float = 20.0
    failure_mode: str = "NONE"
    genotype_classification: str = "UNEDITED_WILD_TYPE"
    clone_action: str = "PICK_AND_EXPAND"
    qc_status: str = "PASS"
    random_seed: Optional[int] = None

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)


def _resolve_allele_base(template: str, base_idx: int, cut_site: int, shift: int) -> str:
    """Return the nucleotide for an allele with shift k at base position base_idx.
    
    edited base i downstream of the cut equals template base i - shift; a deletion (shift < 0) skips template bases, and an insertion (shift > 0) repeats upstream bases, which approximates a templated insertion.
    """
    if base_idx < cut_site:
        return template[base_idx] if base_idx < len(template) else "N"

    # Downstream of cut site:
    # edited base i downstream of the cut equals template base i - shift; a deletion (shift < 0) skips template bases, and an insertion (shift > 0) repeats upstream bases, which approximates a templated insertion.
    target_idx = base_idx - shift
    if 0 <= target_idx < len(template):
        return template[target_idx]
    return "N"


def generate_synthetic_trace(config: SyntheticConfig) -> TraceData:
    """Generate a high-fidelity synthetic TraceData instance based on SyntheticConfig.

    Args:
        config: SyntheticConfig specifying sequence, indels, noise, and failure modes.

    Returns:
        Structured TraceData ready for DSP extraction and deconvolution.
    """
    rng = np.random.default_rng(config.random_seed)
    seq = config.template_sequence.upper()
    n_bases = len(seq)
    cut = config.cut_site

    # 1. Determine peak spacing
    if config.failure_mode == "PRIMER_DIMER_SLIPPAGE":
        # Heavy stuttering with erratic spacing
        stdev = max(5.5, config.spacing_stdev)
    else:
        stdev = max(0.5, config.spacing_stdev)

    spacings = rng.normal(loc=config.spacing_mean, scale=stdev, size=n_bases)
    spacings = np.clip(spacings, 6.0, 24.0)

    # Compute peak positional indices
    start_offset = 60
    plocs = [start_offset + int(np.round(np.sum(spacings[:i]))) for i in range(n_bases)]
    total_samples = plocs[-1] + 120
    t = np.arange(total_samples, dtype=float)

    # 2. Peak amplitude and noise parameters
    if config.failure_mode == "LOW_TEMPLATE_CONCENTRATION":
        mean_amp = 120.0
        amp_noise = 25.0
        bg_noise = 24.0
    else:
        mean_amp = 800.0
        amp_noise = 60.0
        # SNR = mean_amp / bg_noise => bg_noise = mean_amp / snr
        bg_noise = max(5.0, mean_amp / max(config.snr, 1.0))

    channel_signals: Dict[str, np.ndarray] = {
        b: np.zeros(total_samples, dtype=float) for b in ["A", "C", "G", "T"]
    }

    # 3. Generate Gaussian peaks for each base
    sigma_peak = 2.8

    for i in range(n_bases):
        p = plocs[i]
        base_peak_amp = max(20.0, rng.normal(mean_amp, amp_noise))

        # Sum contributions across all mixed alleles
        for shift, weight in config.alleles.items():
            if weight <= 0:
                continue
            allele_base = _resolve_allele_base(seq, i, cut, shift)
            if allele_base in channel_signals:
                amp = base_peak_amp * weight
                # Add Gaussian peak in localized neighborhood
                left = max(0, p - 15)
                right = min(total_samples, p + 16)
                t_window = t[left:right]
                peak_profile = amp * np.exp(-((t_window - p) ** 2) / (2.0 * sigma_peak**2))
                channel_signals[allele_base][left:right] += peak_profile

    # 4. Simulate spectral cross-talk between dye channels
    # Typical ABI BigDye spillover matrix
    mix_matrix = np.array(
        [
            [1.00, 0.03, 0.02, 0.01],  # A
            [0.02, 1.00, 0.03, 0.01],  # C
            [0.01, 0.02, 1.00, 0.04],  # G
            [0.01, 0.01, 0.03, 1.00],  # T
        ]
    )
    raw_stack = np.vstack([channel_signals[b] for b in ["A", "C", "G", "T"]])
    mixed_stack = mix_matrix @ raw_stack
    for idx, b in enumerate(["A", "C", "G", "T"]):
        channel_signals[b] = mixed_stack[idx]

    # 5. Simulate baseline drift
    drift_amp = config.baseline_drift_amplitude
    if config.failure_mode == "EARLY_DYE_BLOB":
        # Massive early dye blob in 'A' and 'G' channels around bases 10-40
        blob_center = plocs[min(len(plocs) - 1, 25)]
        blob_profile = 5000.0 * np.exp(-((t - blob_center) ** 2) / (2.0 * 100.0**2))
        channel_signals["A"] += blob_profile
        channel_signals["G"] += blob_profile * 0.85

    for idx, b in enumerate(["A", "C", "G", "T"]):
        # Low frequency polynomial/sinusoidal baseline drift
        phase = idx * (np.pi / 2.0)
        baseline = drift_amp * (0.5 + 0.5 * np.sin(2 * np.pi * t / total_samples + phase))
        baseline += rng.uniform(5.0, 15.0)
        channel_signals[b] += baseline

        # Add instrument Gaussian and Poisson noise
        noise = rng.normal(0.0, bg_noise, size=total_samples)
        channel_signals[b] = np.maximum(0.0, channel_signals[b] + noise)

    # 6. Derive base calls and Phred quality scores
    called_bases: List[str] = []
    phred_scores: List[int] = []

    iupac_pairs = {
        frozenset(["A", "C"]): "M",
        frozenset(["A", "G"]): "R",
        frozenset(["A", "T"]): "W",
        frozenset(["C", "G"]): "S",
        frozenset(["C", "T"]): "Y",
        frozenset(["G", "T"]): "K",
    }

    for p in plocs:
        vals = {b: float(channel_signals[b][p]) for b in ["A", "C", "G", "T"]}
        sorted_ch = sorted(vals.items(), key=lambda kv: kv[1], reverse=True)
        top_base, top_val = sorted_ch[0]
        sec_base, sec_val = sorted_ch[1]

        # Call ambiguous base if secondary peak is prominent
        ratio = sec_val / max(top_val, 1e-3)
        if ratio > 0.45:
            pair = frozenset([top_base, sec_base])
            call = iupac_pairs.get(pair, top_base)
            q = int(np.clip(rng.normal(12.0, 3.0), 3, 20))
        elif ratio > 0.25:
            call = top_base
            q = int(np.clip(rng.normal(24.0, 4.0), 15, 30))
        else:
            call = top_base
            if config.failure_mode == "LOW_TEMPLATE_CONCENTRATION":
                q = int(np.clip(rng.normal(14.0, 3.0), 4, 22))
            else:
                q = int(np.clip(rng.normal(42.0, 3.0), 30, 55))

        called_bases.append(call)
        phred_scores.append(q)

    # Convert channel signals to integer lists
    int_channels = {b: [int(round(x)) for x in channel_signals[b]] for b in ["A", "C", "G", "T"]}

    fwo = "GATC"
    raw_tag_mapping = {"G": "DATA9", "A": "DATA10", "T": "DATA11", "C": "DATA12"}

    return TraceData(
        sample_id=config.sample_id,
        base_calls="".join(called_bases),
        phred_scores=phred_scores,
        peak_locations=plocs,
        channels=int_channels,
        filter_wheel_order=fwo,
        channel_tag_mapping=raw_tag_mapping,
        metadata={
            "synthetic": True,
            "failure_mode": config.failure_mode,
            "genotype_classification": config.genotype_classification,
            "clone_action": config.clone_action,
            "qc_status": config.qc_status,
            "ground_truth_alleles": config.alleles,
            "cut_site": config.cut_site,
        },
    )


def build_benchmark_suite(
    template_sequence: str = DEFAULT_TEMPLATE_SEQUENCE,
) -> Tuple[TraceData, List[Tuple[SyntheticConfig, TraceData]]]:
    """Generate the complete 20-trace benchmark suite alongside the WT reference trace.

    Returns:
        Tuple of (wt_reference_trace, list of (config, synthetic_trace) pairs).
    """
    cut = 75

    # 0. Canonical WT reference trace (high SNR, clean)
    wt_ref_config = SyntheticConfig(
        sample_id="WT_REFERENCE_CONTROL",
        alleles={0: 1.0},
        cut_site=cut,
        template_sequence=template_sequence,
        snr=45.0,
        spacing_stdev=1.5,
        random_seed=42,
    )
    wt_reference_trace = generate_synthetic_trace(wt_ref_config)

    benchmarks_configs: List[SyntheticConfig] = [
        # --- 5 Pure Wild-Type Traces ---
        SyntheticConfig(
            sample_id="SYN_01_WT_pristine",
            alleles={0: 1.0},
            cut_site=cut,
            snr=42.0,
            spacing_stdev=1.6,
            genotype_classification="UNEDITED_WILD_TYPE",
            clone_action="PICK_AND_EXPAND",
            qc_status="PASS",
            random_seed=101,
        ),
        SyntheticConfig(
            sample_id="SYN_02_WT_clean",
            alleles={0: 1.0},
            cut_site=cut,
            snr=36.0,
            spacing_stdev=1.8,
            genotype_classification="UNEDITED_WILD_TYPE",
            clone_action="PICK_AND_EXPAND",
            qc_status="PASS",
            random_seed=102,
        ),
        SyntheticConfig(
            sample_id="SYN_03_WT_med_snr",
            alleles={0: 1.0},
            cut_site=cut,
            snr=26.0,
            spacing_stdev=2.0,
            genotype_classification="UNEDITED_WILD_TYPE",
            clone_action="PICK_AND_EXPAND",
            qc_status="PASS",
            random_seed=103,
        ),
        SyntheticConfig(
            sample_id="SYN_04_WT_baseline_drift",
            alleles={0: 1.0},
            cut_site=cut,
            snr=30.0,
            spacing_stdev=1.9,
            baseline_drift_amplitude=50.0,
            genotype_classification="UNEDITED_WILD_TYPE",
            clone_action="PICK_AND_EXPAND",
            qc_status="PASS",
            random_seed=104,
        ),
        SyntheticConfig(
            sample_id="SYN_05_WT_capillary_var",
            alleles={0: 1.0},
            cut_site=cut,
            snr=32.0,
            spacing_stdev=2.2,
            genotype_classification="UNEDITED_WILD_TYPE",
            clone_action="PICK_AND_EXPAND",
            qc_status="PASS",
            random_seed=105,
        ),
        # --- 5 Biallelic Frameshift Knockouts ---
        SyntheticConfig(
            sample_id="SYN_06_KO_homo_del1",
            alleles={-1: 1.0},
            cut_site=cut,
            snr=35.0,
            genotype_classification="BIALLELIC_FRAME_SHIFT_KO",
            clone_action="PICK_AND_EXPAND",
            qc_status="PASS",
            random_seed=201,
        ),
        SyntheticConfig(
            sample_id="SYN_07_KO_homo_ins1",
            alleles={1: 1.0},
            cut_site=cut,
            snr=35.0,
            genotype_classification="BIALLELIC_FRAME_SHIFT_KO",
            clone_action="PICK_AND_EXPAND",
            qc_status="PASS",
            random_seed=202,
        ),
        SyntheticConfig(
            sample_id="SYN_08_KO_comp_het_del1_ins1",
            alleles={-1: 0.50, 1: 0.50},
            cut_site=cut,
            snr=34.0,
            genotype_classification="BIALLELIC_FRAME_SHIFT_KO",
            clone_action="PICK_AND_EXPAND",
            qc_status="PASS",
            random_seed=203,
        ),
        SyntheticConfig(
            sample_id="SYN_09_KO_comp_het_del2_ins1",
            alleles={-2: 0.60, 1: 0.40},
            cut_site=cut,
            snr=34.0,
            genotype_classification="BIALLELIC_FRAME_SHIFT_KO",
            clone_action="PICK_AND_EXPAND",
            qc_status="PASS",
            random_seed=204,
        ),
        SyntheticConfig(
            sample_id="SYN_10_KO_comp_het_ins2_del4",
            alleles={2: 0.70, -4: 0.30},
            cut_site=cut,
            snr=33.0,
            genotype_classification="BIALLELIC_FRAME_SHIFT_KO",
            clone_action="PICK_AND_EXPAND",
            qc_status="PASS",
            random_seed=205,
        ),
        # --- 3 Heterozygous WT / Frameshift KO ---
        SyntheticConfig(
            sample_id="SYN_11_HET_wt_del1",
            alleles={0: 0.50, -1: 0.50},
            cut_site=cut,
            snr=35.0,
            genotype_classification="HETEROZYGOUS_KO_WT",
            clone_action="RE_SEQUENCE",
            qc_status="PASS",
            random_seed=301,
        ),
        SyntheticConfig(
            sample_id="SYN_12_HET_wt_ins1",
            alleles={0: 0.50, 1: 0.50},
            cut_site=cut,
            snr=35.0,
            genotype_classification="HETEROZYGOUS_KO_WT",
            clone_action="RE_SEQUENCE",
            qc_status="PASS",
            random_seed=302,
        ),
        SyntheticConfig(
            sample_id="SYN_13_HET_wt_del2",
            alleles={0: 0.45, -2: 0.55},
            cut_site=cut,
            snr=34.0,
            genotype_classification="HETEROZYGOUS_KO_WT",
            clone_action="RE_SEQUENCE",
            qc_status="PASS",
            random_seed=303,
        ),
        # --- 2 Pure In-Frame Edits ---
        SyntheticConfig(
            sample_id="SYN_14_INF_homo_del3",
            alleles={-3: 1.0},
            cut_site=cut,
            snr=35.0,
            genotype_classification="IN_FRAME_EDIT_ONLY",
            clone_action="DISCARD",
            qc_status="PASS",
            random_seed=401,
        ),
        SyntheticConfig(
            sample_id="SYN_15_INF_comp_het_del3_ins3",
            alleles={-3: 0.60, 3: 0.40},
            cut_site=cut,
            snr=34.0,
            genotype_classification="IN_FRAME_EDIT_ONLY",
            clone_action="DISCARD",
            qc_status="PASS",
            random_seed=402,
        ),
        # --- 2 Polyclonal Mosaics ---
        SyntheticConfig(
            sample_id="SYN_16_MOS_tri_allelic",
            alleles={0: 0.20, 1: 0.40, -1: 0.40},
            cut_site=cut,
            snr=33.0,
            genotype_classification="POLYCLONAL_MOSAIC",
            clone_action="DISCARD",
            qc_status="PASS",
            random_seed=501,
        ),
        SyntheticConfig(
            sample_id="SYN_17_MOS_quad_allelic",
            alleles={0: 0.20, -1: 0.30, 1: 0.30, -2: 0.20},
            cut_site=cut,
            snr=32.0,
            genotype_classification="POLYCLONAL_MOSAIC",
            clone_action="DISCARD",
            qc_status="PASS",
            random_seed=502,
        ),
        # --- 3 Wet-Lab Failure Modes ---
        SyntheticConfig(
            sample_id="SYN_18_FAIL_low_template",
            alleles={0: 1.0},
            cut_site=cut,
            snr=5.0,
            failure_mode="LOW_TEMPLATE_CONCENTRATION",
            genotype_classification="UNEDITED_WILD_TYPE",
            clone_action="RE_SEQUENCE",
            qc_status="FAIL_UNREADABLE",
            random_seed=601,
        ),
        SyntheticConfig(
            sample_id="SYN_19_FAIL_primer_dimer",
            alleles={0: 1.0},
            cut_site=cut,
            snr=25.0,
            spacing_stdev=6.8,
            failure_mode="PRIMER_DIMER_SLIPPAGE",
            genotype_classification="UNEDITED_WILD_TYPE",
            clone_action="RE_SEQUENCE",
            qc_status="FAIL_UNREADABLE",
            random_seed=602,
        ),
        SyntheticConfig(
            sample_id="SYN_20_FAIL_dye_blob",
            alleles={0: 1.0},
            cut_site=cut,
            snr=30.0,
            failure_mode="EARLY_DYE_BLOB",
            genotype_classification="UNEDITED_WILD_TYPE",
            clone_action="RE_SEQUENCE",
            qc_status="WARN_MARGINAL_QUALITY",
            random_seed=603,
        ),
    ]

    benchmarks = [(cfg, generate_synthetic_trace(cfg)) for cfg in benchmarks_configs]
    return wt_reference_trace, benchmarks


def run_and_export_synthetic_benchmarks(
    output_path: str | Path,
    template_sequence: str = DEFAULT_TEMPLATE_SEQUENCE,
) -> List[Dict[str, Any]]:
    """Generate benchmark suite, deconvolve all traces, and export TraceMetricState JSON.

    Args:
        output_path: Path where synthetic_20_traces_metrics.json will be saved.
        template_sequence: Genomic sequence used as WT template.

    Returns:
        List of 20 benchmark dictionary records conforming to TraceMetricState with ground truth.
    """
    out_file = Path(output_path)
    out_file.parent.mkdir(parents=True, exist_ok=True)

    wt_ref, benchmarks = build_benchmark_suite(template_sequence)
    results: List[Dict[str, Any]] = []

    for cfg, trace in benchmarks:
        metrics = extract_trace_metrics(
            trace_data=trace,
            wt_reference=wt_ref,
            cleavage_site_ed=cfg.cut_site,
            cleavage_site_wt=cfg.cut_site,
            shift_range=(-6, 6),
            deconv_window_length=50,
            window_start_offset=3,
        )

        state = metrics.to_trace_metric_state()
        # Attach ground truth annotations for testing the rule engine's decision gate
        state["ground_truth"] = {
            "qc_status": cfg.qc_status,
            "failure_mode": cfg.failure_mode,
            "genotype_classification": cfg.genotype_classification,
            "clone_action": cfg.clone_action,
            "alleles": {str(k): float(v) for k, v in cfg.alleles.items()},
        }
        results.append(state)

    with open(out_file, "w") as f:
        json.dump(results, f, indent=2)

    return results
IUPAC_PAIRS = {
    frozenset(["A", "C"]): "M",
    frozenset(["A", "G"]): "R",
    frozenset(["A", "T"]): "W",
    frozenset(["C", "G"]): "S",
    frozenset(["C", "T"]): "Y",
    frozenset(["G", "T"]): "K",
}


def mix_allele_traces(
    alleles: Sequence[Tuple[str, float]],
    sample_id: str,
    seed: int = 11,
    snr: float = 38.0,
    failure_mode: str = "NONE",
    metadata: Optional[Dict[str, Any]] = None,
) -> TraceData:
    """Render a mixed trace from allele read sequences and their frequencies.

    Every allele must be the same length, which is what a real read of a mixed
    template gives: each allele contributes its own base at each electrophoretic
    position, and a deletion pulls downstream sequence into the read rather than
    shortening it. All alleles are rendered on one peak grid, the channels are
    summed by frequency, and the base calls and quality values are re-derived
    from the mixture so that a heterozygous position reads as an IUPAC code with
    a low quality value, the way a basecaller reports it.
    """
    if not alleles:
        raise ValueError("at least one allele is required")
    if len({len(seq) for seq, _ in alleles}) != 1:
        raise ValueError("mix_allele_traces requires equal-length allele sequences")

    rng = np.random.default_rng(seed)
    bases = ["A", "C", "G", "T"]
    rendered: List[Tuple[TraceData, float]] = []
    for seq, weight in alleles:
        if weight <= 0:
            continue
        trace = generate_synthetic_trace(
            SyntheticConfig(
                sample_id=sample_id,
                template_sequence=seq,
                cut_site=0,
                alleles={0: 1.0},
                snr=snr,
                failure_mode=failure_mode,
                random_seed=seed,
            )
        )
        rendered.append((trace, float(weight)))

    reference = rendered[0][0]
    total = sum(weight for _, weight in rendered)
    mixed = {b: np.zeros(len(reference.channels[b]), dtype=float) for b in bases}
    for trace, weight in rendered:
        for b in bases:
            mixed[b] += (weight / total) * np.asarray(trace.channels[b], dtype=float)

    calls: List[str] = []
    phred: List[int] = []
    for peak in reference.peak_locations:
        values = sorted(((b, mixed[b][peak]) for b in bases), key=lambda kv: kv[1], reverse=True)
        (top_base, top_val), (second_base, second_val) = values[0], values[1]
        ratio = second_val / max(top_val, 1e-3)
        if ratio > 0.45:
            calls.append(IUPAC_PAIRS.get(frozenset([top_base, second_base]), "N"))
            phred.append(int(np.clip(rng.normal(11.0, 3.0), 3, 20)))
        elif ratio > 0.25:
            calls.append(top_base)
            phred.append(int(np.clip(rng.normal(23.0, 4.0), 14, 30)))
        else:
            calls.append(top_base)
            phred.append(int(np.clip(rng.normal(41.0, 3.0), 28, 55)))

    return TraceData(
        sample_id=sample_id,
        base_calls="".join(calls),
        phred_scores=phred,
        peak_locations=list(reference.peak_locations),
        channels={b: [int(round(x)) for x in mixed[b]] for b in bases},
        filter_wheel_order="GATC",
        channel_tag_mapping={"G": "DATA9", "A": "DATA10", "T": "DATA11", "C": "DATA12"},
        metadata=dict(metadata or {}),
    )


def render_mixture(
    sequences: Dict[str, float],
    sample_id: str,
    seed: int = 7,
    snr: float = 40.0,
) -> TraceData:
    """Render a mixed trace from equal-length allele sequences and their weights.

    Every allele is rendered with the same seed, so peak positions and amplitudes
    line up, and the channels are mixed linearly. Base calls are re-derived from the
    mixture. Intended for tests of substitution-type editing (base editing, HDR SNVs).
    """
    if len({len(s) for s in sequences}) != 1:
        raise ValueError("render_mixture requires equal-length sequences")
    rendered = [
        (
            generate_synthetic_trace(
                SyntheticConfig(
                    sample_id=sample_id, template_sequence=seq, cut_site=0,
                    alleles={0: 1.0}, random_seed=seed, snr=snr,
                )
            ),
            weight,
        )
        for seq, weight in sequences.items()
    ]
    first = rendered[0][0]
    bases = ["A", "C", "G", "T"]
    mixed = {b: np.zeros(len(first.channels[b])) for b in bases}
    for trace, weight in rendered:
        for b in bases:
            mixed[b] += weight * np.asarray(trace.channels[b], dtype=float)
    calls = "".join(max(bases, key=lambda b: mixed[b][p]) for p in first.peak_locations)
    return TraceData(
        sample_id=sample_id,
        base_calls=calls,
        phred_scores=list(first.phred_scores),
        peak_locations=list(first.peak_locations),
        channels={b: [int(round(x)) for x in mixed[b]] for b in bases},
    )
