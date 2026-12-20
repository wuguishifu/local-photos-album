// One photo or video at a time, over the whole screen. Swiping goes through the album.

import { useEvent } from 'expo';
import { Image } from 'expo-image';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { useVideoPlayer, VideoView } from 'expo-video';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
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
  useExclusiveGestures,
  useTapGesture,
} from 'react-native-gesture-handler';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { IconButton } from '@/components/ui';
import { type Item, media } from '@/lib/api';
import { takenAt } from '@/lib/format';
import { type Library, useLibrary, useSession } from '@/lib/libraries';
import { useItems } from '@/lib/queries';

const BAR = 56;
const MAX_ZOOM = 5;
const DOUBLE_TAP = 2.5;
const PULL_TO_CLOSE = 70;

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
  const insets = useSafeAreaInsets();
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
  const [bare, setBare] = useState(false);
  const list = useRef<FlatList<Item>>(null);
  const current = items[index];

  // Turning the phone changes how wide a page is, and so where each one starts.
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

  // A video keeps the bar, because its own controls take the taps that would bring it back.
  const hidden = bare && !current?.video;

  return (
    <View style={styles.viewer}>
      <Stack.Screen
        options={{
          statusBarStyle: 'light',
          statusBarAnimation: 'fade',
          statusBarHidden: hidden,
        }}
      />
      <FlatList
        ref={list}
        data={items}
        horizontal
        pagingEnabled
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
        extraData={[index, width, height, session]}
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
          };
          return item.video ? (
            <VideoPage {...props} />
          ) : (
            <PhotoPage
              {...props}
              onTap={() => setBare((bare) => !bare)}
              onClose={() => router.back()}
            />
          );
        }}
      />
      {!hidden && (
        <View
          style={[
            styles.bar,
            {
              height: insets.top + BAR,
              paddingTop: insets.top,
              paddingLeft: insets.left + 16,
              paddingRight: insets.right + 12,
            },
          ]}
        >
          <View style={styles.caption}>
            <Text numberOfLines={1} style={styles.name}>
              {current?.name}
            </Text>
            <Text numberOfLines={1} style={styles.date}>
              {current && takenAt(current)}
            </Text>
          </View>
          <IconButton
            name="close"
            label="Close"
            size={20}
            color="#fff"
            onPress={() => router.back()}
          />
        </View>
      )}
    </View>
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
};

function PhotoPage({
  item,
  library,
  session,
  active,
  width,
  height,
  onTap,
  onClose,
}: PageProps & { onTap: () => void; onClose: () => void }) {
  const scroll = useRef<ScrollViewInstance>(null);
  const [zoomed, setZoomed] = useState(false);
  const [state, setState] = useState<'loading' | 'shown' | 'failed'>('loading');

  const zoomTo = (x: number, y: number, scale: number, animated: boolean) =>
    scroll.current?.getScrollResponder()?.scrollResponderZoomTo({
      x: x - width / scale / 2,
      y: y - height / scale / 2,
      width: width / scale,
      height: height / scale,
      animated,
    });
  useEffect(() => {
    if (active) return;
    scroll.current?.getScrollResponder()?.scrollResponderZoomTo({
      x: 0,
      y: 0,
      width,
      height,
      animated: false,
    });
  }, [active, width, height]);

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
      alwaysBounceVertical
      onScrollEndDrag={({ nativeEvent }) => {
        if (!zoomed && nativeEvent.contentOffset.y < -PULL_TO_CLOSE) onClose();
      }}
      contentInsetAdjustmentBehavior="never"
      showsHorizontalScrollIndicator={false}
      showsVerticalScrollIndicator={false}
      scrollEventThrottle={32}
      onScroll={({ nativeEvent }) =>
        setZoomed((nativeEvent.zoomScale ?? 1) > 1.01)
      }
    >
      <GestureDetector gesture={taps}>
        <View
          accessible
          accessibilityRole="image"
          accessibilityLabel={item.name}
          style={styles.page}
        >
          {state === 'failed' ? (
            <Text style={styles.failed}>This photo can’t be shown.</Text>
          ) : (
            <Image
              source={media(library, session, item, 'display')}
              style={StyleSheet.absoluteFill}
              contentFit="contain"
              // As many pixels as the screen has, until there's a reason for all of them.
              allowDownscaling={!zoomed}
              onLoad={() => setState('shown')}
              onError={() => setState('failed')}
            />
          )}
          {state === 'loading' && <ActivityIndicator color="#fff" />}
        </View>
      </GestureDetector>
    </ScrollView>
  );
}

function VideoPage({ active, ...props }: PageProps) {
  const insets = useSafeAreaInsets();
  const { item, library, session, width, height } = props;
  return (
    <View
      style={[
        styles.page,
        {
          width,
          height,
          paddingTop: insets.top + BAR,
          paddingBottom: insets.bottom,
        },
      ]}
    >
      {active ? (
        <Video source={media(library, session, item, 'original')} />
      ) : (
        item.thumb && (
          <Image
            source={media(library, session, item, 'thumb')}
            style={styles.poster}
          />
        )
      )}
    </View>
  );
}

function Video({ source }: { source: ReturnType<typeof media> }) {
  const player = useVideoPlayer(source, (player) => player.play());
  const { status } = useEvent(player, 'statusChange', {
    status: player.status,
  });
  if (status === 'error') {
    return (
      <Text style={styles.failed}>This device can’t play this video.</Text>
    );
  }
  return <VideoView player={player} style={styles.video} />;
}

const styles = StyleSheet.create({
  viewer: { flex: 1, backgroundColor: '#000' },
  page: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  poster: { width: 200, height: 200, borderRadius: 12, opacity: 0.6 },
  video: { width: '100%', height: '100%' },
  failed: { padding: 32, color: '#fff', fontSize: 16, textAlign: 'center' },
  bar: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    backgroundColor: 'rgba(0, 0, 0, 0.5)',
  },
  caption: { flex: 1 },
  name: { color: '#fff', fontSize: 16, fontWeight: '600' },
  date: { marginTop: 1, color: '#c3ccc7', fontSize: 13 },
});
