import type { ReactNode } from "react";
import type { HelpKey } from "../../copy/help";
import { HelpTip } from "./HelpTip";

export function Card({ title, help, children }: { title: string; help?: HelpKey; children: ReactNode }) {
  return (
    <section className="tp-card">
      <header className="tp-card-head">
        <h2 className="tp-label">{title}</h2>
        {help && <HelpTip topic={help} />}
      </header>
      {children}
    </section>
  );
}
