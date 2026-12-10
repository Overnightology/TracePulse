import { useState } from "react";
import { api } from "../../../api/client";
import type { LlmAssessment, RecordSample } from "../../../api/types";
import { Badge } from "../../../design/components/Badge";
import { Button } from "../../../design/components/Button";
import { useCopyFeedback } from "../../../lib/useCopy";

export function Assessment({ recordId, sample }: { recordId: string; sample: RecordSample }) {
  const [assessment, setAssessment] = useState<LlmAssessment | null>(sample.assessment ?? null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const write = () => {
    setLoading(true);
    setError(null);
    api.writeAssessment(recordId, sample.sample_id).then(
      (a) => {
        setAssessment(a);
        setLoading(false);
      },
      (e: Error) => {
        setError(e.message);
        setLoading(false);
      }
    );
  };

  const button = (
    <Button onClick={write} disabled={loading}>
      {loading ? "Writing…" : assessment ? "Rewrite" : "Write assessment"}
    </Button>
  );
  const { copied, copy } = useCopyFeedback();

  if (!assessment) {
    return (
      <div className="tp-row">
        {button}
        {error && <p className="tp-error">{error}</p>}
      </div>
    );
  }
  return (
    <div className="tp-assessment">
      <div className="tp-row" style={{ alignItems: "center" }}>
        {assessment.grounded ? <Badge tone="ok">Matches the data</Badge> : <Badge tone="warn">Unverified claims</Badge>}
        <span className="tp-muted">{assessment.model}</span>
        {button}
        <Button size="sm" onClick={() => copy(assessment.text)}>
          {copied ? "Copied!" : "Copy"}
        </Button>
      </div>
      {!assessment.grounded && (
        <ul className="tp-list tp-assessment-issues">
          {assessment.issues.map((issue, i) => (
            <li key={i}>{issue}</li>
          ))}
        </ul>
      )}
      <div className="tp-assessment-text">{assessment.text}</div>
      {error && <p className="tp-error">{error}</p>}
    </div>
  );
}
