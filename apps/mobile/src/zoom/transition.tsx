// The viewer's opening and closing, like in Photos: an item grows out of its square in the grid,
// dragging it down shrinks it and lets the grid show through, and letting go shrinks it back into
// its square, or settles it back open.
//
// All of it runs on the UI thread, by transforms alone. A frame, which clips, goes from the square to
// the screen. The screen inside it is scaled back, so that the item covers the square at one end, as
// the grid shows it, and is shown whole at the other.

import { Image, type ImageSource } from 'expo-image';
import {
  createContext,
  type ReactNode,
  use,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { StyleSheet, useWindowDimensions, View } from 'react-native';
import { usePanGesture } from 'react-native-gesture-handler';
import Animated, {
  type AnimatedRef,
  cancelAnimation,
  Extrapolation,
  interpolate,
  makeMutable,
  type SharedValue,
  useAnimatedStyle,
  useDerivedValue,
  useScrollOffset,
  useSharedValue,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { scheduleOnRN, scheduleOnUI } from 'react-native-worklets';

import { type Rect, setShowing } from './tiles';

export type Size = { width: number; height: number };

/** How small a drag down a whole screen's height shrinks the item. */
const DRAG_MIN_SCALE = 0.5;
/** How far down a drag takes away the black behind the item: all of it, from the start. */
const BACKDROP_FADE_DISTANCE = 200;
/** How far down a drag takes away the header. */
const CHROME_FADE_DISTANCE = 40;
/** A drag let go of this far down closes, unless it's thrown back up. */
const CLOSE_DISTANCE = 100;
/** A drag thrown down this fast closes, however short. */
const CLOSE_VELOCITY = 600;
const OPEN_SPRING = { duration: 450, dampingRatio: 0.85 };
const CLOSE_SPRING = { duration: 400, dampingRatio: 1 };
const CANCEL_SPRING = { duration: 350, dampingRatio: 1 };
const CHROME_FADE_MS = 200;
/** How quickly a closing item still on its way to its square fades when the grid is scrolled. */
const LANDING_FADE_MS = 150;
/** An item going from its square crop to its own shape, once that's known. */
const UNCROP = { duration: 220 };

/** What to draw of the item that the viewer is showing: its square crop, and all of it. */
type Flight = { thumb?: ImageSource; display?: ImageSource };

/**
 * Where the viewer's item is, shared by the viewer and the layer over the grid that finishes its
 * closing.
 */
type Geometry = {
  /** 0 at the square, 1 open. */
  progress: SharedValue<number>;
  dragX: SharedValue<number>;
  dragY: SharedValue<number>;
  /** The item's size on screen, open and unzoomed: centered, shown whole. */
  item: SharedValue<Size>;
  /** The square it opens from and closes into, or where it fades to without one. */
  target: SharedValue<Rect>;
  hasTarget: SharedValue<boolean>;
  /** 1 once the viewer is gone and the layer over the grid is drawing the item. */
  handedOff: SharedValue<number>;
  /** How far the grid is scrolled. */
  scroll: SharedValue<number>;
  /** How far it was scrolled when the viewer went. The square has moved by the rest since. */
  scrollAtHandOff: SharedValue<number>;
};

type Zoom = Geometry & {
  setFlight: (flight: Flight | undefined) => void;
  landed: () => void;
  finishLanding: () => void;
};

const ZoomContext = createContext<Zoom | null>(null);

function useZoom(): Zoom {
  const zoom = use(ZoomContext);
  if (!zoom) throw new Error('There’s no ZoomProvider around this');
  return zoom;
}

/**
 * Holds the viewer's opening and closing, and draws the end of its closing over the grid, so that the
 * viewer can go as soon as a close starts, and the grid takes touches again at once instead of after
 * the item lands in its square. Goes around the navigator that has the grid and the viewer, and has
 * to fill the window.
 */
export function ZoomProvider({ children }: { children: ReactNode }) {
  const [geometry] = useState<Geometry>(() => ({
    progress: makeMutable(0),
    dragX: makeMutable(0),
    dragY: makeMutable(0),
    item: makeMutable({ width: 1, height: 1 }),
    target: makeMutable({ x: 0, y: 0, width: 1, height: 1 }),
    hasTarget: makeMutable(false),
    handedOff: makeMutable(0),
    scroll: makeMutable(0),
    scrollAtHandOff: makeMutable(0),
  }));
  const [flight, setFlight] = useState<Flight>();
  const zoom = useMemo<Zoom>(
    () => ({
      ...geometry,
      setFlight,
      landed: () => {
        // Opened again in the meantime: it's the new viewer's now.
        if (!geometry.handedOff.get()) return;
        setShowing(undefined);
        // The square is back first, under the item, and then the item goes.
        requestAnimationFrame(() => {
          geometry.handedOff.set(0);
          setFlight(undefined);
        });
      },
      finishLanding: () => {
        if (!geometry.handedOff.get()) return;
        // It stops where it is (its spring ends unfinished, so `landed` doesn't run as well) and
        // fades, while its square is back at once wherever the grid takes it.
        cancelAnimation(geometry.progress);
        setShowing(undefined);
        geometry.handedOff.set(
          withTiming(0, { duration: LANDING_FADE_MS }, (finished) => {
            'worklet';
            // Not if the viewer opening again cut it short: the item is its own then.
            if (finished) scheduleOnRN(setFlight, undefined);
          }),
        );
      },
    }),
    [geometry],
  );
  return (
    <ZoomContext value={zoom}>
      {children}
      <Landing geometry={geometry} flight={flight} />
    </ZoomContext>
  );
}

/** Keeps track of how far the grid is scrolled, for a closing item to move along with it. */
export function useZoomScroll(list: AnimatedRef<any>) {
  useScrollOffset(list, useZoom().scroll);
}

/**
 * Fades out a closing item that's still on its way to its square, and shows the square. For when the
 * grid is scrolled, which moves the square out from under it.
 */
export const useFinishLanding = () => useZoom().finishLanding;

/**
 * The item on its way back into its square once the viewer is gone, over the grid and letting touches
 * through. It's there all along, unseen, with the viewer's item loaded, so that taking over from the
 * viewer doesn't show.
 */
function Landing({
  geometry,
  flight,
}: {
  geometry: Geometry;
  flight: Flight | undefined;
}) {
  const { handedOff, scroll, scrollAtHandOff, item } = geometry;
  const { frameStyle, contentStyle, backdropStyle } = useZoomStyles(
    geometry,
    false,
  );
  const shownStyle = useAnimatedStyle(() => ({ opacity: handedOff.get() }));
  const scrolledStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: scrollAtHandOff.get() - scroll.get() }],
  }));
  return (
    <Animated.View
      pointerEvents="none"
      style={[StyleSheet.absoluteFill, shownStyle]}
    >
      <Animated.View style={[styles.backdrop, backdropStyle]} />
      <Animated.View style={[styles.fill, scrolledStyle]}>
        <Animated.View style={[styles.frame, frameStyle]}>
          <Animated.View style={[styles.center, contentStyle]}>
            <Cropped size={item}>
              {flight?.thumb && (
                <Image
                  source={flight.thumb}
                  style={StyleSheet.absoluteFill}
                  cachePolicy="memory-disk"
                />
              )}
              {flight?.display && (
                <Image
                  source={flight.display}
                  style={StyleSheet.absoluteFill}
                  cachePolicy="memory-disk"
                />
              )}
            </Cropped>
          </Animated.View>
        </Animated.View>
      </Animated.View>
    </Animated.View>
  );
}

