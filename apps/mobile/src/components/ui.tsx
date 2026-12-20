// The small parts that the screens share.

import { SymbolView, type SymbolViewProps } from 'expo-symbols';
import type { ReactNode, Ref } from 'react';
import {
  ActivityIndicator,
  type ColorValue,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  type TextInputInstance,
  type TextInputProps,
  View,
} from 'react-native';

import { useColors } from '@/lib/theme';

const ICONS = {
  add: { ios: 'plus', android: 'add' },
  back: { ios: 'chevron.left', android: 'arrow_back' },
  current: { ios: 'checkmark', android: 'check' },
  menu: { ios: 'sidebar.left', android: 'menu' },
  more: { ios: 'ellipsis', android: 'more_horiz' },
  muted: { ios: 'speaker.slash.fill', android: 'volume_off' },
  pause: { ios: 'pause.fill', android: 'pause' },
  picture: { ios: 'photo', android: 'image' },
  play: { ios: 'play.fill', android: 'play_arrow' },
  sound: { ios: 'speaker.wave.2.fill', android: 'volume_up' },
} as const satisfies Record<string, SymbolViewProps['name']>;

export function Icon({
  name,
  size = 22,
  color,
}: {
  name: keyof typeof ICONS;
  size?: number;
  color: ColorValue;
}) {
  return <SymbolView name={ICONS[name]} size={size} tintColor={color} />;
}

/** A button that's only an icon, so it needs a label for screen readers. */
export function IconButton({
  name,
  label,
  color,
  size,
  onPress,
}: {
  name: keyof typeof ICONS;
  label: string;
  color: ColorValue;
  size?: number;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      hitSlop={8}
      onPress={onPress}
      style={({ pressed }) => [styles.iconButton, pressed && styles.pressed]}
    >
      <Icon name={name} color={color} size={size} />
    </Pressable>
  );
}

export function Button({
  title,
  kind = 'primary',
  busy = false,
  onPress,
}: {
  title: string;
  kind?: 'primary' | 'plain' | 'danger';
  busy?: boolean;
  onPress: () => void;
}) {
  const colors = useColors();
  const primary = kind === 'primary';
  const color = {
    primary: colors.onAccent,
    plain: colors.text,
    danger: colors.error,
  }[kind];
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ busy, disabled: busy }}
      disabled={busy}
      onPress={onPress}
      style={({ pressed }) => [
        styles.button,
        primary
          ? { backgroundColor: colors.accent, borderColor: colors.accent }
          : { borderColor: colors.line },
        pressed && styles.pressed,
      ]}
    >
      {busy ? (
        <ActivityIndicator color={color} />
      ) : (
        <Text style={[styles.buttonText, { color }]}>{title}</Text>
      )}
    </Pressable>
  );
}

export function Field({
  label,
  hint,
  ref,
  ...props
}: TextInputProps & {
  label: string;
  hint?: string;
  ref?: Ref<TextInputInstance>;
}) {
  const colors = useColors();
  return (
    <View style={styles.field}>
      <Text style={[styles.label, { color: colors.soft }]}>{label}</Text>
      <TextInput
        ref={ref}
        accessibilityLabel={label}
        accessibilityHint={hint}
        placeholderTextColor={colors.soft}
        selectionColor={colors.accent}
        style={[styles.input, { borderColor: colors.line, color: colors.text }]}
        {...props}
      />
      {hint && (
        <Text style={[styles.label, { color: colors.soft }]}>{hint}</Text>
      )}
    </View>
  );
}

export function ErrorText({ children }: { children: string | null }) {
  const colors = useColors();
  if (!children) return null;
  return (
    <Text
      accessibilityRole="alert"
      style={[styles.error, { color: colors.error }]}
    >
      {children}
    </Text>
  );
}

/** Something to say in the middle of an otherwise empty screen. */
export function Message({
  title,
  text,
  children,
}: {
  title?: string;
  text: string;
  children?: ReactNode;
}) {
  const colors = useColors();
  return (
    <View style={styles.message}>
      {title && (
        <Text style={[styles.messageTitle, { color: colors.text }]}>
          {title}
        </Text>
      )}
      <Text style={[styles.messageText, { color: colors.soft }]}>{text}</Text>
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  pressed: { opacity: 0.6 },
  iconButton: {
    width: 36,
    height: 36,
    alignItems: 'center',
    justifyContent: 'center',
  },
  button: {
    minHeight: 48,
    paddingHorizontal: 20,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderRadius: 12,
  },
  buttonText: { fontSize: 17, fontWeight: '600' },
  field: { gap: 6 },
  label: { fontSize: 14, lineHeight: 19 },
  input: {
    height: 48,
    paddingHorizontal: 14,
    borderWidth: 1,
    borderRadius: 12,
    fontSize: 17,
  },
  error: { fontSize: 15, lineHeight: 21 },
  message: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 16,
    padding: 32,
  },
  messageTitle: { fontSize: 24, fontWeight: '700', textAlign: 'center' },
  messageText: {
    maxWidth: 340,
    fontSize: 16,
    lineHeight: 23,
    textAlign: 'center',
  },
});
