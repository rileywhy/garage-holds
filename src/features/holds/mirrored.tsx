"use client";

import { createContext, useContext, useState, type ReactNode } from "react";

type Mirrored = readonly [boolean, (mirrored: boolean) => void];

const MirroredContext = createContext<Mirrored | null>(null);

// One Mirror switch for a design page: what its 3D view shows is what its
// download buttons give.
export function MirroredProvider({ children }: { children: ReactNode }) {
  const state = useState(false);
  return <MirroredContext value={state}>{children}</MirroredContext>;
}

// The page's switch, or one of the component's own outside a design page.
export function useMirrored(): Mirrored {
  const own = useState(false);
  return useContext(MirroredContext) ?? own;
}
