"use client";

import {
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
} from "react";
import Link from "next/link";
import { Download, LoaderCircle } from "lucide-react";
import { Mesh, type BufferGeometry } from "three";
import { STLExporter } from "three/addons/exporters/STLExporter.js";
import type { Parameters } from "@/features/hold-lab/api";
import {
  formatHoles,
  freeSpot,
  mirrorHoles,
} from "@/features/hold-lab/custom-mounting";
import { mirrorGeometry } from "@/features/holds/mirror";
import { moveOrientation, type Move } from "@/features/holds/orientation";
import { ViewToolbar } from "@/features/labs/view-toolbar";
import { SafetyNote } from "@/features/legal/safety-note";
import { NO_3D_HELP, VIEWER_CONTROLS } from "@/features/model-viewer/gestures";
import {
  VIEW_ORDER,
  Viewer,
  isDarkTheme,
  type ViewName,
} from "@/features/model-viewer/viewer";
import {
  displaceSurface,
  refineSurface,
} from "@/features/textures/displacement";
import { exampleHold } from "@/features/textures/example-hold";
import {
  plainStlFilename,
  texturedStlFilename,
  texturePngFilename,
} from "@/features/textures/export-name";
import {
  flipHeightMap,
  makeHeightMap,
  PATTERNS,
  rotateHeightMap,
  seamlessTurn,
} from "@/features/textures/height-map";
import {
  loadHoldLink,
  openHoldFile,
  readHoldFile,
  type HoldSource,
} from "@/features/textures/hold-source";
import { findMountingHoles } from "@/features/textures/mounting-holes";
import {
  createPaintMask,
  paintSegment,
  type PaintMask,
} from "@/features/textures/paint-mask";
import { HoldPanel, type SavedSources } from "./hold-panel";
import {
  HARDWARE,
  clearances,
  countHoles,
  drillSettings,
  holeWords,
  type HoleCounts,
  type HoleMode,
} from "./holes";
import { HolesPanel } from "./holes-panel";
import { rows, withoutPinched } from "./mesh-codec";
import { PaintPanel, type BrushSettings, type PaintMode } from "./paint-panel";
import {
  DEFAULT_TEXTURE,
  MESH_DETAIL,
  TexturePanel,
  isRock,
  type Texture,
} from "./texture-panel";
import { Toggle } from "./controls";
import { useDrill, weldedMesh } from "./use-drill";
import styles from "./stl-lab.module.css";

const COLOR = 0x8eabb9;
const TABS = ["Hold", "Holes", "Texture", "Paint"] as const;
type Tab = (typeof TABS)[number];
type Point = { x: number; y: number };
type Stroke = {
  id: number;
  previous: Point | null;
  mask: PaintMask;
  lastUpdate: number;
};

function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

const sampleHold = (): HoldSource => ({
  label: "Sample hold",
  geometry: exampleHold(),
});

// The depth the labs start a hole at on a hold this thick: two fifths of the
// way up, and never past 20 mm (automatic_seat in tools/hold_mounting.py).
function startingSeat(geometry: BufferGeometry) {
  geometry.computeBoundingBox();
  const depth = geometry.boundingBox!.max.z;
  return Math.min(20, Math.max(2, Math.round(0.8 * depth) / 2));
}

