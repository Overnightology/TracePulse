import type { Issue } from "../../api/types";

const RANK: Record<Issue["level"], number> = { error: 0, warning: 1, info: 2 };

/** The rule engine's notices, errors first. */
export function IssueNotices({ issues }: { issues: Issue[] }) {
  const sorted = [...issues].sort((a, b) => RANK[a.level] - RANK[b.level]);
  return (
    <>
      {sorted.map((issue) => (
        <p key={issue.code + issue.message} className={`tp-notice${issue.level === "warning" ? "" : ` tp-notice--${issue.level === "error" ? "bad" : "info"}`}`} role={issue.level === "error" ? "alert" : undefined}>
          {issue.message}
        </p>
      ))}
    </>
  );
}
