// An album: the albums in it, and then its photos and videos.

import { FlashList, type FlashListRef } from '@shopify/flash-list';
import { Image } from 'expo-image';
import { Stack, useRouter } from 'expo-router';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  RefreshControl,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import { useAnimatedRef } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { type AlbumCard, HttpError, type Item, media } from '@/lib/api';
import { chunk, plural } from '@/lib/format';
import { type Library, useSession } from '@/lib/libraries';
import { useAlbum, useItems } from '@/lib/queries';
import { useStatusBarOptions } from '@/lib/status-bar';
import { useColors } from '@/lib/theme';
import { useFollowViewer } from '@/zoom/tiles';
import { useFinishLanding, useZoomScroll } from '@/zoom/transition';

import { ItemTile } from './item-tile';
import { SignIn } from './sign-in';
import { TailnetHelp } from './errors';
import { Button, Icon, Message } from './ui';

const GUTTER = 16;
const GAP = 2;
/** The height of the navigator's header, without the status bar. */
const HEADER = 54;

type Row =
  | { kind: 'albums'; key: string; cards: AlbumCard[] }
  | { kind: 'items'; key: string; items: Item[] };

type Props = { library: Library; albumId: number | null };

export function AlbumView(props: Props) {
  const session = useSession(props.library.id);
  const statusBar = useStatusBarOptions();
  return (
    <>
      <Stack.Screen options={statusBar} />
      {session ? (
        <Contents {...props} session={session} />
      ) : (
        <SignIn library={props.library} />
      )}
    </>
  );
}

