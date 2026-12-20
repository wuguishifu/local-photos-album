// The sidebar: every library, to switch between them, and a way to add more.

import { useRouter } from 'expo-router';
import { createContext, use } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import {
  type Library,
  selectLibrary,
  useCurrentLibrary,
  useLibraries,
  useSession,
} from '@/lib/libraries';
import { useColors } from '@/lib/theme';

import { Button, Icon, IconButton } from './ui';

const OpenDrawer = createContext(() => {});
export const OpenDrawerProvider = OpenDrawer.Provider;
export const useOpenDrawer = () => use(OpenDrawer);

export function DrawerContent({ close }: { close: () => void }) {
  const router = useRouter();
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const libraries = useLibraries();
  const current = useCurrentLibrary();

  return (
    <View
      style={[
        styles.drawer,
        {
          paddingTop: insets.top + 12,
          paddingBottom: insets.bottom + 12,
          paddingLeft: insets.left,
        },
      ]}
    >
      <Text
        accessibilityRole="header"
        style={[styles.title, { color: colors.text }]}
      >
        Libraries
      </Text>
      <ScrollView contentContainerStyle={styles.list}>
        {libraries.map((library) => (
          <LibraryRow
            key={library.id}
            library={library}
            current={library.id === current?.id}
            onSelect={() => {
              selectLibrary(library.id);
              close();
            }}
            onEdit={() =>
              router.push({
                pathname: '/edit/[library]',
                params: { library: library.id },
              })
            }
          />
        ))}
      </ScrollView>
      <View style={styles.footer}>
        <Button
          kind="plain"
          title="Add library"
          onPress={() => router.push('/add')}
        />
        <Button
          kind="plain"
          title="Settings"
          onPress={() => router.push('/settings')}
        />
      </View>
    </View>
  );
}

function LibraryRow({
  library,
  current,
  onSelect,
  onEdit,
}: {
  library: Library;
  current: boolean;
  onSelect: () => void;
  onEdit: () => void;
}) {
  const colors = useColors();
  const signedIn = !!useSession(library.id);
  const host = library.url.replace(/^https?:\/\//, '');
  return (
    <View style={[styles.row, current && { backgroundColor: colors.surface }]}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ selected: current }}
        onPress={onSelect}
        onLongPress={onEdit}
        style={({ pressed }) => [styles.rowMain, pressed && styles.pressed]}
      >
        <View style={styles.check}>
          {current && <Icon name="current" size={16} color={colors.accent} />}
        </View>
        <View style={styles.rowText}>
          <Text numberOfLines={1} style={[styles.name, { color: colors.text }]}>
            {library.name}
          </Text>
          <Text
            numberOfLines={1}
            style={[styles.detail, { color: colors.soft }]}
          >
            {signedIn ? `${library.username} · ${host}` : 'Signed out'}
          </Text>
        </View>
      </Pressable>
      <IconButton
        name="more"
        label={`Edit ${library.name}`}
        color={colors.soft}
        onPress={onEdit}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  drawer: { flex: 1 },
  title: {
    paddingHorizontal: 24,
    paddingBottom: 12,
    fontSize: 28,
    fontWeight: '700',
  },
  list: { gap: 4, paddingHorizontal: 12 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingRight: 8,
    borderRadius: 12,
  },
  rowMain: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    minHeight: 60,
    paddingLeft: 12,
  },
  pressed: { opacity: 0.6 },
  check: { width: 18 },
  rowText: { flex: 1 },
  name: { fontSize: 17, fontWeight: '600' },
  detail: { marginTop: 2, fontSize: 13 },
  footer: { gap: 8, paddingHorizontal: 16, paddingTop: 12 },
});
