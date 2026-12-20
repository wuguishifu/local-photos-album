import { Image } from 'expo-image';
import { useRouter } from 'expo-router';
import { useMemo } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { type Item, media } from '@/lib/api';
import { duration } from '@/lib/format';
import type { Library } from '@/lib/libraries';
import { useColors } from '@/lib/theme';
import { learnShape } from '@/zoom/shapes';
import { claimOpening, trackTile, useIsShowing } from '@/zoom/tiles';

import { Icon } from './ui';

/** A square in an album's grid, which the item grows out of when it's opened. */
export function ItemTile({
  item,
  library,
  session,
  album,
  size,
}: {
  item: Item;
  library: Library;
  session: string;
  album: number;
  size: number;
}) {
  const router = useRouter();
  const colors = useColors();
  const id = `${item.id}`;
  const track = useMemo(() => trackTile(id), [id]);
  // The viewer is drawing it, so the square is left empty.
  const showing = useIsShowing(id);
  const thumb = media(library, session, item, 'thumb');

  const open = async () => {
    if (!(await claimOpening(id))) return;
    router.push({
      pathname: '/[library]/view',
      params: { library: library.id, album, item: item.id },
    });
  };

  return (
    <Pressable
      ref={track}
      accessibilityRole="imagebutton"
      accessibilityLabel={item.video ? `${item.name}, video` : item.name}
      onPress={open}
      style={[
        styles.tile,
        { width: size, height: size, backgroundColor: colors.surface },
        showing && styles.showing,
      ]}
    >
      {item.thumb ? (
        <Image
          source={thumb}
          style={StyleSheet.absoluteFill}
          // It's in the item's shape.
          contentFit="cover"
          recyclingKey={id}
          // In memory, so that the viewer has it at once when it takes over.
          cachePolicy="memory-disk"
          transition={150}
          onLoad={({ source }) => {
            // Not one that was loading for the item this square showed before.
            if (source.url.endsWith(thumb.uri.slice(library.url.length))) {
              learnShape(library.id, item, source, false);
            }
          }}
        />
      ) : (
        <>
          <Icon
            name={item.video ? 'play' : 'picture'}
            size={28}
            color={colors.soft}
          />
          <Text numberOfLines={1} style={[styles.name, { color: colors.soft }]}>
            {item.name}
          </Text>
        </>
      )}
      {item.video && (
        <View style={styles.badge}>
          <Icon name="play" size={10} color="#fff" />
          <Text style={styles.badgeText}>{duration(item.duration_ms)}</Text>
        </View>
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  tile: {
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  showing: { opacity: 0 },
  name: { position: 'absolute', left: 8, right: 8, bottom: 6, fontSize: 12 },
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
});
