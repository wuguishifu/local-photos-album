// The shape of every photo and video that's been shown. The server doesn't say, so it's only known
// once something of it has loaded. The grid learns it from the thumbnails, so that the viewer opens an
// item in its shape from the first frame instead of changing it as it opens.

import type { Picture } from '@/lib/api';

import type { Size } from './transition';

/**
 * A thumbnail has the item's shape, but it's only `exact` once the item itself has loaded: one made by
 * an older server is a square crop.
 */
type Shape = Size & { exact: boolean };

const shapes = new Map<string, Shape>();

const key = (library: string, { id, version }: Picture) =>
  `${library}/${id}/${version}`;

export const getShape = (library: string, item: Picture): Size | undefined =>
  shapes.get(key(library, item));

/** Remembers an item's shape. True if that changes what was known of it. */
export function learnShape(
  library: string,
  item: Picture,
  { width, height }: Size,
  exact: boolean,
): boolean {
  const known = shapes.get(key(library, item));
  if (!width || !height || known?.exact) return false;
  if (known && (!exact || sameShape(known, { width, height }))) {
    if (exact) known.exact = true;
    return false;
  }
  shapes.set(key(library, item), { width, height, exact });
  return true;
}

/** Whether two sizes have the same shape, give or take a thumbnail's rounding. */
const sameShape = (a: Size, b: Size) =>
  Math.abs((a.width / a.height) * (b.height / b.width) - 1) < 0.01;
