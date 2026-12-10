import type { ReactNode } from "react";

export function Badge({ tone, children }: { tone: "ok" | "warn" | "bad" | "neutral"; children: ReactNode }) {
  return <span className={`tp-badge tp-badge--${tone}`}>{children}</span>;
}
