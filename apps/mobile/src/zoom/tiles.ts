// What a grid and the viewer over it share, so that an item can grow out of its square and shrink
// back into it: where each square is, and which item the viewer is showing. One viewer is open at a
// time.

import { useEffect, useSyncExternalStore } from 'react';
import { useWindowDimensions, type ViewInstance } from 'react-native';

/** A box on screen, in the window's points. */
export type Rect = { x: number; y: number; width: number; height: number };

/** How long a claim to open the viewer holds if the viewer never takes it. */
const CLAIM_MS = 1000;

const tiles = new Map<string, ViewInstance>();
let openingRect: Rect | undefined;
/** When a square last started opening the viewer, until the viewer takes it. */
let claimedAt = 0;
let showing: string | undefined;
const listeners = new Set<() => void>();

/** Tracks a square for as long as it's mounted: a ref callback. */
export const trackTile = (id: string) => (view: ViewInstance | null) => {
  if (!view) return;
  tiles.set(id, view);
  return () => {
    if (tiles.get(id) === view) tiles.delete(id);
  };
};

/** Where an item's square is now, or nothing if it isn't mounted. */
export function measureTile(id: string): Promise<Rect | undefined> {
  const view = tiles.get(id);
  if (!view) return Promise.resolve(undefined);
  return new Promise((resolve) => {
    view.measureInWindow((x, y, width, height) =>
      resolve(width > 0 && height > 0 ? { x, y, width, height } : undefined),
    );
  });
}

/**
 * Gets ready to open the viewer from an item's square. False if another tap already has and the
 * viewer isn't up yet: a second one would open over the first.
 */
export async function claimOpening(id: string): Promise<boolean> {
  if (Date.now() - claimedAt < CLAIM_MS) return false;
  claimedAt = Date.now();
  openingRect = await measureTile(id);
  return true;
}

/** Where to open from. Read once, so a viewer that's opened any other way starts from nowhere. */
export function takeOpeningRect(): Rect | undefined {
  const rect = openingRect;
  openingRect = undefined;
  claimedAt = 0;
  return rect;
}

/** Sets the item the viewer is showing, or nothing once it's closed. */
export function setShowing(id: string | undefined) {
  if (showing === id) return;
  showing = id;
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** Whether the viewer is showing an item, whose square is then left empty for it. */
export const useIsShowing = (id: string) =>
  useSyncExternalStore(subscribe, () => showing === id);

/**
 * Keeps the square of the item that the viewer is showing on screen in the grid under it, so that
 * swiping to another item and closing shrinks that one into its own square.
 */
export function useFollowViewer(
  scrollTo: (id: string) => void,
  /** What covers the grid's edges, where a square counts as off screen. */
  covered: { top: number; bottom: number },
) {
  const id = useSyncExternalStore(subscribe, () => showing);
  const { height } = useWindowDimensions();
  useEffect(() => {
    if (!id) return;
    measureTile(id).then((rect) => {
      const visible =
        rect &&
        rect.y >= covered.top &&
        rect.y + rect.height <= height - covered.bottom;
      if (!visible) scrollTo(id);
    });
    // Only when the viewer goes to another item.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);
}
