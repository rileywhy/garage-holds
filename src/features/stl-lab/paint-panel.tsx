"use client";

import { Choices, Range, Toggle } from "./controls";
import styles from "./stl-lab.module.css";

export type PaintMode = "orbit" | "paint" | "erase";
export interface BrushSettings {
  diameter: number;
  softness: number;
  opacity: number;
}

const MODES = [
  ["orbit", "Turn view"],
  ["paint", "Paint"],
  ["erase", "Erase"],
] as const;

// Where the texture goes: over the whole hold until some of it is painted
// or erased.
export function PaintPanel({
  textured,
  mode,
  brush,
  painted,
  canUndo,
  disabled,
  onTexture,
  onMode,
  onBrush,
  onUndo,
  onClear,
  onCover,
}: {
  textured: boolean;
  mode: PaintMode;
  brush: BrushSettings;
  painted: boolean;
  canUndo: boolean;
  // No 3D view to paint on.
  disabled: boolean;
  onTexture: () => void;
  onMode: (mode: PaintMode) => void;
  onBrush: (change: Partial<BrushSettings>) => void;
  onUndo: () => void;
  onClear: () => void;
  onCover: () => void;
}) {
  if (!textured)
    return (
      <>
        <p className="lab-hint">Turn the texture on to paint where it goes.</p>
        <Toggle checked={false} onChange={onTexture}>
          Texture this hold
        </Toggle>
      </>
    );
  return (
    <>
      <Choices
        label="Dragging on the hold"
        className={styles.segments}
        options={MODES}
        value={mode}
        disabled={disabled}
        onChange={onMode}
      />
      <p className="lab-hint">
        Drag on the hold to paint. The first stroke starts from a bare hold;
        erasing starts from full coverage. Screw and bolt holes stay smooth
        either way.
      </p>
      <Range
        label="Brush diameter"
        value={brush.diameter}
        min={2}
        max={80}
        suffix=" mm"
        change={(diameter) => onBrush({ diameter })}
      />
      <Range
        label="Edge fade"
        value={Math.round(brush.softness * 100)}
        min={0}
        max={100}
        suffix="%"
        change={(value) => onBrush({ softness: value / 100 })}
      />
      <Range
        label="Brush strength"
        value={Math.round(brush.opacity * 100)}
        min={5}
        max={100}
        step={5}
        suffix="%"
        change={(value) => onBrush({ opacity: value / 100 })}
      />
      <div className={styles.actions}>
        <button
          type="button"
          className="button button-outline"
          disabled={!canUndo}
          onClick={onUndo}
        >
          Undo
        </button>
        <button
          type="button"
          className="button button-outline"
          onClick={onClear}
        >
          Clear coverage
        </button>
        <button
          type="button"
          className="button button-outline"
          disabled={!painted}
          onClick={onCover}
        >
          Cover whole hold
        </button>
      </div>
    </>
  );
}
