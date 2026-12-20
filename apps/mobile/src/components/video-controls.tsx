// The viewer's controls for a video. They're the app's own rather than the player's, so that they show
// and hide along with the header, and they're over the pages rather than on one, so that scrubbing
// doesn't swipe to the next item.

import { useEvent, useEventListener } from 'expo';
import { GlassView, isLiquidGlassAvailable } from 'expo-glass-effect';
import type { VideoPlayer } from 'expo-video';
import {
  type ComponentProps,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { GestureDetector, usePanGesture } from 'react-native-gesture-handler';
import Animated from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { clock } from '@/lib/format';

import { IconButton } from './ui';

/** How long they stay while it plays, untouched. */
const HIDE_AFTER_MS = 3000;
const PLAY_BUTTON = 64;
const BUTTON = 44;
/** How much of the scrubber can be touched, above and below its line. */
const TRACK_SLOP = 16;

export function VideoControls({
  player,
  shown,
  onHide,
  style,
}: {
  player: VideoPlayer;
  /** Hidden, they let touches through. */
  shown: boolean;
  /** They should go, because they've been left alone while it plays. */
  onHide: () => void;
  style: ComponentProps<typeof Animated.View>['style'];
}) {
  const insets = useSafeAreaInsets();
  const { isPlaying } = useEvent(player, 'playingChange', {
    isPlaying: player.playing,
  });
  const { muted } = useEvent(player, 'mutedChange', { muted: player.muted });
  const { currentTime } = useEvent(player, 'timeUpdate', {
    currentTime: player.currentTime,
    currentLiveTimestamp: null,
    currentOffsetFromLive: null,
    bufferedPosition: player.bufferedPosition,
  });
  // Swiping from one video to the next gives these the next one's player, whose length is only
  // known once it's loaded.
  const [loaded, setLoaded] = useState({ player, duration: player.duration });
  useEventListener(player, 'sourceLoad', ({ duration }) =>
    setLoaded({ player, duration }),
  );
  const duration = loaded.player === player ? loaded.duration : player.duration;
  useEffect(() => {
    player.timeUpdateEventInterval = 0.25;
  }, [player]);

  /** Where it's been scrubbed to, while it is. */
  const [scrubbed, setScrubbed] = useState<number>();
  /** Whether it was playing when scrubbing started, to carry on after. */
  const resume = useRef(false);
  /** Counts up whenever they're used, which keeps them a while longer. */
  const [used, setUsed] = useState(0);
  const touched = () => setUsed((used) => used + 1);

  const scrubbing = scrubbed !== undefined;
  useEffect(() => {
    if (!shown || !isPlaying || scrubbing) return;
    const timer = setTimeout(onHide, HIDE_AFTER_MS);
    return () => clearTimeout(timer);
  }, [shown, isPlaying, scrubbing, used, onHide]);

  const [trackWidth, setTrackWidth] = useState(1);
  const seekTo = (x: number) => {
    const time = Math.min(Math.max(x / trackWidth, 0), 1) * duration;
    setScrubbed(time);
    player.currentTime = time;
  };
  const scrub = usePanGesture({
    // A touch seeks at once, and a drag goes on from there.
    minDistance: 0,
    runOnJS: true,
    onActivate: ({ x }) => {
      resume.current = player.playing;
      player.pause();
      seekTo(x);
    },
    onUpdate: ({ x }) => seekTo(x),
    onFinalize: () => {
      setScrubbed(undefined);
      if (resume.current) player.play();
      resume.current = false;
      touched();
    },
  });

  const playOrPause = () => {
    touched();
    if (player.playing) return player.pause();
    // At the end, playing starts it again.
    if (duration && player.currentTime >= duration - 0.1) {
      player.currentTime = 0;
    }
    player.play();
  };

  const position = scrubbed ?? currentTime;
  const progress = duration ? Math.min(position / duration, 1) : 0;
  return (
    <Animated.View
      pointerEvents={shown ? 'box-none' : 'none'}
      style={[StyleSheet.absoluteFill, style]}
    >
      <View style={styles.middle} pointerEvents="box-none">
        <Glass size={PLAY_BUTTON}>
          <IconButton
            name={isPlaying ? 'pause' : 'play'}
            label={isPlaying ? 'Pause' : 'Play'}
            size={26}
            color="#fff"
            onPress={playOrPause}
          />
        </Glass>
      </View>
      <View
        pointerEvents="box-none"
        style={[
          styles.bottom,
          {
            paddingBottom: insets.bottom + 8,
            paddingLeft: insets.left + 16,
            paddingRight: insets.right + 16,
          },
        ]}
      >
        <Text style={styles.time}>{clock(position)}</Text>
        <GestureDetector gesture={scrub}>
          <View
            accessibilityRole="adjustable"
            accessibilityLabel="Position"
            accessibilityValue={{ text: clock(position) }}
            style={styles.track}
            onLayout={({ nativeEvent }) =>
              setTrackWidth(nativeEvent.layout.width || 1)
            }
          >
            <View style={styles.line}>
              <View style={[styles.played, { width: `${progress * 100}%` }]} />
            </View>
            <View
              style={[
                styles.knob,
                scrubbing && styles.knobHeld,
                { left: `${progress * 100}%` },
              ]}
            />
          </View>
        </GestureDetector>
        <Text style={styles.time}>
          −{clock(Math.max(duration - position, 0))}
        </Text>
        <Glass size={BUTTON}>
          <IconButton
            name={muted ? 'muted' : 'sound'}
            label={muted ? 'Unmute' : 'Mute'}
            size={18}
            color="#fff"
            onPress={() => {
              touched();
              player.muted = !player.muted;
            }}
          />
        </Glass>
      </View>
    </Animated.View>
  );
}

/** A round button's background, like the header's. */
function Glass({ size, children }: { size: number; children: ReactNode }) {
  return (
    <GlassView
      isInteractive
      colorScheme="dark"
      style={[
        styles.glass,
        { width: size, height: size, borderRadius: size / 2 },
        !isLiquidGlassAvailable() && styles.noGlass,
      ]}
    >
      {children}
    </GlassView>
  );
}

const KNOB = 12;

// There's nothing behind them, and the video can be white.
const shadow = {
  textShadowColor: 'rgba(0, 0, 0, 0.6)',
  textShadowRadius: 4,
  textShadowOffset: { width: 0, height: 0 },
};

const styles = StyleSheet.create({
  middle: {
    ...StyleSheet.absoluteFill,
    alignItems: 'center',
    justifyContent: 'center',
  },
  bottom: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  glass: {
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  noGlass: { backgroundColor: 'rgba(0, 0, 0, 0.45)' },
  time: {
    minWidth: 40,
    color: '#fff',
    fontSize: 13,
    fontVariant: ['tabular-nums'],
    textAlign: 'center',
    ...shadow,
  },
  track: {
    flex: 1,
    justifyContent: 'center',
    paddingVertical: TRACK_SLOP,
  },
  line: {
    height: 4,
    borderRadius: 2,
    overflow: 'hidden',
    backgroundColor: 'rgba(255, 255, 255, 0.35)',
  },
  played: { height: '100%', backgroundColor: '#fff' },
  knob: {
    position: 'absolute',
    width: KNOB,
    height: KNOB,
    marginLeft: -KNOB / 2,
    borderRadius: KNOB / 2,
    backgroundColor: '#fff',
  },
  knobHeld: { transform: [{ scale: 1.5 }] },
});
