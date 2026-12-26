"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { BufferAttribute, BufferGeometry, Mesh } from "three";
import { STLExporter } from "three/addons/exporters/STLExporter.js";
import { Download, LoaderCircle } from "lucide-react";
import { ControlRow } from "@/features/hold-lab/control-row";
import { CustomMountingEditor } from "@/features/hold-lab/custom-mounting-editor";
import {
  CUSTOM_HOLES,
  formatHoles,
  seedHoles,
} from "@/features/hold-lab/custom-mounting";
import { mirrorOn, mirrorSettings } from "@/features/hold-lab/mirror";
import { mountingControlVisible } from "@/features/hold-lab/mounting";
import type { Parameters } from "@/features/hold-lab/api";
import { mirrorGeometry } from "@/features/holds/mirror";
import {
  DEFAULT_ORIENTATION,
  moveOrientation,
  type Move,
} from "@/features/holds/orientation";
import { holdGeometry } from "@/features/holds/stl-scene";
import { labRequest } from "@/features/labs/lab-request";
import { SafetyNote } from "@/features/legal/safety-note";
import { VIEWER_CONTROLS } from "@/features/model-viewer/gestures";
import {
  VIEW_LABELS,
  VIEW_ORDER,
  Viewer,
  isDarkTheme,
  type ViewName,
} from "@/features/model-viewer/viewer";
import { LAB_COPY } from "@/features/labs/conventions";
import hardware from "../../../tools/hold_hardware.json";
import {
  MAX_PACKED_BYTES,
  packMesh,
  rows,
  unpackMesh,
  weld,
  type PackedMesh,
} from "./mesh-codec";

const COLOR = 0x8eabb9;
const MAX_FILE_BYTES = 25 * 1024 * 1024;
const TURNS: { id: Move; label: string }[] = [
  { id: "flip", label: "Flip over" },
  { id: "tip", label: "Tip forward" },
  { id: "roll", label: "Roll sideways" },
  { id: "turn", label: "Turn" },
];

interface Source {
  name: string;
  data: ArrayBuffer;
  orientation: string;
  // Laid on its back on the wall plane, as every lab's hold is.
  mesh: PackedMesh;
}
interface Drilled {
  mesh: PackedMesh;
  notes: string[];
}

// The starting depth the labs pick for a hold this thick: two fifths of the
// way up, and never past 20 mm (automatic_seat in tools/hold_mounting.py).
function startingSeat(mesh: PackedMesh) {
  let depth = 0;
  for (let i = 2; i < mesh.positions.length; i += 3)
    depth = Math.max(depth, mesh.positions[i]);
  return Math.min(20, Math.max(2, Math.round(0.8 * depth) / 2));
}

function toGeometry({ positions, indices }: PackedMesh) {
  const shared = new BufferGeometry();
  shared.setAttribute("position", new BufferAttribute(positions, 3));
  shared.setIndex(new BufferAttribute(indices, 1));
  const geometry = shared.toNonIndexed();
  shared.dispose();
  geometry.computeVertexNormals();
  return geometry;
}

function layFlat(data: ArrayBuffer, orientation: string, mirrored: boolean) {
  const geometry = holdGeometry(data, orientation, true);
  try {
    if (mirrored) mirrorGeometry(geometry);
    return weld(geometry.getAttribute("position").array);
  } finally {
    geometry.dispose();
  }
}

