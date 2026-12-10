import * as RTabs from "@radix-ui/react-tabs";
import type { ReactNode } from "react";

export interface TabItem {
  value: string;
  label: string;
  content: ReactNode;
}

export function Tabs({ items, value, onChange }: { items: TabItem[]; value: string; onChange: (value: string) => void }) {
  return (
    <RTabs.Root value={value} onValueChange={onChange} className="tp-tabs">
      <RTabs.List className="tp-tabs-list" aria-label="Result views">
        {items.map((t) => (
          <RTabs.Trigger key={t.value} value={t.value} className="tp-tabs-trigger">
            {t.label}
          </RTabs.Trigger>
        ))}
      </RTabs.List>
      {items.map((t) => (
        <RTabs.Content key={t.value} value={t.value} className="tp-tabs-content">
          {t.content}
        </RTabs.Content>
      ))}
    </RTabs.Root>
  );
}