function Contents({ library, albumId, session }: Props & { session: string }) {
  const router = useRouter();
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const width = useWindowDimensions().width - insets.left - insets.right;
  const [refreshing, setRefreshing] = useState(false);

  const album = useAlbum(library, albumId);
  const items = useItems(library, album.data?.id ?? 0, {
    enabled: !!album.data?.items,
  });

  const albumColumns = Math.max(2, Math.floor(width / 190));
  const itemColumns = Math.max(3, Math.floor(width / 130));
  const cover = Math.floor(
    (width - GUTTER * (albumColumns + 1)) / albumColumns,
  );
  const cell = (width - GAP * (itemColumns - 1)) / itemColumns;

  const rows = useMemo(() => {
    const cards = [...(album.data?.albums ?? [])].sort((a, b) =>
      a.name.localeCompare(b.name, undefined, { numeric: true }),
    );
    const all = items.data?.pages.flatMap((page) => page.items) ?? [];
    return [
      ...chunk(cards, albumColumns).map((cards): Row => ({
        kind: 'albums',
        key: `a${cards[0].id}`,
        cards,
      })),
      ...chunk(all, itemColumns).map((items): Row => ({
        kind: 'items',
        key: `i${items[0].id}`,
        items,
      })),
    ];
  }, [album.data, items.data, albumColumns, itemColumns]);

  const list = useRef<FlashListRef<Row>>(null);
  const scroller = useAnimatedRef<any>();
  useZoomScroll(scroller);
  // The list only exists once there's an album to show.
  const loaded = !!album.data;
  useEffect(() => {
    if (loaded) scroller(list.current?.getNativeScrollRef());
  }, [loaded, scroller]);
  const finishLanding = useFinishLanding();
  useFollowViewer(
    (id) => {
      const index = rows.findIndex(
        (row) =>
          row.kind === 'items' && row.items.some((item) => `${item.id}` === id),
      );
      if (index < 0) return;
      list.current?.scrollToIndex({ index, viewPosition: 0.5 });
    },
    { top: insets.top + HEADER, bottom: insets.bottom },
  );

  const refresh = async () => {
    setRefreshing(true);
    await Promise.all([album.refetch(), album.data?.items && items.refetch()]);
    setRefreshing(false);
  };

  if (album.isPending) {
    return <ActivityIndicator style={styles.fill} color={colors.soft} />;
  }
  // What was loaded before is better than an error.
  if (!album.data) {
    const gone = album.error instanceof HttpError && album.error.status === 404;
    return (
      <Message
        text={gone ? 'This album isn’t here anymore.' : album.error.message}
      >
        {!gone && (
          <Button
            kind="plain"
            title="Try again"
            busy={album.isFetching}
            onPress={() => album.refetch()}
          />
        )}
        <TailnetHelp error={album.error} />
      </Message>
    );
  }

  const renderRow = ({ item: row }: { item: Row }) =>
    row.kind === 'albums' ? (
      <View style={styles.albums}>
        {row.cards.map((card) => (
          <Pressable
            key={card.id}
            accessibilityRole="button"
            style={({ pressed }) => [
              { width: cover },
              pressed && styles.pressed,
            ]}
            onPress={() =>
              router.push({
                pathname: '/[library]/albums/[album]',
                params: {
                  library: library.id,
                  album: card.id,
                  name: card.name,
                },
              })
            }
          >
            <View
              style={[
                styles.cover,
                { height: cover, backgroundColor: colors.surface },
              ]}
            >
              {card.previews.length ? (
                <Image
                  source={media(library, session, card.previews[0], 'thumb')}
                  style={StyleSheet.absoluteFill}
                  contentFit="cover"
                  recyclingKey={`${card.id}`}
                  transition={150}
                />
              ) : (
                <Icon name="picture" size={32} color={colors.soft} />
              )}
            </View>
            <Text
              numberOfLines={2}
              style={[styles.albumName, { color: colors.text }]}
            >
              {card.name}
            </Text>
            <Text style={[styles.albumCounts, { color: colors.soft }]}>
              {[
                card.albums && plural(card.albums, 'album'),
                plural(card.items, 'item'),
              ]
                .filter(Boolean)
                .join(' · ')}
            </Text>
          </Pressable>
        ))}
      </View>
    ) : (
      <View style={styles.items}>
        {row.items.map((item) => (
          <ItemTile
            key={item.id}
            item={item}
            library={library}
            session={session}
            album={album.data.id}
            size={cell}
          />
        ))}
      </View>
    );

  const empty = !album.data.albums.length && !album.data.items;
  return (
    <FlashList
      ref={list}
      data={rows}
      onScrollBeginDrag={finishLanding}
      renderItem={renderRow}
      keyExtractor={(row) => row.key}
      getItemType={(row) => row.kind}
      // Rows are drawn again when the number of columns stays the same but their width doesn't.
      extraData={[width, colors, session]}
      contentInsetAdjustmentBehavior="automatic"
      contentContainerStyle={{
        paddingTop: album.data.albums.length ? GUTTER : 0,
        paddingLeft: insets.left,
        paddingRight: insets.right,
      }}
      refreshControl={
        <RefreshControl refreshing={refreshing} onRefresh={refresh} />
      }
      onEndReachedThreshold={2}
      onEndReached={() => {
        if (items.hasNextPage && !items.isFetching && !items.isError) {
          items.fetchNextPage();
        }
      }}
      ListFooterComponent={
        items.isError ? (
          <Message text={items.error.message}>
            <Button
              kind="plain"
              title="Try again"
              busy={items.isFetching}
              onPress={() =>
                items.data ? items.fetchNextPage() : items.refetch()
              }
            />
          </Message>
        ) : items.isLoading || items.isFetchingNextPage ? (
          <ActivityIndicator style={styles.more} color={colors.soft} />
        ) : null
      }
      ListEmptyComponent={
        empty ? (
          <Message text="There are no photos or videos here yet. A scan on the library’s website adds them." />
        ) : null
      }
    />
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  pressed: { opacity: 0.7 },
  albums: {
    flexDirection: 'row',
    gap: GUTTER,
    paddingHorizontal: GUTTER,
    paddingBottom: 20,
  },
  cover: {
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 8,
    overflow: 'hidden',
    borderRadius: 12,
  },
  albumName: { fontSize: 16, fontWeight: '600' },
  albumCounts: { marginTop: 1, fontSize: 14 },
  items: { flexDirection: 'row', gap: GAP, paddingBottom: GAP },
  more: { padding: 24 },
});
