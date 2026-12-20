// An album: the albums in it, and then its photos and videos.

import { FlashList } from '@shopify/flash-list';
import { Image } from 'expo-image';
import { useRouter } from 'expo-router';
import { useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  RefreshControl,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { type AlbumCard, HttpError, type Item, media } from '@/lib/api';
import { chunk, duration, plural } from '@/lib/format';
import { type Library, useSession } from '@/lib/libraries';
import { useAlbum, useItems } from '@/lib/queries';
import { useColors } from '@/lib/theme';

import { SignIn } from './sign-in';
import { Button, Icon, Message } from './ui';

const GUTTER = 16;
const GAP = 2;

type Row =
  | { kind: 'albums'; key: string; cards: AlbumCard[] }
  | { kind: 'items'; key: string; items: Item[] };

type Props = { library: Library; albumId: number | null };

export function AlbumView(props: Props) {
  const session = useSession(props.library.id);
  if (!session) return <SignIn library={props.library} />;
  return <Contents {...props} session={session} />;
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
          <Pressable
            key={item.id}
            accessibilityRole="imagebutton"
            accessibilityLabel={item.video ? `${item.name}, video` : item.name}
            style={({ pressed }) => [
              styles.item,
              { width: cell, height: cell, backgroundColor: colors.surface },
              pressed && styles.pressed,
            ]}
            onPress={() =>
              router.push({
                pathname: '/[library]/view',
                params: {
                  library: library.id,
                  album: album.data.id,
                  item: item.id,
                },
              })
            }
          >
            {item.thumb ? (
              <Image
                source={media(library, session, item, 'thumb')}
                style={StyleSheet.absoluteFill}
                recyclingKey={`${item.id}`}
                transition={150}
              />
            ) : (
              <>
                <Icon
                  name={item.video ? 'play' : 'picture'}
                  size={28}
                  color={colors.soft}
                />
                <Text
                  numberOfLines={1}
                  style={[styles.itemName, { color: colors.soft }]}
                >
                  {item.name}
                </Text>
              </>
            )}
            {item.video && (
              <View style={styles.badge}>
                <Icon name="play" size={10} color="#fff" />
                <Text style={styles.badgeText}>
                  {duration(item.duration_ms)}
                </Text>
              </View>
            )}
          </Pressable>
        ))}
      </View>
    );

  const empty = !album.data.albums.length && !album.data.items;
  return (
    <FlashList
      data={rows}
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
  item: {
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  itemName: {
    position: 'absolute',
    left: 8,
    right: 8,
    bottom: 6,
    fontSize: 12,
  },
  badge: {
    position: 'absolute',
    top: 6,
    right: 6,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingVertical: 3,
    paddingHorizontal: 7,
    borderRadius: 99,
    backgroundColor: 'rgba(0, 0, 0, 0.62)',
  },
  badgeText: { color: '#fff', fontSize: 12, fontVariant: ['tabular-nums'] },
  more: { padding: 24 },
});
