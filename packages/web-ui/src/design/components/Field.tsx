import type { ReactNode } from "react";
import type { HelpKey } from "../../copy/help";
import { HelpTip } from "./HelpTip";

export type FieldStatus = { tone: "ok" | "bad" | "muted"; text: string } | null;

export function Field(props: { label: string; help?: HelpKey; htmlFor?: string; status?: FieldStatus; children: ReactNode }) {
  const { label, help, htmlFor, status, children } = props;
  return (
    <div className="tp-field">
      <div className="tp-field-label">
        {htmlFor ? <label htmlFor={htmlFor}>{label}</label> : <span>{label}</span>}
        {help && <HelpTip topic={help} />}
      </div>
      {children}
      {status && (
        <div className={`tp-field-status tp-field-status--${status.tone}`} role="status">
          {status.text}
        </div>
      )}
    </div>
  );
}
