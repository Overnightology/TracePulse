import type { SiteInfo } from "../api/types";
import { site as copy } from "../copy/site";

/** Each base in the colour the chromatogram gives it. */
function Codon({ bases }: { bases: string }) {
  return (
    <span className="tp-footer-codon" aria-hidden="true">
      {[...bases].map((b, i) => (
        <span key={i} className={`is-${b.toLowerCase()}`}>
          {b}
        </span>
      ))}
    </span>
  );
}

function CupIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 16 16" aria-hidden="true" className="tp-footer-icon">
      <path d="M6 1.8v1.6M8.5 1.8v1.6" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
      <path d="M3 6h8v3.5a3.5 3.5 0 0 1-3.5 3.5h-1A3.5 3.5 0 0 1 3 9.5z" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
      <path d="M11 7h1.2a1.6 1.6 0 0 1 0 3.2H11" fill="none" stroke="currentColor" strokeWidth="1.4" />
    </svg>
  );
}

/** Beats like a pulse, which is the other half of the name. */
function HeartIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 16 16" aria-hidden="true" className="tp-footer-icon tp-footer-heart">
      <path d="M8 14s-5.5-3.4-5.5-7.4A3 3 0 0 1 8 4.4a3 3 0 0 1 5.5 2.2C13.5 10.6 8 14 8 14z" fill="currentColor" />
    </svg>
  );
}

/** Two strands crossing twice, with rungs between them. */
function HelixIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 16 16" aria-hidden="true" className="tp-footer-icon">
      <path d="M5 1.5c0 3.2 6 3.3 6 6.5s-6 3.3-6 6.5M11 1.5c0 3.2-6 3.3-6 6.5s6 3.3 6 6.5" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
      <path d="M6.2 3.6h3.6M6.2 12.4h3.6M5.6 8h4.8" stroke="currentColor" strokeWidth="1.1" strokeLinecap="round" opacity="0.6" />
    </svg>
  );
}

/**
 * Start codon, what went into it, stop codon, and where; on a public server, how long results
 * are kept and its legal pages.
 */
export function SiteFooter({ site }: { site: SiteInfo }) {
  const links = [
    site.source_url && { href: site.source_url, label: "Source code" },
    site.cite_url && { href: site.cite_url, label: "How to cite" },
    site.imprint_url && { href: site.imprint_url, label: "Imprint" },
    site.privacy_url && { href: site.privacy_url, label: "Privacy" },
  ].filter((l): l is { href: string; label: string } => Boolean(l));
  return (
    <footer className="tp-footer">
      <p className="tp-footer-line">
        <span className="tp-footer-line" role="img" aria-label="Coffee, love and DNA">
          <Codon bases="ATG" />
          <CupIcon />
          <HeartIcon />
          <HelixIcon />
          <Codon bases="TAA" />
        </span>
        <span className="tp-footer-sep" aria-hidden="true">·</span>
        <span>made in Tübingen</span>
      </p>
      {site.public && (
        <p className="tp-footer-note" data-testid="public-notice">
          {copy.publicNotice(site.retention_days)}
        </p>
      )}
      {site.public && !site.source_url && <p className="tp-footer-note">{copy.sourceSoon}</p>}
      {links.length > 0 && (
        <p className="tp-footer-links">
          {links.map((l) => (
            <a key={l.label} href={l.href}>
              {l.label}
            </a>
          ))}
        </p>
      )}
    </footer>
  );
}
