"use client";

import { PATTERNS, type TexturePattern } from "@/features/textures/height-map";
import { ROCK_PATTERNS } from "@/features/textures/rock-patterns";
import { Range, Toggle } from "./controls";
import styles from "./stl-lab.module.css";

const DEFAULT_DENSITY: Partial<Record<TexturePattern, number>> = {
  "sweeping-strata": 2,
  strata: 5,
  flecks: 6,
  shoals: 4,
  sandstone: 6,
  dimples: 8,
  "granite-grain": 8,
  "granite-crystals": 3,
  "basalt-vesicles": 6,
};

export const MESH_DETAIL = {
  coarse: { edge: 3.2, budget: 35_000 },
  standard: { edge: 1.6, budget: 120_000 },
  fine: { edge: 0.75, budget: 500_000 },
} as const;

export interface Texture {
  on: boolean;
  pattern: TexturePattern;
  seed: number;
  density: number;
  tileMm: number;
  depthMm: number;
  midlevel: number;
  contrast: number;
  detail: number;
  rotation: number;
  offsetX: number;
  offsetY: number;
  reverse: boolean;
  meshDetail: keyof typeof MESH_DETAIL;
}

export const DEFAULT_TEXTURE: Texture = {
  on: true,
  pattern: "font-sandstone",
  seed: 73,
  density: 4,
  tileMm: 60,
  depthMm: 1,
  midlevel: 0.5,
  contrast: 1.25,
  detail: 0.5,
  rotation: 0,
  offsetX: 0,
  offsetY: 0,
  reverse: false,
  meshDetail: "fine",
};

export const isRock = (pattern: TexturePattern) =>
  Object.hasOwn(ROCK_PATTERNS, pattern);

const formatDegrees = (degrees: number) => `${Math.round(degrees * 10) / 10}°`;

export function TexturePanel({
  texture,
  turned,
  orcaTileMm,
  mirrored,
  change,
}: {
  texture: Texture;
  // The rotation as it tiles (see seamlessTurn).
  turned: { degrees: number; repeats: number };
  orcaTileMm: number;
  // Settings belong to the hold as it was opened. Mirrored, a turn or a
  // shift across runs the other way, so those two sliders do as well.
  mirrored: boolean;
  change: (change: Partial<Texture>) => void;
}) {
  const { pattern, density } = texture;
  const side = (value: number) => (mirrored ? 0 - value : value);
  return (
    <>
      <Toggle checked={texture.on} onChange={(on) => change({ on })}>
        Texture this hold
      </Toggle>
      {texture.on && (
        <>
          <label className="lab-field">
            Pattern
            <select
              value={pattern}
              onChange={(event) => {
                const selected = event.target.value as TexturePattern;
                change({
                  pattern: selected,
                  density: DEFAULT_DENSITY[selected] ?? 4,
                  midlevel:
                    selected === "dimples" ? 1 : isRock(selected) ? 0.5 : 0,
                  reverse: false,
                });
              }}
            >
              <optgroup label="Rock textures">
                {Object.entries(ROCK_PATTERNS).map(([key, label]) => (
                  <option value={key} key={key}>
                    {label}
                  </option>
                ))}
              </optgroup>
              <optgroup label="Other patterns">
                {Object.entries(PATTERNS)
                  .filter(([key]) => !Object.hasOwn(ROCK_PATTERNS, key))
                  .map(([key, label]) => (
                    <option value={key} key={key}>
                      {label}
                    </option>
                  ))}
              </optgroup>
            </select>
          </label>
          <Range
            label="Texture scale"
            value={texture.tileMm}
            min={5}
            max={240}
            suffix=" mm"
            change={(tileMm) => change({ tileMm })}
          />
          <Range
            label="Relief depth"
            value={texture.depthMm}
            shown={`${texture.depthMm.toFixed(2)} mm`}
            min={0}
            max={6}
            step={0.05}
            change={(depthMm) => change({ depthMm })}
          />
          <Range
            label={
              pattern === "sweeping-strata"
                ? "Strokes"
                : pattern === "sandstone"
                  ? "Bands"
                  : "Density"
            }
            value={density}
            min={1}
            max={18}
            change={(density) => change({ density })}
          />
          <Range
            label="Rotation"
            value={side(texture.rotation)}
            shown={formatDegrees(side(turned.degrees))}
            min={-180}
            max={180}
            change={(rotation) => change({ rotation: side(rotation) })}
          />
          {turned.repeats > 1 && (
            <p className="lab-hint">
              Snapped to the nearest angle that still tiles seamlessly. Set
              Orca&rsquo;s tile size to {orcaTileMm} mm to keep this scale.
            </p>
          )}
          <Toggle
            checked={texture.reverse}
            onChange={(reverse) => change({ reverse })}
          >
            Reverse relief
          </Toggle>
          <button
            type="button"
            className="button button-outline"
            onClick={() => change({ seed: texture.seed + 1 })}
          >
            Generate variation
          </button>
          <details className={styles.more}>
            <summary>Texture adjustments</summary>
            <div className="lab-panel">
              <Range
                label="Contrast"
                value={texture.contrast}
                min={0.25}
                max={3}
                step={0.05}
                change={(contrast) => change({ contrast })}
              />
              {isRock(pattern) && (
                <Range
                  label="Fine grain"
                  value={texture.detail}
                  min={0}
                  max={1}
                  step={0.05}
                  change={(detail) => change({ detail })}
                />
              )}
              <Range
                label="Midlevel"
                value={texture.midlevel}
                min={0}
                max={1}
                step={0.05}
                change={(midlevel) => change({ midlevel })}
              />
              <p className="lab-hint">
                Midlevel is the gray that stays at the original surface. Lower
                tones cut in and higher tones rise.
              </p>
              <Range
                label="Horizontal shift"
                value={side(texture.offsetX)}
                min={-120}
                max={120}
                suffix=" mm"
                change={(offsetX) => change({ offsetX: side(offsetX) })}
              />
              <Range
                label="Vertical shift"
                value={texture.offsetY}
                min={-120}
                max={120}
                suffix=" mm"
                change={(offsetY) => change({ offsetY })}
              />
              <label className="lab-field">
                Mesh detail
                <select
                  value={texture.meshDetail}
                  onChange={(event) =>
                    change({
                      meshDetail: event.target.value as Texture["meshDetail"],
                    })
                  }
                >
                  <option value="coarse">Coarse</option>
                  <option value="standard">Standard</option>
                  <option value="fine">Fine</option>
                </select>
              </label>
              <p className="lab-hint">
                Higher mesh detail can reveal finer grain. The triangle budget
                still limits dense holds.
              </p>
            </div>
          </details>
        </>
      )}
    </>
  );
}
