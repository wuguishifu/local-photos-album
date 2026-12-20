import { QueryClientProvider } from '@tanstack/react-query';
import {
  DarkTheme,
  DefaultTheme,
  Stack,
  ThemeProvider,
  usePathname,
} from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { useColorScheme } from 'react-native';
import { Drawer } from 'react-native-drawer-layout';
import { GestureHandlerRootView } from 'react-native-gesture-handler';

import { DrawerContent, OpenDrawerProvider } from '@/components/drawer';
import { useCurrentLibrary } from '@/lib/libraries';
import { queryClient, refetchUnreachable } from '@/lib/queries';
import { resumeTailnet } from '@/lib/tailnet';
import { useColors } from '@/lib/theme';
import { ZoomProvider } from '@/zoom/transition';

resumeTailnet(refetchUnreachable);

export default function Layout() {
  const colors = useColors();
  const theme = useColorScheme() === 'dark' ? DarkTheme : DefaultTheme;
  const [open, setOpen] = useState(false);
  const openDrawer = useCallback(() => setOpen(true), []);
  const library = useCurrentLibrary();
  // Whether it was switched to, added or removed, there's another one to look at now.
  useEffect(() => setOpen(false), [library?.id]);
  // Anywhere deeper, a swipe from the edge goes back.
  const atTop = usePathname() === '/';

  return (
    <GestureHandlerRootView>
      <QueryClientProvider client={queryClient}>
        <ThemeProvider
          value={{
            ...theme,
            colors: {
              ...theme.colors,
              primary: colors.accent,
              background: colors.page,
              card: colors.page,
              text: colors.text,
              border: colors.line,
            },
          }}
        >
          <Drawer
            open={open}
            onOpen={() => setOpen(true)}
            onClose={() => setOpen(false)}
            swipeEnabled={atTop && !!library}
            drawerStyle={{ width: 320, backgroundColor: colors.page }}
            renderDrawerContent={() => (
              <DrawerContent close={() => setOpen(false)} />
            )}
          >
            <OpenDrawerProvider value={openDrawer}>
              <ZoomProvider>
                <Stack
                  screenOptions={{ headerBackButtonDisplayMode: 'minimal' }}
                >
                  <Stack.Screen name="index" />
                  <Stack.Screen name="[library]/albums/[album]" />
                  <Stack.Screen
                    name="[library]/view"
                    options={{
                      // It opens and closes itself, over the album.
                      presentation: 'transparentModal',
                      animation: 'none',
                      headerShown: false,
                      gestureEnabled: false,
                      contentStyle: { backgroundColor: 'transparent' },
                    }}
                  />
                  <Stack.Screen
                    name="add"
                    options={{ title: 'Add library', presentation: 'modal' }}
                  />
                  <Stack.Screen
                    name="edit/[library]"
                    options={{ title: 'Edit library', presentation: 'modal' }}
                  />
                  <Stack.Screen
                    name="settings"
                    options={{ title: 'Settings', presentation: 'modal' }}
                  />
                </Stack>
              </ZoomProvider>
            </OpenDrawerProvider>
          </Drawer>
        </ThemeProvider>
      </QueryClientProvider>
    </GestureHandlerRootView>
  );
}
