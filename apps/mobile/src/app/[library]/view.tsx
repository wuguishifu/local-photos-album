// One photo or video at a time, over the whole screen. Swiping goes through the album.

import { useEvent, useEventListener } from 'expo';
import { Image } from 'expo-image';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { type VideoPlayer, useVideoPlayer, VideoView } from 'expo-video';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import {
  ActivityIndicator,
  FlatList,
  ScrollView,
  type ScrollViewInstance,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import {
  GestureDetector,
  GestureHandlerRootView,
  useExclusiveGestures,
  useTapGesture,
} from 'react-native-gesture-handler';
import Animated from 'react-native-reanimated';

import { VideoControls } from '@/components/video-controls';
import { ViewerBar } from '@/components/viewer-bar';
import { type Item, media } from '@/lib/api';
import { type Library, useLibrary, useSession } from '@/lib/libraries';
import { useItems } from '@/lib/queries';
import { setViewerStatusBar } from '@/lib/status-bar';
import { measureTile, setShowing, takeOpeningRect } from '@/zoom/tiles';
import {
  fitInside,
  type Size,
  useZoomTransition,
  ZoomItem,
} from '@/zoom/transition';

const MAX_ZOOM = 5;
const DOUBLE_TAP = 2.5;
/** How long opening waits for the thumbnail to be on screen before it goes anyway. */
const OPEN_WAIT_MS = 150;

/**
 * The shape of every photo and video that's been shown. The server doesn't say, so it's only known
 * once something of it has loaded, and remembering it lets it open in the right shape the next time.
 * A thumbnail has the item's shape, but only `exact` once the item itself has loaded: one made by an
 * older server is a square crop.
 */
const shapes = new Map<string, Size & { exact: boolean }>();

/** Whether two sizes have the same shape, give or take a thumbnail's rounding. */
const sameShape = (a: Size, b: Size) =>
  Math.abs((a.width / a.height) * (b.height / b.width) - 1) < 0.01;

export default function ViewScreen() {
  const params = useLocalSearchParams<{
    library: string;
    album: string;
    item: string;
  }>();
  const library = useLibrary(params.library);
  const session = useSession(params.library);
  if (!library || !session) return <SignedOut />;
  return (
    <Viewer
      library={library}
      session={session}
      album={Number(params.album)}
      first={Number(params.item)}
    />
  );
}

/** Goes back to the album, which is where to sign in again. */
function SignedOut() {
  const router = useRouter();
  useEffect(() => router.back(), [router]);
  return null;
}

type ViewerProps = {
  library: Library;
  session: string;
  album: number;
  /** The id of the item to start with. */
  first: number;
};

function Viewer({ library, session, album, first }: ViewerProps) {
  const router = useRouter();
  const { width, height } = useWindowDimensions();
  const { data, hasNextPage, isFetching, fetchNextPage } = useItems(
    library,
    album,
    // What a scan added would move everything along, and show another photo than the one opened.
    { refetchOnMount: false },
  );
  const items = data?.pages.flatMap((page) => page.items) ?? [];
  const [index, setIndex] = useState(() =>
    Math.max(
      0,
      items.findIndex(({ id }) => id === first),
    ),
  );
  const current = items[index];

  const [from] = useState(takeOpeningRect);
  const [opened, setOpened] = useState(false);
  const [bare, setBare] = useState(false);
  const [zoomed, setZoomed] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [closing, setClosing] = useState(false);
  /** Closing waits for the photo to zoom out, so that it's whole when it starts. */
  const [zoomingOut, setZoomingOut] = useState(false);
  const closed = useRef(false);

  // Only counts up, to draw again when a shape is added.
  const [, setShapesSeen] = useState(0);
  const shapeKey = (item: Item) => `${library.id}/${item.id}/${item.version}`;
  const learnShape = (item: Item, { width, height }: Size, exact: boolean) => {
    const known = shapes.get(shapeKey(item));
    if (!width || !height || known?.exact) return;
    if (known && (!exact || sameShape(known, { width, height }))) {
      if (exact) known.exact = true;
      return;
    }
    shapes.set(shapeKey(item), { width, height, exact });
    setShapesSeen((seen) => seen + 1);
  };
  const fitted = (item: Item | undefined) =>
    fitInside(item && shapes.get(shapeKey(item)), { width, height });
  /** The player of the video being looked at, for its controls. */
  const [player, setPlayer] = useState<VideoPlayer>();
  const toggleChrome = useCallback(() => setBare((bare) => !bare), []);
  const hideChrome = useCallback(() => setBare(true), []);

  const transition = useZoomTransition({
    from,
    fitted: fitted(current),
    flight: {
      thumb: current?.thumb
        ? media(library, session, current, 'thumb')
        : undefined,
      display:
        current && !current.video
          ? media(library, session, current, 'display')
          : undefined,
    },
    chrome: !bare,
    dragEnabled: !zoomed && !closing,
    staysToLand: !!current?.video,
    findTarget: () =>
      current ? measureTile(`${current.id}`) : Promise.resolve(undefined),
    onDrag: setDragging,
    onClosing: () => setClosing(true),
    onClosed: () => {
      closed.current = true;
      router.back();
    },
  });

  // Opens once there's something of the item to open, whose square stays until then.
  const { open, close } = transition;
  const started = useRef(false);
  const startOpening = () => {
    if (started.current) return;
    started.current = true;
    open();
    setOpened(true);
  };
  useEffect(() => {
    const timer = setTimeout(startOpening, OPEN_WAIT_MS);
    return () => clearTimeout(timer);
    // Once, as it's first shown.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const currentId = current?.id;
  useEffect(() => {
    if (!opened || currentId === undefined) return;
    // Two frames later, when the item is sure to have been drawn over its square. Emptied right
    // away, the square can be seen empty for a frame.
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => setShowing(`${currentId}`));
    });
    return () => cancelAnimationFrame(frame);
  }, [opened, currentId]);
  // If it's closing, its square stays empty until the item lands in it.
  useEffect(
    () => () => {
      if (!closed.current) setShowing(undefined);
    },
    [],
  );

  const back = () => {
    if (zoomed) setZoomingOut(true);
    else close();
  };
  const zoomChanged = (zoomed: boolean) => {
    setZoomed(zoomed);
    if (zoomed || !zoomingOut) return;
    setZoomingOut(false);
    close();
  };

  // Turning the phone changes how wide a page is, and so where each one starts.
  const list = useRef<FlatList<Item>>(null);
  const at = useRef(index);
  useEffect(() => {
    at.current = index;
  }, [index]);
  useLayoutEffect(() => {
    list.current?.scrollToOffset({
      offset: at.current * width,
      animated: false,
    });
  }, [width]);

  useEffect(() => {
    if (index + 5 >= items.length && hasNextPage && !isFetching) {
      fetchNextPage();
    }
  }, [index, items.length, hasNextPage, isFetching, fetchNextPage]);

  // Once the album shows through, the status bar is as it is there.
  const leaving = dragging || closing;
  const statusBar = leaving ? null : bare ? 'hidden' : 'light';
  useEffect(() => setViewerStatusBar(statusBar), [statusBar]);
  useEffect(() => () => setViewerStatusBar(null), []);
  return (
    <GestureHandlerRootView style={styles.fill}>
      <Animated.View
        pointerEvents="none"
        style={[styles.backdrop, transition.backdropStyle]}
      />
      <GestureDetector gesture={transition.gesture}>
        <Animated.View style={[styles.frame, transition.frameStyle]}>
          <Animated.View style={[styles.fill, transition.contentStyle]}>
            <FlatList
              ref={list}
              data={items}
              horizontal
              pagingEnabled
              scrollEnabled={!closing}
              showsHorizontalScrollIndicator={false}
              contentInsetAdjustmentBehavior="never"
              keyExtractor={({ id }) => `${id}`}
              initialScrollIndex={index}
              getItemLayout={(_, i) => ({
                length: width,
                offset: width * i,
                index: i,
              })}
              initialNumToRender={1}
              maxToRenderPerBatch={2}
              windowSize={3}
              onMomentumScrollEnd={({ nativeEvent }) =>
                setIndex(Math.round(nativeEvent.contentOffset.x / width))
              }
              renderItem={({ item, index: i }) => {
                const props = {
                  item,
                  library,
                  session,
                  active: i === index,
                  width,
                  height,
                  fitted: fitted(item),
                  onShape: (shape: Size, exact: boolean) =>
                    learnShape(item, shape, exact),
                  onShown: i === index ? startOpening : undefined,
                };
                return item.video ? (
                  <VideoPage
                    {...props}
                    onTap={toggleChrome}
                    onPlayer={setPlayer}
                  />
                ) : (
                  <PhotoPage
                    {...props}
                    zoomOut={zoomingOut}
                    onTap={toggleChrome}
                    onZoom={zoomChanged}
                  />
                );
              }}
            />
          </Animated.View>
        </Animated.View>
      </GestureDetector>
      {current?.video && player && (
        <VideoControls
          player={player}
          shown={!bare && !leaving}
          onHide={hideChrome}
          style={transition.chromeStyle}
        />
      )}
      <ViewerBar
        item={current}
        shown={!bare && !leaving}
        onBack={back}
        style={transition.chromeStyle}
      />
    </GestureHandlerRootView>
  );
}