/** Cuts what covers it to a size, which can be animated. */
function Cropped({
  size,
  children,
}: {
  size: SharedValue<Size>;
  children: ReactNode;
}) {
  const style = useAnimatedStyle(() => size.get());
  return (
    <Animated.View style={[styles.cropped, style]}>{children}</Animated.View>
  );
}

/**
 * The item in the viewer. Until its shape is known it's a square, like its thumbnail, which then
 * opens up to show the rest of it. The children have to cover it, cropped from the center.
 */
export function ZoomItem({
  fitted,
  children,
}: {
  fitted: Size;
  children: ReactNode;
}) {
  const size = useSharedValue(fitted);
  const { width, height } = fitted;
  useEffect(() => {
    size.set(withTiming({ width, height }, UNCROP));
  }, [size, width, height]);
  return (
    <View style={styles.center} pointerEvents="none">
      <Cropped size={size}>{children}</Cropped>
    </View>
  );
}

export function useZoomTransition({
  from,
  fitted,
  flight,
  chrome,
  dragEnabled,
  staysToLand,
  findTarget,
  onDrag,
  onClosing,
  onClosed,
}: {
  /** Where it opens from: a square in the grid, or nothing to fade in instead. */
  from: Rect | undefined;
  /** The item's size on screen: centered, shown whole. */
  fitted: Size;
  /** The item showing, for the layer over the grid to draw once the viewer is gone. */
  flight: Flight;
  /** Whether the header is showing. */
  chrome: boolean;
  dragEnabled: boolean;
  /**
   * Whether the viewer draws its closing to the end, because nothing else can: a playing video. The
   * grid doesn't take touches until then.
   */
  staysToLand: boolean;
  /** Where to close into, looked up as a drag starts. Nothing, or off screen, fades out instead. */
  findTarget: () => Promise<Rect | undefined>;
  onDrag: (dragging: boolean) => void;
  onClosing: () => void;
  /** The viewer should go, at once. */
  onClosed: () => void;
}) {
  const zoom = useZoom();
  const { width, height } = useWindowDimensions();
  const { progress, dragX, dragY, item, target, hasTarget, handedOff } = zoom;
  const { scroll, scrollAtHandOff, setFlight, landed } = zoom;
  const chromeShown = useSharedValue(chrome ? 1 : 0);
  const zoomStyles = useZoomStyles(zoom, true);

  // Before the first frame, so that it starts at the square and not where the last one closed.
  useState(() => {
    progress.set(0);
    dragX.set(0);
    dragY.set(0);
    handedOff.set(0);
    item.set(fitted);
    target.set(from ?? shrunk(fitted, width, height));
    hasTarget.set(!!from);
  });

  // Along with `ZoomItem`.
  useEffect(() => {
    item.set(
      withTiming({ width: fitted.width, height: fitted.height }, UNCROP),
    );
  }, [item, fitted.width, fitted.height]);

  /**
   * Whether it's finished opening. Until then the layer over the grid only has the thumbnail, so that
   * a large photo isn't loaded a second time while it opens.
   */
  const [opened, setOpened] = useState(false);
  useEffect(() => {
    setFlight({
      thumb: flight.thumb,
      display: opened ? flight.display : undefined,
    });
    // The sources are new objects every time.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [setFlight, flight.thumb?.uri, flight.display?.uri, opened]);

  useEffect(() => {
    chromeShown.set(withTiming(chrome ? 1 : 0, { duration: CHROME_FADE_MS }));
  }, [chrome, chromeShown]);

  const aim = async () => {
    const rect = await findTarget();
    const visible =
      !!rect &&
      rect.y + rect.height > 0 &&
      rect.y < height &&
      rect.x + rect.width > 0 &&
      rect.x < width;
    hasTarget.set(visible);
    target.set(visible ? rect : shrunk(item.get(), width, height));
  };

  /** The square being looked up since a drag started, for a close to wait for. */
  const aiming = useRef<Promise<void>>(Promise.resolve());
  const startDrag = () => {
    onDrag(true);
    aiming.current = aim();
  };

  const landHere = () => {
    setShowing(undefined);
    requestAnimationFrame(onClosed);
  };
  const settleClosed = () => {
    'worklet';
    if (!staysToLand) {
      scrollAtHandOff.set(scroll.get());
      // Here, on the UI thread, so the other layer shows on the same frame that the viewer's black
      // goes.
      handedOff.set(1);
      scheduleOnRN(onClosed);
    }
    progress.set(
      withSpring(0, CLOSE_SPRING, (finished) => {
        'worklet';
        if (finished) scheduleOnRN(staysToLand ? landHere : landed);
      }),
    );
  };
  // A flick can end before its square is found, and closing toward the last one would jump.
  const closeFromDrag = async () => {
    onClosing();
    await aiming.current;
    scheduleOnUI(settleClosed);
  };

  const gesture = usePanGesture({
    enabled: dragEnabled,
    // Down only, and given up to a sideways swipe, for the next item, that gets there first.
    activeOffsetY: 10,
    failOffsetX: [-10, 10],
    onActivate: () => {
      'worklet';
      scheduleOnRN(startDrag);
    },
    onUpdate: ({ translationX, translationY }) => {
      'worklet';
      dragX.set(translationX);
      dragY.set(translationY);
    },
    onDeactivate: ({ translationY, velocityY, canceled }) => {
      'worklet';
      const close =
        !canceled &&
        (velocityY > CLOSE_VELOCITY ||
          (translationY > CLOSE_DISTANCE && velocityY > -150));
      if (close) {
        scheduleOnRN(closeFromDrag);
      } else {
        dragX.set(withSpring(0, CANCEL_SPRING));
        dragY.set(withSpring(0, CANCEL_SPRING));
        scheduleOnRN(onDrag, false);
      }
    },
  });

  const chromeStyle = useAnimatedStyle(() => ({
    opacity:
      chromeShown.get() *
      clamp(progress.get()) *
      interpolate(
        dragY.get(),
        [0, CHROME_FADE_DISTANCE],
        [1, 0],
        Extrapolation.CLAMP,
      ),
  }));

  return {
    gesture,
    ...zoomStyles,
    chromeStyle,
    open: () =>
      progress.set(
        withSpring(1, OPEN_SPRING, (finished) => {
          'worklet';
          if (finished) scheduleOnRN(setOpened, true);
        }),
      ),
    /** Closes without a drag, as a button does. */
    close: async () => {
      onClosing();
      await aim();
      scheduleOnUI(settleClosed);
    },
  };
}

function useZoomStyles(
  { progress, dragX, dragY, item, target, hasTarget, handedOff }: Geometry,
  viewer: boolean,
) {
  const { width, height } = useWindowDimensions();

  const geometry = useDerivedValue(() => {
    const p = progress.get();
    const t = target.get();
    const f = item.get();
    // Open, it's the whole screen: scaled about its center as it's dragged, and then moved.
    const scale = interpolate(
      dragY.get(),
      [0, height],
      [1, DRAG_MIN_SCALE],
      Extrapolation.CLAMP,
    );
    const frameWidth = lerp(t.width, width * scale, p);
    const frameHeight = lerp(t.height, height * scale, p);
    // In the square, the item covers it.
    const cover = Math.max(t.width / f.width, t.height / f.height);
    return {
      x: lerp(t.x + t.width / 2, width / 2 + dragX.get(), p) - width / 2,
      y: lerp(t.y + t.height / 2, height / 2 + dragY.get(), p) - height / 2,
      scaleX: frameWidth / width,
      scaleY: frameHeight / height,
      itemScale: lerp(cover, scale, p),
    };
  });

  const frameStyle = useAnimatedStyle(() => {
    const { x, y, scaleX, scaleY } = geometry.get();
    return {
      // With no square to go to, it fades instead.
      opacity: hasTarget.get() ? 1 : clamp(progress.get()),
      transform: [{ translateX: x }, { translateY: y }, { scaleX }, { scaleY }],
    };
  });

  const contentStyle = useAnimatedStyle(() => {
    const { itemScale, scaleX, scaleY } = geometry.get();
    return {
      transform: [
        { scaleX: itemScale / scaleX },
        { scaleY: itemScale / scaleY },
      ],
    };
  });

  const backdropStyle = useAnimatedStyle(() => ({
    opacity:
      // The viewer's black goes once the other layer draws it: the two over each other, part faded,
      // are darker than either.
      (viewer ? 1 - handedOff.get() : 1) *
      clamp(progress.get()) *
      interpolate(
        dragY.get(),
        [0, BACKDROP_FADE_DISTANCE],
        [1, 0],
        Extrapolation.CLAMP,
      ),
  }));

  return { frameStyle, contentStyle, backdropStyle };
}

/** The item a little smaller than when it's open: where it fades to with no square to go to. */
function shrunk(fitted: Size, width: number, height: number): Rect {
  const scale = 0.85;
  return {
    x: (width - fitted.width * scale) / 2,
    y: (height - fitted.height * scale) / 2,
    width: fitted.width * scale,
    height: fitted.height * scale,
  };
}

/** An item's size when all of it is shown on a screen. It's taken for a square if it isn't known. */
export function fitInside(item: Size | undefined, screen: Size): Size {
  const { width, height } = item ?? { width: 1, height: 1 };
  const scale = Math.min(screen.width / width, screen.height / height);
  return { width: width * scale, height: height * scale };
}

function lerp(from: number, to: number, p: number) {
  'worklet';
  return from + (to - from) * p;
}

function clamp(value: number) {
  'worklet';
  return Math.min(Math.max(value, 0), 1);
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  cropped: { overflow: 'hidden' },
  backdrop: { ...StyleSheet.absoluteFill, backgroundColor: '#000' },
  frame: { flex: 1, overflow: 'hidden' },
});
