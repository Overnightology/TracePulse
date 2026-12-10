import type { KeyboardEvent } from "react";

export interface SegmentedOption<T extends string> {
  value: T;
  label: string;
}

export function Segmented<T extends string>(props: {
  label: string;
  value: T | null; // null: nothing chosen yet
  options: SegmentedOption<T>[];
  onChange: (value: T) => void;
  testId?: string;
}) {
  const { label, value, options, onChange, testId } = props;
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
    e.preventDefault();
    const i = options.findIndex((o) => o.value === value);
    const step = i < 0 ? 1 : e.key === "ArrowRight" ? 1 : options.length - 1;
    onChange(options[(i + step) % options.length].value);
  };
  return (
    <div className="tp-segmented" role="radiogroup" aria-label={label} onKeyDown={onKeyDown} data-testid={testId}>
      {options.map((o, i) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={o.value === value}
          tabIndex={o.value === value || (value === null && i === 0) ? 0 : -1}
          className="tp-segmented-option"
          onClick={() => onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