type PageProps = {
  item: Item;
  library: Library;
  session: string;
  /** Whether it's the one being looked at, rather than a neighbor that's ready for a swipe. */
  active: boolean;
  width: number;
  height: number;
  /** Its size on screen, or a square until its shape is known. */
  fitted: Size;
  /** Its shape, from its thumbnail or, `exact`, from the item itself. */
  onShape: (shape: Size, exact: boolean) => void;
  /** When there's something of it on screen. */
  onShown?: () => void;
};

function PhotoPage({
  item,
  library,
  session,
  active,
  width,
  height,
  fitted,
  onShape,
  onShown,
  zoomOut,
  onTap,
  onZoom,
}: PageProps & {
  zoomOut: boolean;
  onTap: () => void;
  /** Only while it's active. */
  onZoom: (zoomed: boolean) => void;
}) {
  const scroll = useRef<ScrollViewInstance>(null);
  const [zoomed, setZoomed] = useState(false);
  const [state, setState] = useState<'loading' | 'shown' | 'failed'>('loading');

  const zoomTo = useCallback(
    (x: number, y: number, scale: number, animated: boolean) =>
      scroll.current?.getScrollResponder()?.scrollResponderZoomTo({
        x: x - width / scale / 2,
        y: y - height / scale / 2,
        width: width / scale,
        height: height / scale,
        animated,
      }),
    [width, height],
  );
  useEffect(() => {
    if (!active) zoomTo(width / 2, height / 2, 1, false);
  }, [active, width, height, zoomTo]);
  useEffect(() => {
    if (active && zoomOut) zoomTo(width / 2, height / 2, 1, true);
  }, [active, zoomOut, width, height, zoomTo]);

  const twice = useTapGesture({
    numberOfTaps: 2,
    // A single tap waits this long to be sure there's no second.
    maxDelay: 250,
    runOnJS: true,
    onActivate: ({ x, y }) => {
      if (zoomed) zoomTo(width / 2, height / 2, 1, true);
      else zoomTo(x, y, DOUBLE_TAP, true);
    },
  });
  const once = useTapGesture({ runOnJS: true, onActivate: onTap });
  const taps = useExclusiveGestures(twice, once);

  return (
    <ScrollView
      ref={scroll}
      style={{ width, height }}
      contentContainerStyle={{ width, height }}
      maximumZoomScale={MAX_ZOOM}
      centerContent
      // A drag down closes the viewer, so the page mustn't move with it.
      alwaysBounceVertical={false}
      alwaysBounceHorizontal={false}
      contentInsetAdjustmentBehavior="never"
      showsHorizontalScrollIndicator={false}
      showsVerticalScrollIndicator={false}
      scrollEventThrottle={16}
      onScroll={({ nativeEvent }) => {
        const now = (nativeEvent.zoomScale ?? 1) > 1.01;
        if (now === zoomed) return;
        setZoomed(now);
        if (active) onZoom(now);
      }}
    >
      <GestureDetector gesture={taps}>
        <View
          accessible
          accessibilityRole="image"
          accessibilityLabel={item.name}
          style={styles.fill}
        >
          <ZoomItem fitted={fitted}>
            {item.thumb && (
              <Image
                source={media(library, session, item, 'thumb')}
                style={StyleSheet.absoluteFill}
                cachePolicy="memory-disk"
                onLoad={({ source }) => onShape(source, false)}
                onDisplay={onShown}
              />
            )}
            {state !== 'failed' && (
              <Image
                source={media(library, session, item, 'display')}
                style={StyleSheet.absoluteFill}
                cachePolicy="memory-disk"
                transition={{ duration: 150, skipOnCacheHit: 'all' }}
                // As many pixels as the screen has, until there's a reason for all of them.
                allowDownscaling={!zoomed}
                onLoad={({ source }) => {
                  setState('shown');
                  onShape(source, true);
                }}
                onError={() => setState('failed')}
              />
            )}
          </ZoomItem>
          {state === 'failed' && !item.thumb && (
            <View style={styles.over}>
              <Text style={styles.failed}>This photo can’t be shown.</Text>
            </View>
          )}
          {state === 'loading' && !item.thumb && (
            <ActivityIndicator color="#fff" style={styles.over} />
          )}
        </View>
      </GestureDetector>
    </ScrollView>
  );
}