// Screw or bolt holes for a hold made anywhere else: open its STL, place the
// holes in the same editor the other labs use, and download it drilled. The
// file is read here in the browser; the shape goes to /api/screw only to be
// drilled, and nothing is kept.
export function ScrewLab() {
  const [source, setSource] = useState<Source | null>(null);
  const [parameters, setParameters] = useState<Parameters>({
    ...hardware.defaults,
    screws: true,
    [CUSTOM_HOLES]: "",
  });
  const [drilled, setDrilled] = useState<Drilled | null>(null);
  const [working, setWorking] = useState(false);
  const [status, setStatus] = useState({
    text: "Open an STL to start.",
    error: false,
  });
  const [view, setView] = useState<ViewName>("three-quarter");
  const [viewerFailed, setViewerFailed] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const viewer = useRef<Viewer | null>(null);
  // Refit the view for a new or turned hold, not for the same one drilled.
  const fitted = useRef<PackedMesh | null>(null);
  const request = useRef<AbortController | null>(null);

  useEffect(() => {
    if (!box.current) return;
    try {
      viewer.current = new Viewer(box.current, {
        dark: isDarkTheme(),
        color: COLOR,
      });
    } catch {
      queueMicrotask(() => setViewerFailed(true));
    }
    return () => {
      viewer.current?.dispose();
      viewer.current = null;
      request.current?.abort();
    };
  }, []);

  const shown = drilled?.mesh ?? source?.mesh;
  useEffect(() => {
    if (!shown || !source) return;
    viewer.current?.setGeometry(
      toGeometry(shown),
      fitted.current !== source.mesh,
    );
    fitted.current = source.mesh;
  }, [shown, source]);

  const preview = useMemo(
    () =>
      source && {
        vertices: rows(source.mesh.positions),
        faces: rows(source.mesh.indices),
        mounting_notes: drilled?.notes,
      },
    [source, drilled],
  );

  // Any change makes the drilled copy out of date.
  function change(next: Parameters) {
    request.current?.abort();
    setWorking(false);
    setDrilled(null);
    setParameters(next);
    setStatus({ text: "Drill the holes to cut them.", error: false });
  }

  // A hold just opened or turned starts with one screw in its middle.
  function start(next: Omit<Source, "mesh">, mirrored: boolean) {
    const mesh = layFlat(next.data, next.orientation, mirrored);
    const settings = {
      ...parameters,
      mirror: mirrored,
      seat_depth: startingSeat(mesh),
    };
    setSource({ ...next, mesh });
    change({
      ...settings,
      [CUSTOM_HOLES]: formatHoles(
        seedHoles(
          { vertices: rows(mesh.positions), screws: [], bolts: [] },
          settings,
        ),
      ),
    });
  }

  function attempt(action: () => void) {
    try {
      action();
    } catch (error) {
      setStatus({ text: (error as Error).message, error: true });
    }
  }

  async function open(file: File | undefined) {
    if (!file) return;
    if (file.size > MAX_FILE_BYTES) {
      setStatus({ text: "Choose an STL under 25 MB.", error: true });
      return;
    }
    const data = await file.arrayBuffer();
    attempt(() =>
      start({ name: file.name, data, orientation: DEFAULT_ORIENTATION }, false),
    );
  }

  function mirror() {
    if (!source) return;
    const next = mirrorSettings(parameters);
    attempt(() => {
      const mesh = layFlat(source.data, source.orientation, mirrorOn(next));
      setSource({ ...source, mesh });
      change(next);
    });
  }

  async function drill() {
    if (!source) return;
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setWorking(true);
    setStatus({ text: "Drilling…", error: false });
    try {
      const settings = Object.fromEntries(
        [...Object.keys(hardware.defaults), CUSTOM_HOLES].map((key) => [
          key,
          parameters[key],
        ]),
      );
      const body = await packMesh(source.mesh, settings);
      if (body.byteLength > MAX_PACKED_BYTES)
        throw new Error(
          "This hold is too detailed to send. Simplify it in your slicer to about 300,000 triangles.",
        );
      const response = await labRequest("/api/screw", {
        method: "POST",
        headers: { "Content-Type": "application/octet-stream" },
        body,
        signal: controller.signal,
        timeoutMs: 30_000,
      });
      const { settings: answer, ...mesh } = await unpackMesh(
        await response.arrayBuffer(),
      );
      if (request.current !== controller || controller.signal.aborted) return;
      setDrilled({ mesh, notes: (answer.notes as string[]) ?? [] });
      setStatus({ text: "Drilled and ready to download.", error: false });
    } catch (error) {
      if (controller.signal.aborted) return;
      setStatus({ text: (error as Error).message, error: true });
    } finally {
      if (request.current === controller) setWorking(false);
    }
  }

  function save() {
    if (!drilled || !source) return;
    const geometry = toGeometry(drilled.mesh);
    const data = new STLExporter().parse(new Mesh(geometry), { binary: true });
    geometry.dispose();
    const link = document.createElement("a");
    link.href = URL.createObjectURL(
      new Blob([data.buffer as ArrayBuffer], { type: "model/stl" }),
    );
    const side = mirrorOn(parameters) ? "-mirrored" : "";
    link.download = `${source.name.replace(/\.stl$/i, "")}${side}-drilled.stl`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
  }

  return (
    <div className="lab">
      <aside className="lab-controls" aria-label="Screw Lab controls">
        <label className="lab-field">
          {source ? "Open another STL" : "Open an STL"}
          <input
            type="file"
            accept=".stl"
            onChange={(event) => {
              void open(event.target.files?.[0]);
              event.target.value = "";
            }}
          />
        </label>
        {source && (
          <>
            <p className="lab-hint">
              {source.name}. The flat back should sit on the wall; turn the hold
              if it does not. Turning it starts the holes again.
            </p>
            <div
              className="stl-preview-angles"
              role="group"
              aria-label="Turn the hold"
            >
              {TURNS.map((turn) => (
                <button
                  key={turn.id}
                  type="button"
                  onClick={() =>
                    attempt(() =>
                      start(
                        {
                          ...source,
                          orientation: moveOrientation(
                            source.orientation,
                            turn.id,
                          ),
                        },
                        mirrorOn(parameters),
                      ),
                    )
                  }
                >
                  {turn.label}
                </button>
              ))}
            </div>
            <label className="lab-toggle">
              <input
                type="checkbox"
                checked={mirrorOn(parameters)}
                onChange={mirror}
              />
              Mirror left to right
            </label>
            <CustomMountingEditor
              preview={preview}
              parameters={parameters}
              color={COLOR}
              onChange={(text) =>
                change({ ...parameters, [CUSTOM_HOLES]: text })
              }
            />
            {hardware.controls
              .filter(({ key }) => mountingControlVisible(key, parameters))
              .map((control) => (
                <ControlRow
                  key={control.key}
                  control={control}
                  value={Number(parameters[control.key])}
                  disabled={false}
                  clamp
                  onChange={(key, value) =>
                    change({ ...parameters, [key]: value })
                  }
                  onReset={() =>
                    change({
                      ...parameters,
                      [control.key]:
                        hardware.defaults[
                          control.key as keyof typeof hardware.defaults
                        ],
                    })
                  }
                />
              ))}
          </>
        )}
      </aside>
      <section className="lab-stage" aria-label="Hold preview">
        <div className="lab-stage-preview">
          <div className="lab-toolbar" role="group" aria-label="Preview angle">
            {VIEW_ORDER.map((name) => (
              <button
                key={name}
                type="button"
                aria-pressed={view === name}
                onClick={() => {
                  setView(name);
                  viewer.current?.setView(name);
                }}
              >
                {VIEW_LABELS[name]}
              </button>
            ))}
          </div>
          <div
            ref={box}
            className="lab-viewer"
            role="img"
            aria-label={`Interactive 3D hold preview. ${VIEWER_CONTROLS}`}
          >
            {viewerFailed ? (
              <p className="lab-viewer-note">{LAB_COPY.noViewer}</p>
            ) : (
              !source && (
                <p className="lab-viewer-note">Your hold shows here.</p>
              )
            )}
          </div>
        </div>
        <div
          className={`lab-stage-row ${status.error ? "lab-stage-error" : ""}`}
        >
          <div className={`lab-status ${status.error ? "error" : ""}`}>
            <p role="status" aria-live="polite">
              {status.text}
            </p>
          </div>
          {drilled ? (
            <button
              className="button button-dark"
              type="button"
              onClick={() => attempt(save)}
            >
              <Download size={16} /> Download STL
            </button>
          ) : (
            <button
              className="button button-dark"
              type="button"
              disabled={!source || working}
              onClick={() => void drill()}
            >
              {working && <LoaderCircle size={16} className="spin" />}
              Drill holes
            </button>
          )}
        </div>
      </section>
      <div className="lab-details">
        <section className="lab-card">
          <h3>Before you print</h3>
          <p className="small-note">
            The hold needs a flat back and one closed shape. Your file is sent
            to be drilled and is not kept.
          </p>
          <SafetyNote />
        </section>
      </div>
    </div>
  );
}
