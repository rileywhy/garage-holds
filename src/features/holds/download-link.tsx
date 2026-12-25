"use client";

import { useState } from "react";
import { Download, FlipHorizontal2, LoaderCircle } from "lucide-react";
import { trackEvent } from "@/features/analytics/events";
import { mirrorStl, mirroredName } from "./mirror";

// The download button on a design page, counted per file type.
export function DownloadLink({
  url,
  name,
  hold,
  extension,
}: {
  url: string;
  name: string;
  hold: string;
  extension: string;
}) {
  return (
    <a
      href={url}
      className="icon-button"
      aria-label={`Download ${name}`}
      download={name}
      onClick={() => trackEvent({ name: "download_file", hold, extension })}
    >
      <Download size={18} />
    </a>
  );
}

// The same STL left for right, made in the browser from the original file.
// An expired link is not renewed here as it is for previews: that could
// answer with the simplified preview copy, which is not for printing.
export function MirroredDownload({
  url,
  name,
  hold,
}: {
  url: string;
  name: string;
  hold: string;
}) {
  const [state, setState] = useState<"idle" | "working" | "failed">("idle");
  async function save() {
    setState("working");
    try {
      const response = await fetch(url);
      if (!response.ok) throw new Error("Could not load this STL.");
      const mirrored = mirrorStl(await response.arrayBuffer());
      const link = document.createElement("a");
      link.href = URL.createObjectURL(
        new Blob([mirrored], { type: "model/stl" }),
      );
      link.download = mirroredName(name);
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
      trackEvent({ name: "download_file", hold, extension: "stl" });
      setState("idle");
    } catch {
      setState("failed");
    }
  }
  return (
    <>
      {state === "failed" && (
        <small role="alert">Could not mirror. Reload the page.</small>
      )}
      <button
        type="button"
        className="icon-button"
        aria-label={`Download ${name} mirrored`}
        title="Download mirrored, left for right"
        disabled={state === "working"}
        onClick={() => void save()}
      >
        {state === "working" ? (
          <LoaderCircle size={18} className="spin" />
        ) : (
          <FlipHorizontal2 size={18} />
        )}
      </button>
    </>
  );
}