function VideoPage({
  active,
  onTap,
  onPlayer,
  ...props
}: PageProps & {
  onTap: () => void;
  /** Only while it's active, when it has one. */
  onPlayer: (player: VideoPlayer | undefined) => void;
}) {
  const { item, library, session, width, height, onShown } = props;
  const tap = useTapGesture({ runOnJS: true, onActivate: onTap });
  return (
    <GestureDetector gesture={tap}>
      <View style={{ width, height }}>
        {item.thumb && (
          <View style={[styles.over, styles.center]}>
            <Image
              source={media(library, session, item, 'thumb')}
              style={props.fitted}
              // An older server's is the middle of the video, which then stays in the middle.
              contentFit="contain"
              cachePolicy="memory-disk"
              onLoad={({ source }) => props.onShape(source, false)}
              onDisplay={onShown}
            />
          </View>
        )}
        {active && (
          <Video
            source={media(library, session, item, 'original')}
            onShape={props.onShape}
            onPlayer={onPlayer}
          />
        )}
      </View>
    </GestureDetector>
  );
}

function Video({
  source,
  onShape,
  onPlayer,
}: {
  source: ReturnType<typeof media>;
  onShape: (shape: Size, exact: boolean) => void;
  onPlayer: (player: VideoPlayer | undefined) => void;
}) {
  const player = useVideoPlayer(source, (player) => player.play());
  const [rendered, setRendered] = useState(false);
  const { status } = useEvent(player, 'statusChange', {
    status: player.status,
  });
  useEventListener(player, 'statusChange', async ({ status }) => {
    if (status !== 'readyToPlay') return;
    // The size the player gives is from before the video is turned upright, and a frame's isn't.
    const size = { maxWidth: 256, maxHeight: 256 };
    const [frame] = await player
      .generateThumbnailsAsync(0, size)
      .catch(() => []);
    if (frame) onShape(frame, true);
  });
  const failed = status === 'error';
  // Its controls are the viewer's.
  useEffect(() => {
    if (failed) return;
    onPlayer(player);
    return () => onPlayer(undefined);
  }, [player, failed, onPlayer]);
  if (failed) {
    return (
      <View style={[styles.over, styles.center, styles.dim]}>
        <Text style={styles.failed}>This device can’t play this video.</Text>
      </View>
    );
  }
  return (
    <VideoView
      player={player}
      nativeControls={false}
      allowsVideoFrameAnalysis={false}
      style={[styles.fill, !rendered && styles.unseen]}
      onFirstFrameRender={() => setRendered(true)}
    />
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  center: { alignItems: 'center', justifyContent: 'center' },
  over: StyleSheet.absoluteFill,
  unseen: { opacity: 0 },
  dim: { backgroundColor: 'rgba(0, 0, 0, 0.6)' },
  backdrop: { ...StyleSheet.absoluteFill, backgroundColor: '#000' },
  // What shows of the screen while it opens and closes: the item, cropped to its square.
  frame: { flex: 1, overflow: 'hidden' },
  failed: { padding: 32, color: '#fff', fontSize: 16, textAlign: 'center' },
});
