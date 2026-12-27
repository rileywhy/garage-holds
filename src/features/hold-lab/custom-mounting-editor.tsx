"use client";

import { Plus, Trash2 } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { Parameters, Preview } from "./api";
import {
  LEANS,
  MAX_CUSTOM_HOLES,
  MAX_HOLE_ANGLE,
  MIN_HOLE_ANGLE,
  MIN_HOLE_SEAT,
  footprintBox,
  formatHoles,
  freeSpot,
  holeAxis,
  holeDiameters,
  onBack,
  openings,
  parseHoles,
  type CustomHole,
} from "./custom-mounting";

const PAD = 8; // mm around the hold
const MAX_SEAT = 150;
const MAX_HEIGHT = 320; // px

// The hold seen from the front, as it hangs on the wall, shaded lighter the
// further it stands off the wall. Click the hold to add a screw, drag a
// hole to move it; each hole's kind, place and depth are in the list below.
// A click off the hold adds nothing, and a hole let go off the hold goes
// back where it was: the generator refuses a hole that misses the back.
export function CustomMountingEditor({
  preview,
  parameters,
  color,
  onChange,
}: {
  preview: Pick<Preview, "vertices" | "faces" | "mounting_notes"> | null;
  parameters: Parameters;
  // The lab's model colour, as the 3D view draws the hold (its default
  // when the lab names none).
  color?: number;
  onChange: (text: string) => void;
}) {
  const committed = useMemo(
    () => parseHoles(parameters.custom_holes),
    [parameters.custom_holes],
  );
  // While dragging, the holes move here; the setting changes on release,
  // so a drag asks for one preview, not one per pixel.
  const [dragging, setDragging] = useState<{
    index: number;
    holes: CustomHole[];
  } | null>(null);
  const [selected, setSelected] = useState(0);
  const holes = dragging?.holes ?? committed;
  const selectedHole = holes[selected];
  const seat = Math.max(MIN_HOLE_SEAT, Number(parameters.seat_depth) || 6);
  const canvas = useRef<HTMLCanvasElement>(null);
  // The panel's width: none while its tab is closed, so the hold is drawn
  // once there is somewhere to draw it.
  const [room, setRoom] = useState(0);
  const container = useRef<HTMLDivElement>(null);
  // The shaded hold without its holes, kept between redraws: a drag moves
  // only the holes, and an uploaded hold can have half a million triangles.
  const body = useRef<{ key: unknown[]; image: HTMLCanvasElement } | null>(
    null,
  );

  // The frame is kept while the hold is rebuilt with new holes, so the
  // drawing does not jump: it follows the body, not the holes.
  const vertices = preview?.vertices;
  const frame = useMemo(() => {
    if (!vertices?.length) return null;
    const box = footprintBox(vertices);
    return {
      ...box,
      left: box.minX - PAD,
      top: box.maxY + PAD,
      width: box.maxX - box.minX + 2 * PAD,
      height: box.maxY - box.minY + 2 * PAD,
    };
  }, [vertices]);

  const framed = Boolean(frame);
  useEffect(() => {
    if (!container.current) return;
    const observer = new ResizeObserver(([entry]) =>
      setRoom(Math.floor(entry.contentRect.width)),
    );
    observer.observe(container.current);
    return () => observer.disconnect();
  }, [framed]);

  useEffect(() => {
    const element = canvas.current;
    if (!element || !frame || !preview || !room) return;
    // The panel's width, or less for a tall hold, which would otherwise
    // push the hole list far down the panel.
    const ratio = window.devicePixelRatio || 1;
    const scale = Math.min(room / frame.width, MAX_HEIGHT / frame.height);
    element.style.width = `${frame.width * scale}px`;
    element.style.height = `${frame.height * scale}px`;
    element.width = Math.round(frame.width * scale * ratio);
    element.height = Math.round(frame.height * scale * ratio);
    const g = element.getContext("2d");
    if (!g) return;
    g.setTransform(ratio * scale, 0, 0, -ratio * scale, 0, 0);
    g.translate(-frame.left, -frame.top);
    g.clearRect(
      frame.left,
      frame.top - frame.height,
      frame.width,
      frame.height,
    );
    const styles = getComputedStyle(element);
    const recess =
      styles.getPropertyValue("--lab-mount-hole").trim() || "#c2410c";
    const key = [
      preview.vertices,
      preview.faces,
      color,
      element.width,
      element.height,
    ];
    if (!body.current?.key.every((part, i) => part === key[i])) {
      const image = document.createElement("canvas");
      image.width = element.width;
      image.height = element.height;
      const layer = image.getContext("2d");
      if (!layer) return;
      layer.setTransform(g.getTransform());
      drawBody(layer, preview, frame.maxZ || 1, color);
      body.current = { key, image };
    }
    g.save();
    g.resetTransform();
    g.drawImage(body.current!.image, 0, 0);
    g.restore();
    holes.forEach((hole, index) => {
      const { shank, head } = holeDiameters(parameters, hole);
      g.lineWidth = (index === selected ? 2 : 1.2) / scale;
      g.strokeStyle = recess;
      // A leaning screw's head recess sits off to the side it tips toward,
      // seat mm along the screw; an arrow from where it meets the wall
      // points the way its pocket runs out of the hold.
      const axis = holeAxis(hole);
      const headX = hole.x + axis.x * hole.seat;
      const headY = hole.y + axis.y * hole.seat;
      if (hole.angle) {
        const run = Math.hypot(axis.x, axis.y) || 1;
        const reach = Math.hypot(frame.width, frame.height);
        g.save();
        g.setLineDash([3 / scale, 3 / scale]);
        g.beginPath();
        g.moveTo(headX, headY);
        g.lineTo(
          headX + (axis.x / run) * reach,
          headY + (axis.y / run) * reach,
        );
        g.stroke();
        g.restore();
        const tipX = headX + (axis.x / run) * (head / 2 + 4);
        const tipY = headY + (axis.y / run) * (head / 2 + 4);
        const back = Math.atan2(axis.y, axis.x) + Math.PI;
        g.beginPath();
        g.moveTo(hole.x, hole.y);
        g.lineTo(tipX, tipY);
        for (const side of [-0.5, 0.5]) {
          g.moveTo(tipX, tipY);
          g.lineTo(
            tipX + 3 * Math.cos(back + side),
            tipY + 3 * Math.sin(back + side),
          );
        }
        g.stroke();
      }
      g.beginPath();
      g.arc(headX, headY, head / 2, 0, Math.PI * 2);
      g.stroke();
      g.fillStyle = recess;
      g.beginPath();
      g.arc(hole.x, hole.y, shank / 2, 0, Math.PI * 2);
      g.fill();
      // Numbers read upright: undo the flip for the label.
      g.save();
      g.translate(hole.x + head / 2 + 1, hole.y + head / 2);
      g.scale(1 / scale, -1 / scale);
      g.fillStyle = styles.color;
      g.font = "600 12px system-ui, sans-serif";
      g.fillText(String(index + 1), 0, 0);
      g.restore();
    });
  }, [frame, preview, holes, parameters, selected, color, room]);

  function toModel(event: React.PointerEvent<HTMLCanvasElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    const scale = rect.width / frame!.width;
    return {
      x: frame!.left + (event.clientX - rect.left) / scale,
      y: frame!.top - (event.clientY - rect.top) / scale,
    };
  }

  function holeAt(x: number, y: number) {
    let best = -1;
    let distance = Infinity;
    holes.forEach((hole, index) => {
      const d = Math.hypot(hole.x - x, hole.y - y);
      const { head } = holeDiameters(parameters, hole);
      if (d <= Math.max(head / 2, 4) && d < distance) {
        best = index;
        distance = d;
      }
    });
    return best;
  }

  function commit(next: CustomHole[]) {
    onChange(formatHoles(next));
  }

  function add(bolt: boolean, x: number, y: number) {
    // As deep as the last hole of its kind that was worked on.
    const like = selectedHole?.bolt === bolt ? selectedHole : null;
    setSelected(holes.length);
    commit([...holes, { bolt, x, y, seat: like?.seat ?? seat }]);
  }

  function update(index: number, change: Partial<CustomHole>) {
    commit(
      holes.map((h, i) => {
        if (i !== index) return h;
        const next = { ...h, ...change };
        // A bolt goes straight into its T-nut, and a straight hole has no
        // lean to keep.
        if (next.bolt || !next.angle) {
          delete next.angle;
          delete next.lean;
        }
        return next;
      }),
    );
  }

  if (!frame) return null;
  // The preview is drilled with the committed holes, so their openings
  // are gaps in its back that still count as back.
  const drilled = openings(parameters, committed);
  return (
    <div className="lab-mount" ref={container}>
      <canvas
        ref={canvas}
        className="lab-mount-canvas"
        role="img"
        aria-label={`Front view of the hold with ${holes.length} hand-placed ${
          holes.length === 1 ? "hole" : "holes"
        }. Click to add a screw; drag a hole to move it.`}
        onPointerDown={(event) => {
          const { x, y } = toModel(event);
          const index = holeAt(x, y);
          if (index >= 0) {
            setSelected(index);
            setDragging({ index, holes });
            event.currentTarget.setPointerCapture(event.pointerId);
          } else if (
            holes.length < MAX_CUSTOM_HOLES &&
            preview &&
            onBack(preview, x, y, drilled)
          ) {
            add(false, x, y);
          }
        }}
        onPointerMove={(event) => {
          if (!dragging) return;
          const { x, y } = toModel(event);
          setDragging({
            index: dragging.index,
            holes: dragging.holes.map((h, i) =>
              i === dragging.index ? { ...h, x, y } : h,
            ),
          });
        }}
        onPointerUp={() => {
          if (!dragging) return;
          const moved = dragging.holes;
          const hole = moved[dragging.index];
          setDragging(null);
          if (preview && !onBack(preview, hole.x, hole.y, drilled)) return;
          commit(moved);
        }}
        onPointerCancel={() => setDragging(null)}
      />
      <div className="lab-mount-add">
        {[false, true].map((bolt) => (
          <button
            key={String(bolt)}
            type="button"
            className="button button-outline"
            disabled={holes.length >= MAX_CUSTOM_HOLES}
            onClick={() => {
              const { x, y } = freeSpot(preview!, holes);
              add(bolt, x, y);
            }}
          >
            <Plus size={14} aria-hidden="true" />
            {bolt ? "Add bolt" : "Add screw"}
          </button>
        ))}
      </div>
      <p className="lab-hint">
        Seen from the front. Click the hold to add a screw, drag a hole to move
        it; up to {MAX_CUSTOM_HOLES} holes. Depth is how far off the wall the
        recess starts: deeper leaves more plastic under the head. A screw with
        an angle goes in like a pocket hole: its head tips the way it leans, the
        dashed line shows where the driver comes in, and its depth is measured
        along the screw.
      </p>
      <ol className="lab-mount-list">
        {holes.map((hole, index) => (
          <li
            key={index}
            className={index === selected ? "is-selected" : undefined}
            onFocus={() => setSelected(index)}
          >
            <span className="lab-mount-number">{index + 1}</span>
            <select
              aria-label={`Hole ${index + 1} kind`}
              value={hole.bolt ? "b" : "s"}
              onChange={(e) => update(index, { bolt: e.target.value === "b" })}
            >
              <option value="s">Screw</option>
              <option value="b">Bolt</option>
            </select>
            <NumberField
              label="X"
              hole={index}
              value={hole.x}
              onCommit={(x) => update(index, { x })}
            />
            <NumberField
              label="Y"
              hole={index}
              value={hole.y}
              onCommit={(y) => update(index, { y })}
            />
            <NumberField
              label="Depth"
              hole={index}
              value={hole.seat}
              min={MIN_HOLE_SEAT}
              max={Math.min(MAX_SEAT, Math.ceil(frame.maxZ))}
              onCommit={(value) => update(index, { seat: value })}
            />
            {!hole.bolt && (
              <NumberField
                className="lab-mount-angle"
                label="Angle"
                unit="°"
                hole={index}
                value={hole.angle ?? 0}
                min={0}
                max={MAX_HOLE_ANGLE}
                onCommit={(angle) =>
                  update(index, {
                    // 0 is straight; any lean is at least the least.
                    angle: angle > 0 ? Math.max(MIN_HOLE_ANGLE, angle) : 0,
                    lean: hole.lean ?? 0,
                  })
                }
              />
            )}
            {!hole.bolt && Boolean(hole.angle) && (
              <label className="lab-mount-field lab-mount-lean">
                <span>Lean</span>
                <select
                  aria-label={`Hole ${index + 1} lean`}
                  value={
                    LEANS.some((l) => l.value === hole.lean) ? hole.lean : ""
                  }
                  onChange={(e) =>
                    update(index, { lean: Number(e.target.value) })
                  }
                >
                  {!LEANS.some((l) => l.value === hole.lean) && (
                    <option value="">{hole.lean}°</option>
                  )}
                  {LEANS.map((l) => (
                    <option key={l.value} value={l.value}>
                      {l.label}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <button
              type="button"
              className="lab-mount-remove"
              aria-label={`Remove hole ${index + 1}`}
              disabled={holes.length === 1}
              onClick={() => {
                setSelected(Math.max(0, Math.min(selected, holes.length - 2)));
                commit(holes.filter((_, i) => i !== index));
              }}
            >
              <Trash2 size={15} />
            </button>
          </li>
        ))}
      </ol>
      {preview?.mounting_notes && preview.mounting_notes.length > 0 && (
        <p className="lab-hint lab-mount-note">
          Built as placed, but check: {preview.mounting_notes.join("; ")}.
        </p>
      )}
    </div>
  );
}

// Triangles from the wall outward, so the parts standing furthest off the
// wall are drawn last, on top.
function drawBody(
  g: CanvasRenderingContext2D,
  { vertices: v, faces }: Pick<Preview, "vertices" | "faces">,
  deepest: number,
  color = 0xc9b9a5,
) {
  const body = `#${color.toString(16).padStart(6, "0")}`;
  const sorted = faces
    .map((f) => ({ f, z: (v[f[0]][2] + v[f[1]][2] + v[f[2]][2]) / 3 }))
    .sort((a, b) => a.z - b.z);
  for (const { f, z } of sorted) {
    g.beginPath();
    g.moveTo(v[f[0]][0], v[f[0]][1]);
    g.lineTo(v[f[1]][0], v[f[1]][1]);
    g.lineTo(v[f[2]][0], v[f[2]][1]);
    g.closePath();
    g.globalAlpha = 1;
    g.fillStyle = body;
    g.fill();
    g.fillStyle = "#000";
    g.globalAlpha = 0.45 * (1 - z / deepest);
    g.fill();
  }
}

// A number that only changes the design on Enter or leaving the field, so
// typing "-12" does not build "-" and "-1" on the way.
function NumberField({
  className,
  label,
  unit = "mm",
  hole,
  value,
  min,
  max,
  onCommit,
}: {
  className?: string;
  label: string;
  unit?: string;
  hole: number;
  value: number;
  min?: number;
  max?: number;
  onCommit: (value: number) => void;
}) {
  const [text, setText] = useState(String(value));
  const [editing, setEditing] = useState(false);
  const shown = editing ? text : String(value);
  function finish() {
    setEditing(false);
    let next = Number(text);
    if (text.trim() === "" || !Number.isFinite(next)) return;
    if (min !== undefined) next = Math.max(min, next);
    if (max !== undefined) next = Math.min(max, next);
    if (next !== value) onCommit(next);
  }
  return (
    <label
      className={className ? `lab-mount-field ${className}` : "lab-mount-field"}
    >
      <span>{label}</span>
      <input
        type="number"
        inputMode="decimal"
        step={0.5}
        min={min}
        max={max}
        aria-label={`Hole ${hole + 1} ${label.toLowerCase()} (${unit === "°" ? "degrees" : unit})`}
        value={shown}
        onFocus={() => {
          setText(String(value));
          setEditing(true);
        }}
        onChange={(e) => setText(e.target.value)}
        onBlur={finish}
        onKeyDown={(e) => {
          if (e.key === "Enter") (e.target as HTMLInputElement).blur();
        }}
      />
    </label>
  );
}
