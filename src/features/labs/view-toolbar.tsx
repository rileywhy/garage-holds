"use client";

import type { RefObject } from "react";
import { RotateCcw, ZoomIn, ZoomOut } from "lucide-react";
import {
  VIEW_LABELS,
  type Viewer,
  type ViewName,
} from "@/features/model-viewer/viewer";

// The toolbar above the viewer: the same views in the same order for every
// lab (less any a lab leaves out), zoom, fit and the way back to the start.
export function ViewToolbar({
  views,
  view,
  viewer,
  ready = true,
  onView,
  onReset,
}: {
  views: ViewName[];
  view: ViewName;
  viewer: RefObject<Viewer | null>;
  ready?: boolean;
  onView: (view: ViewName) => void;
  // The way back to the start, for a lab that has one.
  onReset?: () => void;
}) {
  return (
    <div className="lab-toolbar" role="group" aria-label="Preview angle">
      {views.map((name) => (
        <button
          type="button"
          key={name}
          aria-pressed={view === name}
          onClick={() => onView(name)}
        >
          {VIEW_LABELS[name]}
        </button>
      ))}
      <button
        type="button"
        className="lab-toolbar-end"
        aria-label="Zoom in"
        title="Zoom in (+)"
        onClick={() => viewer.current?.zoom(1.25)}
      >
        <ZoomIn size={14} aria-hidden="true" />
      </button>
      <button
        type="button"
        aria-label="Zoom out"
        title="Zoom out (−)"
        onClick={() => viewer.current?.zoom(0.8)}
      >
        <ZoomOut size={14} aria-hidden="true" />
      </button>
      <button
        type="button"
        title="Fit the whole hold in view (0)"
        onClick={() => viewer.current?.fit()}
      >
        Fit view
      </button>
      {onReset && (
        <button type="button" disabled={!ready} onClick={onReset}>
          <RotateCcw size={13} />
          Reset
        </button>
      )}
    </div>
  );
}
