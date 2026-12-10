import { useState, useMemo } from "react";
import { Link } from "react-router-dom";
import { api } from "../../api/client";
import type { EditingMode } from "../../api/types";
import { EmptyState } from "../../design/components/EmptyState";
import { formatDate, MODE_LABEL } from "../../lib/format";
import { useAsync } from "../../lib/useAsync";

type SortKey = "name" | "mode" | "gene" | "samples" | "created";

const MODES: { value: EditingMode | "ALL"; label: string }[] = [
  { value: "ALL", label: "All types" },
  { value: "KNOCKOUT", label: "Knockout only" },
  { value: "BASE_EDITING", label: "Base editing only" },
  { value: "HDR", label: "HDR only" },
  { value: "PRIME_EDITING", label: "Prime editing only" },
];

export function AnalysesPage() {
  const { data, error, loading } = useAsync(() => api.listAnalyses(), []);
  const [query, setQuery] = useState("");
  const [modeFilter, setModeFilter] = useState<EditingMode | "ALL">("ALL");
  const [sortKey, setSortKey] = useState<SortKey>("created");
  const [sortAsc, setSortAsc] = useState(false);

  const toggleSort = (key: SortKey) => {
    if (sortKey === key) {
      setSortAsc(!sortAsc);
    } else {
      setSortKey(key);
      setSortAsc(key === "name" || key === "gene");
    }
  };

  const filtered = useMemo(() => {
    if (!data) return [];
    const q = query.trim().toLowerCase();
    return data
      .filter((a) => {
        if (modeFilter !== "ALL" && a.mode !== modeFilter) return false;
        if (!q) return true;
        return (
          a.name.toLowerCase().includes(q) ||
          (a.gene_symbol && a.gene_symbol.toLowerCase().includes(q)) ||
          a.id.toLowerCase().includes(q)
        );
      })
      .sort((a, b) => {
        let diff = 0;
        if (sortKey === "name") diff = a.name.localeCompare(b.name);
        else if (sortKey === "mode") diff = a.mode.localeCompare(b.mode);
        else if (sortKey === "gene") diff = (a.gene_symbol ?? "").localeCompare(b.gene_symbol ?? "");
        else if (sortKey === "samples") diff = a.sample_count - b.sample_count;
        else if (sortKey === "created") diff = a.created_at.localeCompare(b.created_at);
        return sortAsc ? diff : -diff;
      });
  }, [data, query, modeFilter, sortKey, sortAsc]);

  return (
    <>
      <header className="tp-page-head">
        <div>
          <h1>History</h1>
          {data && data.length > 0 && (
            <p className="tp-meta">
              {data.length} {data.length === 1 ? "analysis" : "analyses"} saved
            </p>
          )}
        </div>
        <Link to="/new" className="tp-btn tp-btn--primary tp-btn--md">
          New analysis
        </Link>
      </header>

      {loading && <p className="tp-muted">Loading…</p>}
      {error && <p className="tp-error">{error.message}</p>}

      {data && data.length === 0 && (
        <EmptyState title="No analyses yet">
          <Link to="/new" className="tp-btn tp-btn--primary tp-btn--md">
            New analysis
          </Link>
        </EmptyState>
      )}

      {data && data.length > 0 && (
        <>
          <div className="tp-toolbar" style={{ gap: "var(--s3)", alignItems: "center" }}>
            <input
              type="search"
              className="tp-input"
              style={{ maxWidth: 280 }}
              placeholder="Search name, gene or ID…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              aria-label="Filter analyses"
            />
            <select
              className="tp-select tp-select--inline"
              value={modeFilter}
              onChange={(e) => setModeFilter(e.target.value as EditingMode | "ALL")}
              aria-label="Filter by type"
            >
              {MODES.map((m) => (
                <option key={m.value} value={m.value}>
                  {m.label}
                </option>
              ))}
            </select>
            {(query || modeFilter !== "ALL") && (
              <span className="tp-muted" style={{ fontSize: "var(--fs-xs)" }}>
                Showing {filtered.length} of {data.length}
              </span>
            )}
          </div>

          {filtered.length === 0 ? (
            <p className="tp-muted" style={{ padding: "var(--s4) 0" }}>
              No analyses match your search.
            </p>
          ) : (
            <table className="tp-table">
              <thead>
                <tr>
                  <th style={{ cursor: "pointer", userSelect: "none" }} onClick={() => toggleSort("name")}>
                    Name {sortKey === "name" && (sortAsc ? "↑" : "↓")}
                  </th>
                  <th style={{ cursor: "pointer", userSelect: "none" }} onClick={() => toggleSort("mode")}>
                    Type {sortKey === "mode" && (sortAsc ? "↑" : "↓")}
                  </th>
                  <th style={{ cursor: "pointer", userSelect: "none" }} onClick={() => toggleSort("gene")}>
                    Gene {sortKey === "gene" && (sortAsc ? "↑" : "↓")}
                  </th>
                  <th className="num" style={{ cursor: "pointer", userSelect: "none" }} onClick={() => toggleSort("samples")}>
                    Samples {sortKey === "samples" && (sortAsc ? "↑" : "↓")}
                  </th>
                  <th style={{ cursor: "pointer", userSelect: "none" }} onClick={() => toggleSort("created")}>
                    Created {sortKey === "created" && (sortAsc ? "↑" : "↓")}
                  </th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((a) => (
                  <tr key={a.id}>
                    <td>
                      <Link to={`/analyses/${a.id}`}>{a.name}</Link>
                    </td>
                    <td>{MODE_LABEL[a.mode]}</td>
                    <td className="mono">{a.gene_symbol ?? "–"}</td>
                    <td className="num">
                      {a.sample_count}
                      {a.failed_count > 0 && <span className="tp-muted"> ({a.failed_count} failed)</span>}
                    </td>
                    <td>{formatDate(a.created_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </>
      )}
    </>
  );
}
