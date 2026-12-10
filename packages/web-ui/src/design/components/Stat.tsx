import type { HelpKey } from "../../copy/help";
import { HelpTip } from "./HelpTip";

export function Stat(props: { label: string; help: HelpKey; value: string; detail?: string; tone?: "ok" | "warn" | "bad" }) {
  const { label, help, value, detail, tone } = props;
  return (
    <div className="tp-stat">
      <div className="tp-stat-label">
        {label}
        <HelpTip topic={help} />
      </div>
      <div className={`tp-stat-value num ${tone ? `tp-tone--${tone}` : ""}`}>{value}</div>
      {detail && <div className="tp-stat-detail">{detail}</div>}
    </div>
  );
}
