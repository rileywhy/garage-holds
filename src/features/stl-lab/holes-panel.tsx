"use client";

import type { Parameters, Preview } from "@/features/hold-lab/api";
import { ControlRow } from "@/features/hold-lab/control-row";
import { CUSTOM_HOLES } from "@/features/hold-lab/custom-mounting";
import { CustomMountingEditor } from "@/features/hold-lab/custom-mounting-editor";
import { Choices } from "./controls";
import {
  HARDWARE,
  MAX_AUTO,
  countHoles,
  holeWords,
  type HoleCounts,
  type HoleMode,
} from "./holes";
import styles from "./stl-lab.module.css";

const MODES = [
  ["none", "None"],
  ["auto", "Automatic"],
  ["hand", "By hand"],
] as const;

// Screw and bolt holes: none, fitted for them, or placed on the hold.
export function HolesPanel({
  mode,
  counts,
  drilled,
  placed,
  sizes,
  own,
  notes,
  preview,
  color,
  disabled,
  onMode,
  onCounts,
  onPlaced,
  onSizes,
}: {
  mode: HoleMode;
  counts: HoleCounts | null;
  // The holes the automatic layout came back with.
  drilled: string;
  placed: string;
  sizes: Parameters;
  // How many the hold came with.
  own: number;
  notes: string[];
  preview: Pick<Preview, "vertices" | "faces" | "mounting_notes"> | null;
  color: number;
  disabled: boolean;
  onMode: (mode: HoleMode) => void;
  onCounts: (counts: HoleCounts | null) => void;
  onPlaced: (holes: string) => void;
  onSizes: (sizes: Parameters) => void;
}) {
  const fitted = counts ?? countHoles(drilled);
  const shown = mode === "hand" ? countHoles(placed) : fitted;
  return (
    <>
      {(own > 0 || mode === "none") && (
        <p className="lab-hint">
          {own
            ? `This hold came with ${own} screw or bolt ${
                own === 1 ? "hole. It stays" : "holes. They stay"
              }, and any you add here go beside ${own === 1 ? "it" : "them"}.`
            : "This hold has no screw or bolt holes yet. Have them fitted, or place them yourself."}
        </p>
      )}
      <Choices
        label="Screw and bolt holes"
        className={styles.segments}
        options={MODES}
        value={mode}
        disabled={disabled}
        onChange={onMode}
      />
      {mode === "auto" && (
        <>
          <div className={styles.counts}>
            {(["bolts", "screws"] as const).map((kind) => (
              <label key={kind} className="lab-field">
                {kind === "bolts" ? "Bolts" : "Screws"}
                <select
                  value={fitted[kind]}
                  onChange={(event) =>
                    onCounts({ ...fitted, [kind]: Number(event.target.value) })
                  }
                >
                  {Array.from({ length: MAX_AUTO[kind] + 1 }, (_, count) => (
                    <option
                      key={count}
                      value={count}
                      disabled={
                        !count && !fitted[kind === "bolts" ? "screws" : "bolts"]
                      }
                    >
                      {count}
                    </option>
                  ))}
                </select>
              </label>
            ))}
          </div>
          <p className="lab-hint">
            {counts
              ? "Spread out as far as they fit, each recess inside the hold. "
              : `Chosen for this hold's size${
                  drilled ? `: ${holeWords(fitted)}` : ""
                }. `}
            Switch to By hand to move them from where they are.
          </p>
          {counts && (
            <button
              type="button"
              className="button button-outline"
              onClick={() => onCounts(null)}
            >
              Choose for me
            </button>
          )}
        </>
      )}
      {mode === "hand" && (
        <CustomMountingEditor
          preview={preview}
          parameters={{ ...sizes, [CUSTOM_HOLES]: placed }}
          color={color}
          onChange={onPlaced}
        />
      )}
      {mode === "auto" && notes.length > 0 && (
        <p className="lab-hint lab-mount-note">Check: {notes.join("; ")}.</p>
      )}
      {mode !== "none" &&
        HARDWARE.controls
          .filter(({ key }) =>
            key.startsWith("bolt_") ? shown.bolts > 0 : shown.screws > 0,
          )
          .map((control) => (
            <ControlRow
              key={control.key}
              control={control}
              value={Number(sizes[control.key])}
              disabled={disabled}
              clamp
              onChange={(key, value) => onSizes({ ...sizes, [key]: value })}
              onReset={() =>
                onSizes({
                  ...sizes,
                  [control.key]:
                    HARDWARE.defaults[
                      control.key as keyof typeof HARDWARE.defaults
                    ],
                })
              }
            />
          ))}
    </>
  );
}
