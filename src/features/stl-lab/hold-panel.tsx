"use client";

import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";
import { FileUp } from "lucide-react";
import { signInPath } from "@/features/auth/redirects";
import type { Move } from "@/features/holds/orientation";
import { labSettingsHref } from "@/features/lab-link/lab-link";
import {
  loadSavedPresets,
  PRESET_LAB_NAMES,
  PRESET_LABS,
} from "@/features/lab-presets/saved-presets";
import {
  canImportPreset,
  SOURCE_GROUPS,
  type HoldSourceOption,
} from "@/features/textures/source-options";
import styles from "./stl-lab.module.css";

const TURNS: { id: Move; label: string }[] = [
  { id: "flip", label: "Flip over" },
  { id: "tip", label: "Tip forward" },
  { id: "roll", label: "Roll sideways" },
  { id: "turn", label: "Turn" },
];

export interface SavedSources {
  options: HoldSourceOption[];
  unavailable: boolean;
  signedIn: boolean;
}

// Where the hold comes from: a file, a Garage Holds link, or something they
// saved here.
export function HoldPanel({
  saved,
  loading,
  error,
  isSample,
  canTurn,
  onFile,
  onLink,
  onTurn,
  onSample,
}: {
  saved: SavedSources;
  loading: boolean;
  error: string;
  isSample: boolean;
  canTurn: boolean;
  onFile: (file: File) => void;
  onLink: (link: string, label?: string) => void;
  onTurn: (move: Move) => void;
  onSample: () => void;
}) {
  const [link, setLink] = useState("");
  const [over, setOver] = useState(false);
  const options = [...saved.options, ...useBrowserPresets()];

  function openLink(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (link.trim()) onLink(link);
  }

  return (
    <>
      <label
        className={`dropzone ${styles.drop} ${over ? "dragging" : ""}`}
        onDragOver={(event) => {
          event.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(event) => {
          event.preventDefault();
          setOver(false);
          const file = event.dataTransfer.files[0];
          if (file) onFile(file);
        }}
      >
        <FileUp size={22} strokeWidth={1.5} aria-hidden="true" />
        <strong>Open an STL</strong>
        <span className="lab-hint">Drop a file here or tap to choose one</span>
        <input
          type="file"
          accept=".stl"
          className="sr-only"
          aria-label="Open an STL"
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (file) onFile(file);
            event.target.value = "";
          }}
        />
      </label>
      <form onSubmit={openLink} className="lab-field">
        <label htmlFor="stl-lab-link">Or paste a Garage Holds link</label>
        <div className={styles.link}>
          <input
            id="stl-lab-link"
            type="text"
            inputMode="url"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            value={link}
            onChange={(event) => setLink(event.target.value)}
            placeholder="garageholds.com/holds/…"
          />
          <button className="button button-outline" disabled={loading}>
            Open
          </button>
        </div>
        <span className="lab-hint">
          A hold from the pile, or a link copied in any lab. Holds from other
          sites open as files.
        </span>
      </form>
      <div className="lab-field">
        <label htmlFor="stl-lab-saved">Or pick from your saved holds</label>
        {options.length > 0 && (
          <select
            id="stl-lab-saved"
            value=""
            disabled={loading}
            onChange={(event) => {
              const picked = options.find(
                (option) => option.id === event.target.value,
              );
              if (picked) onLink(picked.link, picked.label);
            }}
          >
            <option value="" disabled>
              Choose a hold or preset
            </option>
            {SOURCE_GROUPS.map((group) => {
              const inGroup = options.filter((o) => o.group === group);
              return (
                inGroup.length > 0 && (
                  <optgroup key={group} label={group}>
                    {inGroup.map(({ id, label, lab }) => (
                      <option key={id} value={id}>
                        {lab ? `${label} · ${PRESET_LAB_NAMES[lab]}` : label}
                      </option>
                    ))}
                  </optgroup>
                )
              );
            })}
          </select>
        )}
        <span className="lab-hint">
          {saved.unavailable && "Some saved holds could not be loaded. "}
          {!saved.signedIn ? (
            <>
              <Link href={signInPath("/make/texture")}>Sign in</Link> to pick
              from the holds and presets on your account.
            </>
          ) : options.length ? (
            <Link href="/saved">See everything you saved</Link>
          ) : (
            <>
              Nothing saved yet. <Link href="/">Browse the pile</Link> and save
              a hold with an STL.
            </>
          )}
        </span>
      </div>
      {error && (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      )}
      {canTurn && (
        <div className="lab-field">
          <span>Lay it another way</span>
          <div className={styles.pills} role="group" aria-label="Turn the hold">
            {TURNS.map((turn) => (
              <button
                key={turn.id}
                type="button"
                disabled={loading}
                onClick={() => onTurn(turn.id)}
              >
                {turn.label}
              </button>
            ))}
          </div>
          <span className="lab-hint">
            The flat back goes on the wall. Turning the hold starts its holes
            and paint again.
          </span>
        </div>
      )}
      {!isSample && (
        <button
          type="button"
          className="button button-outline"
          onClick={onSample}
        >
          Use sample hold
        </button>
      )}
    </>
  );
}

// Presets kept in this browser rather than on an account.
function useBrowserPresets() {
  const [options, setOptions] = useState<HoldSourceOption[]>([]);
  useEffect(() => {
    let active = true;
    function refresh() {
      if (!active) return;
      setOptions(
        PRESET_LABS.filter(canImportPreset).flatMap((lab) =>
          loadSavedPresets(lab).map((preset) => ({
            id: `local:${lab}:${preset.id}`,
            lab,
            label: preset.name,
            link: labSettingsHref(`/make/${lab}`, preset.search),
            group: "This browser" as const,
          })),
        ),
      );
    }
    queueMicrotask(refresh);
    window.addEventListener("storage", refresh);
    return () => {
      active = false;
      window.removeEventListener("storage", refresh);
    };
  }, []);
  return options;
}
