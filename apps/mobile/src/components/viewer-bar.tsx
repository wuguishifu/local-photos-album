import { GlassView, isLiquidGlassAvailable } from 'expo-glass-effect';
import type { ComponentProps } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import Animated from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import type { Item } from '@/lib/api';
import { takenAt } from '@/lib/format';

import { IconButton } from './ui';

const BUTTON = 44;
/** Its height, without the status bar. */
export const VIEWER_BAR = BUTTON + 8;

/** The viewer's header. Its own rather than the navigator's, so that it can fade with a drag. */
export function ViewerBar({
  item,
  shown,
  onBack,
  style,
}: {
  item: Item | undefined;
  /** Hidden, it lets touches through. */
  shown: boolean;
  onBack: () => void;
  style: ComponentProps<typeof Animated.View>['style'];
}) {
  const insets = useSafeAreaInsets();
  return (
    <Animated.View
      pointerEvents={shown ? 'box-none' : 'none'}
      style={[
        styles.bar,
        {
          paddingTop: insets.top + 4,
          paddingLeft: insets.left + 16,
          paddingRight: insets.right + 16,
        },
        style,
      ]}
    >
      <GlassView
        isInteractive
        colorScheme="dark"
        style={[styles.button, !isLiquidGlassAvailable() && styles.noGlass]}
      >
        <IconButton
          name="back"
          label="Back"
          size={20}
          color="#fff"
          onPress={onBack}
        />
      </GlassView>
      <View style={styles.caption} pointerEvents="none">
        <Text numberOfLines={1} style={[styles.text, styles.date]}>
          {item && takenAt(item)}
        </Text>
        <Text numberOfLines={1} style={[styles.text, styles.name]}>
          {item?.name}
        </Text>
      </View>
      <View style={styles.balance} pointerEvents="none" />
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  bar: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  button: {
    width: BUTTON,
    height: BUTTON,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
    borderRadius: BUTTON / 2,
  },
  noGlass: { backgroundColor: 'rgba(0, 0, 0, 0.45)' },
  caption: { flex: 1, alignItems: 'center' },
  // There's no bar behind it, and the photo can be white.
  text: {
    color: '#fff',
    textShadowColor: 'rgba(0, 0, 0, 0.6)',
    textShadowRadius: 4,
    textShadowOffset: { width: 0, height: 0 },
  },
  date: { fontSize: 16, fontWeight: '600' },
  name: { fontSize: 12 },
  // As wide as the button, so that the caption is centered.
  balance: { width: BUTTON },
});
