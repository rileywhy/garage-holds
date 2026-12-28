import { useEffect, useRef, useState } from "react";
import { BufferAttribute, BufferGeometry } from "three";
import { errorReason, labRequest } from "@/features/labs/lab-request";
import {
  MAX_PACKED_BYTES,
  packMesh,
  unpackMesh,
  weld,
  type PackedMesh,
} from "./mesh-codec";

// Long enough to nudge a number twice and ask once.
const DEBOUNCE_MS = 400;

const welded = new WeakMap<BufferGeometry, PackedMesh>();

// The hold with shared corners, worked out once: the drill and the hole
// editor both read it.
export function weldedMesh(geometry: BufferGeometry) {
  let mesh = welded.get(geometry);
  if (!mesh) {
    mesh = weld(geometry.getAttribute("position").array);
    welded.set(geometry, mesh);
  }
  return mesh;
}

function looseTriangles({ positions, indices }: PackedMesh) {
  const shared = new BufferGeometry();
  shared.setAttribute("position", new BufferAttribute(positions, 3));
  shared.setIndex(new BufferAttribute(indices, 1));
  return shared.toNonIndexed();
}

export interface Drilled {
  base: BufferGeometry;
  asked: string;
  geometry: BufferGeometry;
  // The holes as drilled, fitted ones included (custom_holes text).
  holes: string;
  notes: string[];
}

// Keeps a hold drilled as asked: any change is sent to /api/drill after a
// moment, and a newer change drops the one before it. `last` is the newest
// answer for this hold, `current` is it once it matches what is asked for.
export function useDrill(base: BufferGeometry, settings: object | null) {
  const asked = settings ? JSON.stringify(settings) : "";
  const [drilled, setDrilled] = useState<Drilled | null>(null);
  const [failure, setFailure] = useState<{
    base: BufferGeometry;
    asked: string;
    message: string;
    // Asking again could go better: it was the connection or the server,
    // not the hold or its holes.
    passing: boolean;
  } | null>(null);
  const [attempt, setAttempt] = useState(0);
  // What the last answer was for, so going back to it asks nothing.
  const answered = useRef<{ base: BufferGeometry; asked: string } | null>(null);

  useEffect(() => {
    if (
      !asked ||
      (answered.current?.base === base && answered.current.asked === asked)
    )
      return;
    const controller = new AbortController();
    const { signal } = controller;
    async function drill() {
      try {
        const body = await packMesh(weldedMesh(base), JSON.parse(asked));
        if (body.byteLength > MAX_PACKED_BYTES)
          throw new Error(
            "This hold is too detailed to drill here. Simplify it in your slicer to about 300,000 triangles.",
          );
        signal.throwIfAborted();
        const response = await labRequest("/api/drill", {
          method: "POST",
          headers: { "Content-Type": "application/octet-stream" },
          body,
          signal,
          timeoutMs: 30_000,
        });
        const { settings: answer, ...mesh } = await unpackMesh(
          await response.arrayBuffer(),
        );
        if (signal.aborted) return;
        answered.current = { base, asked };
        setDrilled({
          base,
          asked,
          geometry: looseTriangles(mesh),
          holes: String(answer.holes ?? ""),
          notes: (answer.notes as string[] | undefined) ?? [],
        });
        setFailure(null);
      } catch (error) {
        if (!signal.aborted)
          setFailure({
            base,
            asked,
            message: (error as Error).message,
            passing: errorReason(error) !== "rejected",
          });
      }
    }
    const timer = setTimeout(() => void drill(), DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [base, asked, attempt]);

  const last = asked && drilled?.base === base ? drilled : null;
  const current = last?.asked === asked ? last : null;
  const failed =
    !current && failure?.base === base && failure.asked === asked
      ? failure
      : null;
  return {
    last,
    current,
    error: failed?.message ?? "",
    working: Boolean(asked) && !current && !failed,
    retry: failed?.passing
      ? () => {
          setFailure(null);
          setAttempt((count) => count + 1);
        }
      : null,
  };
}