// Any hold's STL in; drilled, textured and mirrored out. Everything is kept
// on the hold the way it was opened: the holes, the texture and the paint.
// Mirror turns only what is shown and what is downloaded, so it is exact and
// nothing is worked out twice.
export function StlLab({
  saved,
  initialSource,
  initialError,
}: {
  saved: SavedSources;
  initialSource?: { link: string; label?: string };
  initialError: string;
}) {
  const [tab, setTab] = useState<Tab>("Hold");
  const [source, setSource] = useState(sampleHold);
  const [isSample, setIsSample] = useState(true);
  const [mirrored, setMirrored] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(initialError);
  const request = useRef<AbortController | null>(null);

  const [holeMode, setHoleMode] = useState<HoleMode>("none");
  const [counts, setCounts] = useState<HoleCounts | null>(null);
  const [placed, setPlaced] = useState("");
  const [sizes, setSizes] = useState<Parameters>(HARDWARE.defaults);

  const [texture, setTexture] = useState(DEFAULT_TEXTURE);
  const [mode, setMode] = useState<PaintMode>("orbit");
  const [brush, setBrush] = useState<BrushSettings>({
    diameter: 22,
    softness: 0.6,
    opacity: 1,
  });
  const [mask, setMask] = useState<PaintMask | null>(null);
  const [undo, setUndo] = useState<PaintMask | null>();
  const stroke = useRef<Stroke | null>(null);

  const [view, setView] = useState<ViewName>("three-quarter");
  const [untextured, setUntextured] = useState(false);
  const [viewerError, setViewerError] = useState(false);
  const [exportError, setExportError] = useState("");
  const preview = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const viewer = useRef<Viewer | null>(null);

  const base = source.geometry;
  const drill = useDrill(base, drillSettings(holeMode, counts, placed, sizes));
  // Until a change is drilled, the last holes stay on screen.
  const { last } = drill;
  const body = last?.geometry ?? base;

  // Found on the hold itself, not the refined surface: same holes, far
  // fewer triangles to probe.
  const own = useMemo(() => findMountingHoles(base), [base]);
  const holes = useMemo(
    () =>
      last ? [...own, ...clearances(last.holes, JSON.parse(last.asked))] : own,
    [own, last],
  );

  const { pattern, seed, density, contrast, detail } = texture;
  const tile = useMemo(
    () => makeHeightMap({ pattern, seed, density, contrast, detail }),
    [pattern, seed, density, contrast, detail],
  );
  const turn = seamlessTurn(texture.rotation);
  // The PNG carries the rotation, so Orca and the preview turn together.
  const heightMap = useMemo(() => rotateHeightMap(tile, turn), [tile, turn]);
  const png = useMemo(
    () => (mirrored ? flipHeightMap(heightMap) : heightMap),
    [heightMap, mirrored],
  );
  const orcaTileMm = Math.round(texture.tileMm * turn.repeats * 10) / 10;

  const surface = useMemo(() => {
    if (!texture.on) return null;
    const { edge, budget } = MESH_DETAIL[texture.meshDetail];
    return refineSurface(body, edge, budget);
  }, [body, texture.on, texture.meshDetail]);
  const { tileMm, depthMm, reverse, midlevel, offsetX, offsetY } = texture;
  const textured = useMemo(
    () =>
      surface &&
      displaceSurface(surface, heightMap, {
        tileMm: tileMm * turn.repeats,
        depthMm,
        direction: reverse ? -1 : 1,
        baseline: midlevel,
        offsetX,
        offsetY,
        mask,
        holes,
      }),
    [
      surface,
      heightMap,
      tileMm,
      turn.repeats,
      depthMm,
      reverse,
      midlevel,
      offsetX,
      offsetY,
      mask,
      holes,
    ],
  );
  const shown = (!untextured && textured) || body;
  const finished = useMemo(() => {
    const geometry = shown.clone();
    if (mirrored) mirrorGeometry(geometry);
    else if (shown === body) geometry.computeVertexNormals();
    return geometry;
  }, [shown, body, mirrored]);

  useEffect(() => () => request.current?.abort(), []);

  useEffect(() => {
    if (!preview.current) return;
    let active = true;
    try {
      viewer.current = new Viewer(preview.current, {
        dark: isDarkTheme(),
        color: COLOR,
        reliefLighting: true,
      });
    } catch {
      queueMicrotask(() => {
        if (active) setViewerError(true);
      });
    }
    return () => {
      active = false;
      viewer.current?.dispose();
      viewer.current = null;
    };
  }, []);

  // Refit the view for another hold, not for the same one worked on. The
  // viewer frees the geometry it is given, so it gets its own.
  const fitted = useRef<BufferGeometry | null>(null);
  useEffect(() => {
    if (!viewer.current) return;
    viewer.current.setGeometry(finished.clone(), fitted.current !== base);
    fitted.current = base;
  }, [finished, base]);

  useEffect(() => {
    const ctx = canvas.current?.getContext("2d");
    if (!ctx) return;
    const frame = ctx.createImageData(png.size, png.size);
    for (let i = 0; i < png.pixels.length; i++) {
      frame.data.fill(png.pixels[i], 4 * i, 4 * i + 3);
      frame.data[4 * i + 3] = 255;
    }
    ctx.putImageData(frame, 0, 0);
  }, [png, texture.on]);

  // A new hold, or the same one laid another way: its holes and paint start
  // again.
  function start(next: HoldSource) {
    setSource(next);
    setHoleMode("none");
    setCounts(null);
    setPlaced("");
    stroke.current = null;
    setMode("orbit");
    setMask(null);
    setUndo(undefined);
    setUntextured(false);
    setExportError("");
  }

  async function load(getHold: (signal: AbortSignal) => Promise<HoldSource>) {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setLoading(true);
    setError("");
    try {
      const next = await getHold(controller.signal);
      if (controller.signal.aborted) return;
      start(next);
      setMirrored(false);
      setIsSample(false);
    } catch (cause) {
      if (!controller.signal.aborted)
        setError(
          cause instanceof Error ? cause.message : "Could not open the hold.",
        );
    } finally {
      if (request.current === controller) setLoading(false);
    }
  }

  function openLink(link: string, label?: string) {
    void load(async (signal) => {
      const hold = await loadHoldLink(link, signal);
      return label ? { ...hold, label } : hold;
    });
  }

  const openInitial = useEffectEvent(() => {
    if (initialSource) openLink(initialSource.link, initialSource.label);
  });
  useEffect(() => {
    let active = true;
    queueMicrotask(() => {
      if (active) openInitial();
    });
    return () => {
      active = false;
    };
  }, []);

  function openSample() {
    request.current?.abort();
    setLoading(false);
    setError("");
    setMirrored(false);
    setIsSample(true);
    start(sampleHold());
  }

  function turnHold(move: Move) {
    const { file, label } = source;
    if (!file) return;
    // Seen in the mirror, a quarter turn across goes the other way round.
    const times = mirrored && (move === "roll" || move === "turn") ? 3 : 1;
    let { orientation } = file;
    for (let i = 0; i < times; i++)
      orientation = moveOrientation(orientation, move);
    try {
      start(readHoldFile(file.data, label, orientation, file.upright));
      setError("");
    } catch (cause) {
      setError((cause as Error).message);
    }
  }

  // Placing by hand starts from the holes on screen, or from one screw where
  // the hold has the most room.
  function changeHoleMode(next: HoleMode) {
    if (next === holeMode) return;
    // Coming back from None, the holes placed before are still theirs.
    if (next === "hand" && (holeMode === "auto" || !placed)) {
      const mesh = weldedMesh(base);
      setPlaced(
        last?.holes ||
          formatHoles([
            {
              bolt: false,
              ...freeSpot(
                { vertices: rows(mesh.positions), faces: rows(mesh.indices) },
                own,
              ),
              seat: startingSeat(base),
            },
          ]),
      );
    }
    setHoleMode(next);
  }

  // The hole editor's drawing of the hold, as it is shown: mirrored too.
  const placing = holeMode === "hand";
  const drawn = useMemo(() => {
    if (!placing) return null;
    const mesh = weldedMesh(base);
    const vertices = rows(mesh.positions);
    if (mirrored) for (const vertex of vertices) vertex[0] = 0 - vertex[0];
    return { vertices, faces: rows(mesh.indices) };
  }, [placing, base, mirrored]);
  const notes = drill.current?.notes;
  const editing = useMemo(
    () => drawn && { ...drawn, mounting_notes: notes },
    [drawn, notes],
  );
  const cross = (text: string) => (mirrored ? mirrorHoles(text) : text);

  function blankMask(full: boolean) {
    base.computeBoundingBox();
    const { min, max } = base.boundingBox!;
    return createPaintMask(min, max, full);
  }

  function changePaintMode(next: PaintMode) {
    if (next !== "orbit") setUntextured(false);
    setMode(next);
  }

  // Where a pointer meets the hold, on the hold as it was opened.
  function pick(event: PointerEvent<HTMLDivElement>): Point | null {
    const hit = viewer.current?.pickHold(event.clientX, event.clientY);
    return hit ? { x: mirrored ? -hit.x : hit.x, y: hit.y } : null;
  }

  function dab(target: PaintMask, from: Point, to: Point) {
    paintSegment(target, from, to, {
      radius: brush.diameter / 2,
      softness: brush.softness,
      opacity: brush.opacity,
      erase: mode === "erase",
    });
  }

  function applyBrush(active: Stroke, event: PointerEvent<HTMLDivElement>) {
    const hit = pick(event);
    if (hit) dab(active.mask, active.previous ?? hit, hit);
    active.previous = hit;
  }

  function beginStroke(event: PointerEvent<HTMLDivElement>) {
    if (stroke.current || event.button !== 0) return;
    const hit = pick(event);
    if (!hit) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    const next = mask
      ? { ...mask, pixels: mask.pixels.slice() }
      : blankMask(mode === "erase");
    stroke.current = {
      id: event.pointerId,
      previous: hit,
      mask: next,
      lastUpdate: performance.now(),
    };
    setUntextured(false);
    setUndo(mask);
    dab(next, hit, hit);
    setMask({ ...next, pixels: next.pixels.slice() });
  }

  function moveStroke(event: PointerEvent<HTMLDivElement>) {
    const active = stroke.current;
    if (
      !active ||
      active.id !== event.pointerId ||
      performance.now() - active.lastUpdate < 90
    )
      return;
    active.lastUpdate = performance.now();
    applyBrush(active, event);
    setMask({ ...active.mask, pixels: active.mask.pixels.slice() });
  }

  function endStroke(event: PointerEvent<HTMLDivElement>) {
    const active = stroke.current;
    if (!active || active.id !== event.pointerId) return;
    if (event.type === "pointerup") applyBrush(active, event);
    stroke.current = null;
    setMask(active.mask);
  }

  // Never a file whose holes are not the ones asked for.
  const ready = !loading && !drill.working && !drill.error;
  const drilled = Boolean(last);

  function saveStl(geometry: BufferGeometry, name: string) {
    setExportError("");
    const data = new STLExporter().parse(new Mesh(withoutPinched(geometry)), {
      binary: true,
    });
    download(
      new Blob([data.buffer as ArrayBuffer], { type: "model/stl" }),
      name,
    );
  }

  function saveFinished() {
    let geometry = textured ?? body;
    if (mirrored) geometry = mirrorGeometry(geometry.clone());
    const named = { hold: source.label, mirrored, drilled };
    saveStl(
      geometry,
      texture.on
        ? texturedStlFilename({
            ...named,
            pattern,
            tileMm,
            depthMm,
            reverse,
            painted: Boolean(mask),
            seed,
          })
        : plainStlFilename(named),
    );
  }

  function saveUntextured() {
    saveStl(
      mirrored ? mirrorGeometry(body.clone()) : body,
      plainStlFilename({ hold: source.label, mirrored, drilled }),
    );
  }

  function savePng() {
    setExportError("");
    canvas.current?.toBlob((blob) => {
      if (blob)
        download(
          blob,
          texturePngFilename({
            pattern,
            seed,
            density,
            contrast,
            detail: isRock(pattern) ? detail : undefined,
            rotation: turn.degrees,
            mirrored,
          }),
        );
      else setExportError("Could not export this PNG.");
    }, "image/png");
  }

  function openTab(next: Tab) {
    setTab(next);
    // Dragging paints only while the brush is on screen.
    if (next !== "Paint") changePaintMode("orbit");
  }

  function tabKey(event: KeyboardEvent, index: number) {
    const last = TABS.length - 1;
    let to: number;
    if (event.key === "ArrowLeft") to = index ? index - 1 : last;
    else if (event.key === "ArrowRight") to = index === last ? 0 : index + 1;
    else if (event.key === "Home") to = 0;
    else if (event.key === "End") to = last;
    else return;
    event.preventDefault();
    openTab(TABS[to]);
    document.getElementById(`stl-tab-${TABS[to]}`)?.focus();
  }

  const change = (next: Partial<Texture>) =>
    setTexture((current) => ({ ...current, ...next }));
  const done = [
    last && holeWords(countHoles(last.holes)),
    texture.on && `${PATTERNS[pattern]} texture`,
    mirrored && "mirrored",
  ].filter(Boolean);
  const status = exportError
    ? exportError
    : drill.error
      ? drill.error
      : loading
        ? "Opening the hold…"
        : drill.working
          ? "Drilling the holes…"
          : `Ready to download: ${done.length ? done.join(", ") : "the hold as it came"}.`;
  const failed = Boolean(exportError || drill.error);

  return (
    <div className={`lab ${styles.layout}`}>
      <aside className="lab-controls" aria-label="STL Lab controls">
        <p className={styles.name}>
          <span>{source.label}</span>
          {loading && <LoaderCircle size={14} className="spin" />}
        </p>
        <Toggle checked={mirrored} disabled={loading} onChange={setMirrored}>
          Mirror left to right
        </Toggle>
        <div
          className={`lab-tabs ${styles.tabs}`}
          role="tablist"
          aria-label="Steps"
        >
          {TABS.map((name, index) => (
            <button
              key={name}
              type="button"
              role="tab"
              id={`stl-tab-${name}`}
              aria-selected={tab === name}
              aria-controls={`stl-panel-${name}`}
              tabIndex={tab === name ? 0 : -1}
              onClick={() => openTab(name)}
              onKeyDown={(event) => tabKey(event, index)}
            >
              {name}
            </button>
          ))}
        </div>
        {TABS.map((name) => (
          <div
            key={name}
            className={`lab-panel ${styles.panel}`}
            role="tabpanel"
            id={`stl-panel-${name}`}
            aria-labelledby={`stl-tab-${name}`}
            hidden={tab !== name}
          >
            {name === "Hold" && (
              <HoldPanel
                saved={saved}
                loading={loading}
                error={error}
                isSample={isSample}
                canTurn={Boolean(source.file)}
                onFile={(file) => void load(() => openHoldFile(file))}
                onLink={openLink}
                onTurn={turnHold}
                onSample={openSample}
              />
            )}
            {name === "Holes" && (
              <HolesPanel
                mode={holeMode}
                counts={counts}
                drilled={drill.current?.holes ?? ""}
                placed={cross(placed)}
                sizes={sizes}
                own={own.length}
                notes={notes ?? []}
                preview={editing}
                color={COLOR}
                disabled={loading}
                onMode={changeHoleMode}
                onCounts={setCounts}
                onPlaced={(text) => setPlaced(cross(text))}
                onSizes={setSizes}
              />
            )}
            {name === "Texture" && (
              <TexturePanel
                texture={texture}
                turned={turn}
                orcaTileMm={orcaTileMm}
                mirrored={mirrored}
                change={change}
              />
            )}
            {name === "Paint" && (
              <PaintPanel
                textured={texture.on}
                mode={mode}
                brush={brush}
                painted={Boolean(mask)}
                canUndo={undo !== undefined}
                disabled={viewerError}
                onTexture={() => change({ on: true })}
                onMode={changePaintMode}
                onBrush={(next) =>
                  setBrush((current) => ({ ...current, ...next }))
                }
                onUndo={() => {
                  if (undo !== undefined) setMask(undo);
                  setUndo(undefined);
                }}
                onClear={() => {
                  setUndo(mask);
                  setMask(blankMask(false));
                  changePaintMode("paint");
                }}
                onCover={() => {
                  setUndo(mask);
                  setMask(null);
                  changePaintMode("orbit");
                }}
              />
            )}
          </div>
        ))}
      </aside>
      <section className="lab-stage" aria-label="Hold preview">
        <div className="lab-stage-preview">
          <ViewToolbar
            views={VIEW_ORDER}
            view={view}
            viewer={viewer}
            onView={(next) => {
              setView(next);
              viewer.current?.setView(next);
            }}
          />
          <div className={styles.workbench}>
            <div
              ref={preview}
              className="lab-viewer"
              role="img"
              tabIndex={0}
              aria-label={`Interactive hold preview. ${VIEWER_CONTROLS}`}
            >
              {viewerError && (
                <p className="lab-viewer-note">
                  {NO_3D_HELP} You can still drill, texture and download.
                </p>
              )}
            </div>
            {mode !== "orbit" && !viewerError && (
              <div
                className={styles.paintTarget}
                data-testid="paint-target"
                onPointerDown={beginStroke}
                onPointerMove={moveStroke}
                onPointerUp={endStroke}
                onPointerCancel={endStroke}
                onLostPointerCapture={endStroke}
              />
            )}
          </div>
          <p className="lab-caption">
            <span>
              {mode === "orbit"
                ? "Drag to turn · Shift to pan · scroll or pinch to zoom"
                : `Drag to ${mode} · scroll or pinch needs Turn view`}
            </span>
            <span>Flat back on the wall plane</span>
          </p>
        </div>
        <div className={`lab-stage-row ${failed ? "lab-stage-error" : ""}`}>
          <div className={`lab-status ${failed ? "error" : ""}`}>
            <p role="status" aria-live="polite">
              {status}
            </p>
            {drill.retry && (
              <button type="button" onClick={drill.retry}>
                Retry
              </button>
            )}
          </div>
          <button
            className="button button-dark"
            type="button"
            disabled={!ready}
            onClick={saveFinished}
          >
            {drill.working ? (
              <LoaderCircle size={16} className="spin" />
            ) : (
              <Download size={16} />
            )}
            Download STL
          </button>
        </div>
      </section>
      <div className="lab-details">
        {texture.on && (
          <section className="lab-card">
            <h3>Texture</h3>
            <Toggle checked={untextured} onChange={setUntextured}>
              Show without texture
            </Toggle>
            <div className={styles.orca}>
              <canvas
                className={styles.map}
                ref={canvas}
                width={png.size}
                height={png.size}
                role="img"
                aria-label={`${PATTERNS[pattern]} height map`}
              />
              <div>
                <p className="small-note">
                  For finer relief, let OrcaSlicer apply the texture: take the
                  hold without it and the PNG, then paint. Set tile size to{" "}
                  {orcaTileMm} mm, depth to {depthMm} mm and midlevel to{" "}
                  {midlevel} there.{" "}
                  <Link href="/orca-textures">How to import in OrcaSlicer</Link>
                </p>
                <div className={styles.actions}>
                  <button
                    type="button"
                    className="button button-outline"
                    onClick={savePng}
                  >
                    Download PNG for Orca
                  </button>
                  <button
                    type="button"
                    className="button button-outline"
                    disabled={!ready}
                    onClick={saveUntextured}
                  >
                    Download without texture
                  </button>
                </div>
              </div>
            </div>
          </section>
        )}
        <section className="lab-card">
          <h3>Before you print</h3>
          <p className="small-note">
            {holes.length
              ? `${holes.length} screw or bolt ${
                  holes.length === 1 ? "hole is" : "holes are"
                } kept free of texture. `
              : "There are no screw or bolt holes in this hold yet. "}
            The texture is pressed straight down from the front, so check seats
            and thin walls in your slicer, more so the deeper it is.
          </p>
          <p className="small-note">
            Holes need a hold that is one closed shape with a flat back. It is
            sent to be drilled and is not kept.
          </p>
          <SafetyNote />
        </section>
      </div>
    </div>
  );
}
