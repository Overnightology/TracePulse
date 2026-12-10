import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { api } from "../../api/client";
import type { AnalysisSummary } from "../../api/types";
import { CHAPTERS } from "../../copy/manual";
import { site } from "../../copy/site";
import { Button } from "../../design/components/Button";
import { ThemeToggle } from "../../design/components/ThemeToggle";
import { formatDate } from "../../lib/format";
import { useSite } from "../../lib/publicSite";
import { exampleUrl, listExamples, type ExampleEntry } from "./examples";

/** How many recent analyses the History box lists before linking to the rest. */
const RECENT = 5;

/** The latest analyses, fetched the first time the box is opened. */
function HistoryBox() {
  const [recent, setRecent] = useState<AnalysisSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [asked, setAsked] = useState(false);

  useEffect(() => {
    if (!asked) return;
    let alive = true;
    api.listAnalyses().then(
      (list) => alive && setRecent(list.slice(0, RECENT)),
      (e: Error) => alive && setError(e.message)
    );
    return () => {
      alive = false;
    };
  }, [asked]);

  return (
    <details className="tp-disclosure" data-testid="history-box" onToggle={(e) => e.currentTarget.open && setAsked(true)}>
      <summary className="tp-disclosure-head">
        <span className="tp-label">History</span>
      </summary>
      <div className="tp-disclosure-body">
        {error && <p className="tp-muted">{error}</p>}
        {recent === null && !error && <p className="tp-muted">Loading…</p>}
        {recent && recent.length === 0 && <p className="tp-muted">{site.historyEmpty}</p>}
        {recent && recent.length > 0 && (
          <ul className="tp-examples-list">
            {recent.map((a) => (
              <li key={a.id} className="tp-example">
                <Link to={`/analyses/${a.id}`} className="tp-example-name">
                  {a.name}
                </Link>
                <span className="tp-example-summary">{formatDate(a.created_at)}</span>
              </li>
            ))}
          </ul>
        )}
        <Link to="/history">All analyses</Link>
      </div>
    </details>
  );
}

/**
 * Worked examples, the manual, earlier analyses and the model, at the far left of the page,
 * each in a box that starts closed.
 * hasInput: the form already holds files or a guide, so loading asks first.
 */
export function ExamplesColumn({ hasInput }: { hasInput: boolean }) {
  const navigate = useNavigate();
  const { public: onPublic } = useSite();
  const [examples, setExamples] = useState<ExampleEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    listExamples().then(
      (list) => alive && setExamples(list),
      (e: Error) => alive && setError(e.message)
    );
    return () => {
      alive = false;
    };
  }, []);

  const load = (key: string) => {
    setPending(null);
    navigate(`/new?example=${encodeURIComponent(key)}`);
  };

  return (
    <aside className="tp-examples" data-testid="examples-column" aria-label="Examples, manual, history, model">
      {/* Open from the start: trying an example is the first thing a visitor does */}
      <details className="tp-disclosure" data-testid="examples-box" open>
        <summary className="tp-disclosure-head">
          <span className="tp-label">Examples</span>
        </summary>
        <div className="tp-disclosure-body">
          {error && <p className="tp-muted">{error}</p>}
          {examples === null && !error && <p className="tp-muted">Loading…</p>}
          {examples && (
            <ul className="tp-examples-list">
              {examples.map((e) => (
                <li key={e.key} className="tp-example">
                  <span className="tp-example-name">{e.title}</span>
                  <span className="tp-example-summary">{e.summary}</span>
                  <span className="tp-example-links">
                    <button
                      type="button"
                      className="tp-linkbutton"
                      data-testid={`example-load-${e.key}`}
                      onClick={() => (hasInput ? setPending(e.key) : load(e.key))}
                    >
                      Load
                    </button>
                    <span aria-hidden="true">·</span>
                    <a href={exampleUrl(e.zip)} download data-testid={`example-download-${e.key}`}>
                      Download (.zip)
                    </a>
                  </span>
                  {pending === e.key && (
                    <span className="tp-example-confirm" data-testid="example-confirm" role="group" aria-label="Replace the form">
                      Replace what you have entered?
                      <span className="tp-example-links">
                        <Button variant="primary" size="sm" onClick={() => load(e.key)}>
                          Replace
                        </Button>
                        <Button size="sm" onClick={() => setPending(null)}>
                          Cancel
                        </Button>
                      </span>
                    </span>
                  )}
                </li>
              ))}
            </ul>
          )}
          <p className="tp-examples-note">{site.examplesNote}</p>
        </div>
      </details>
      <details className="tp-disclosure" data-testid="manual-box">
        <summary className="tp-disclosure-head">
          <span className="tp-label">Manual</span>
        </summary>
        <div className="tp-disclosure-body">
          <p>{site.manualBlurb}</p>
          <ol className="tp-manual-toc">
            {CHAPTERS.map((c) => (
              <li key={c.id}>
                <Link to={`/manual#${c.id}`}>{c.title}</Link>
              </li>
            ))}
          </ol>
          <Link to="/manual">Read the manual</Link>
        </div>
      </details>
      {/* Nobody signs in on a public server, so it keeps no history and no model settings */}
      {!onPublic && <HistoryBox />}
      {!onPublic && (
        <details className="tp-disclosure" data-testid="model-box">
          <summary className="tp-disclosure-head">
            <span className="tp-label">Model</span>
          </summary>
          <div className="tp-disclosure-body">
            <p>{site.modelBlurb}</p>
            <Link to="/settings/model">Model settings</Link>
          </div>
        </details>
      )}
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <p className="tp-version" title={__APP_COMMIT__ ? `Build ${__APP_COMMIT__}` : undefined}>
          TracePulse v{__APP_VERSION__}
        </p>
        <ThemeToggle />
      </div>
    </aside>
  );
}
