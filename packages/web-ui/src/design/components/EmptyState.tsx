import type { ReactNode } from "react";

export function EmptyState({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="tp-empty">
      <p className="tp-empty-title">{title}</p>
      {children}
    </div>
  );
}
