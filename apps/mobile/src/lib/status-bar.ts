// The viewer is see-through, so that it can open and close over the album. iOS then takes the status
// bar from the album's screen instead of the viewer's, which has to set it for the viewer.

import { Stack } from 'expo-router';
import { type ComponentProps, useSyncExternalStore } from 'react';

type Options = Extract<
  ComponentProps<typeof Stack.Screen>['options'],
  { statusBarHidden?: boolean }
>;

/** What the viewer needs: nothing while it's closed, or closing. */
type Wanted = 'light' | 'hidden' | null;

let wanted: Wanted = null;
const listeners = new Set<() => void>();

export function setViewerStatusBar(next: Wanted) {
  if (wanted === next) return;
  wanted = next;
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** Options for a screen that the viewer opens over. */
export function useStatusBarOptions(): Options {
  const wanted = useSyncExternalStore(subscribe, getWanted);
  return {
    statusBarStyle: wanted ? 'light' : 'auto',
    statusBarHidden: wanted === 'hidden',
    statusBarAnimation: 'fade',
  };
}

const getWanted = () => wanted;
