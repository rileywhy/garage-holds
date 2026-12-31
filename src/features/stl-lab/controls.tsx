import type { ReactNode } from "react";

export function Range({
  label,
  value,
  min,
  max,
  step = 1,
  suffix = "",
  shown = `${value}${suffix}`,
  change,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  suffix?: string;
  // The value in words, when it is not the slider's own.
  shown?: string;
  change: (value: number) => void;
}) {
  return (
    <label className="lab-field">
      {label} · {shown}
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(event) => change(event.target.valueAsNumber)}
      />
    </label>
  );
}

export function Toggle({
  checked,
  disabled,
  onChange,
  children,
}: {
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
  children: ReactNode;
}) {
  return (
    <label className="lab-toggle">
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
      />
      {children}
    </label>
  );
}

// One choice out of a few, side by side.
export function Choices<Value extends string>({
  label,
  options,
  value,
  disabled,
  className,
  onChange,
}: {
  label: string;
  options: readonly (readonly [Value, string])[];
  value: Value;
  disabled?: boolean;
  className?: string;
  onChange: (value: Value) => void;
}) {
  return (
    <div className={className} role="group" aria-label={label}>
      {options.map(([option, text]) => (
        <button
          key={option}
          type="button"
          aria-pressed={value === option}
          disabled={disabled}
          onClick={() => onChange(option)}
        >
          {text}
        </button>
      ))}
    </div>
  );
}
