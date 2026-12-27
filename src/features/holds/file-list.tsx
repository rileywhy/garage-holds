"use client";

import { useState } from "react";
import { Download, LoaderCircle } from "lucide-react";
import { trackEvent } from "@/features/analytics/events";
import { formatBytes } from "./catalog";
import { canMirror, mirrorFile, mirroredName } from "./mirror";
import { useMirrored } from "./mirrored";
import type { ModelFile } from "./types";

// A design page's files. The buttons give the maker's originals; with the
// page's Mirror switch on, they give the hold left for right instead.
export function FileList({
  files,
  hold,
}: {
  files: ModelFile[];
  hold: string;
}) {
  const [mirrored, setMirrored] = useMirrored();
  return (
    <>
      {files.some((file) => file.url && canMirror(file.extension)) && (
        <label className="lab-toggle">
          <input
            type="checkbox"
            checked={mirrored}
            onChange={() => setMirrored(!mirrored)}
          />
          Mirror left to right
        </label>
      )}
      <ul className="download-list">
        {files.map((file) =>
          mirrored ? (
            <MirroredFile key={file.id} file={file} hold={hold} />
          ) : (
            <OriginalFile key={file.id} file={file} hold={hold} />
          ),
        )}
      </ul>
    </>
  );
}

function OriginalFile({ file, hold }: { file: ModelFile; hold: string }) {
  const { url, name, extension } = file;
  return (
    <li>
      <span className="file-extension">{extension.toUpperCase()}</span>
      <div>
        <strong title={name}>{name}</strong>
        <small>{formatBytes(file.bytes)} · Original file</small>
      </div>
      {url ? (
        <a
          href={url}
          className="icon-button"
          aria-label={`Download ${name}`}
          download={name}
          onClick={() => trackEvent({ name: "download_file", hold, extension })}
        >
          <Download size={18} />
        </a>
      ) : (
        <span className="icon-button" aria-hidden="true">
          <Download size={18} />
        </span>
      )}
    </li>
  );
}

// The mirrored copy is made in the browser from the original and never
// stored. An expired link is not renewed here as it is for previews: that
// could answer with the simplified preview copy, which is not for printing.
function MirroredFile({ file, hold }: { file: ModelFile; hold: string }) {
  const [working, setWorking] = useState(false);
  const [problem, setProblem] = useState("");
  const { url, extension } = file;
  const type = extension.toUpperCase();
  const possible = canMirror(extension);
  const name = possible ? mirroredName(file.name) : file.name;

  async function save() {
    if (!url) return;
    setWorking(true);
    setProblem("");
    try {
      const response = await fetch(url);
      if (!response.ok) throw new Error("Could not load this file.");
      const original = await response.arrayBuffer();
      const copy = await mirrorFile(original, extension).catch(() => null);
      if (!copy) {
        setProblem(
          `This ${type} can’t be mirrored here. Turn Mirror off for the original.`,
        );
        return;
      }
      const link = document.createElement("a");
      link.href = URL.createObjectURL(
        new Blob([copy], { type: "application/octet-stream" }),
      );
      link.download = name;
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
      trackEvent({ name: "download_file", hold, extension });
    } catch {
      setProblem("Could not load this file. Reload the page and try again.");
    } finally {
      setWorking(false);
    }
  }

  return (
    <li>
      <span className="file-extension">{type}</span>
      <div>
        <strong title={name}>{name}</strong>
        {problem ? (
          <small role="alert">{problem}</small>
        ) : (
          <small>
            {possible
              ? "Mirrored copy, left for right"
              : `${type} files can’t be mirrored here. Turn Mirror off for the original.`}
          </small>
        )}
      </div>
      <button
        type="button"
        className="icon-button"
        aria-label={possible ? `Download ${name}` : `${name} can’t be mirrored`}
        disabled={!url || !possible || working}
        onClick={() => void save()}
      >
        {working ? (
          <LoaderCircle size={18} className="spin" />
        ) : (
          <Download size={18} />
        )}
      </button>
    </li>
  );
}
