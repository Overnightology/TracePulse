import * as Tooltip from "@radix-ui/react-tooltip";
import { useState } from "react";
import { help, type HelpKey } from "../../copy/help";

export function HelpTip({ topic }: { topic: HelpKey }) {
  const entry = help[topic];
  // Hover opens it with a mouse; a tap opens and closes it on a touch screen, where there is no hover
  const [open, setOpen] = useState(false);
  return (
    <Tooltip.Root delayDuration={150} open={open} onOpenChange={setOpen}>
      <Tooltip.Trigger asChild>
        <button
          type="button"
          className="tp-help"
          aria-label={`About ${entry.title}`}
          onClick={(e) => {
            e.preventDefault();
            setOpen((o) => !o);
          }}
        >
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <circle cx="8" cy="8" r="6.5" fill="none" stroke="currentColor" strokeWidth="1.3" />
            <path d="M8 7.2v4" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
            <circle cx="8" cy="4.9" r="0.9" fill="currentColor" />
          </svg>
        </button>
      </Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Content className="tp-tooltip" side="top" align="start" sideOffset={6} collisionPadding={12}>
          {entry.body}
          <Tooltip.Arrow className="tp-tooltip-arrow" />
        </Tooltip.Content>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
}
