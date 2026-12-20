import { Stack, useRouter } from 'expo-router';

import { AlbumView } from '@/components/album-view';
import { useOpenDrawer } from '@/components/drawer';
import { Button, IconButton, Message } from '@/components/ui';
import { useCurrentLibrary } from '@/lib/libraries';
import { useColors } from '@/lib/theme';

/** The current library, whichever that is. */
export default function Home() {
  const router = useRouter();
  const colors = useColors();
  const openDrawer = useOpenDrawer();
  const library = useCurrentLibrary();

  if (!library) {
    return (
      <>
        <Stack.Screen options={{ title: '', headerLeft: undefined }} />
        <Message
          title="Add your first library"
          text="You need its address, and the username and password its owner gave you."
        >
          <Button title="Add library" onPress={() => router.push('/add')} />
          <Button
            kind="plain"
            title="Settings"
            onPress={() => router.push('/settings')}
          />
        </Message>
      </>
    );
  }
  return (
    <>
      <Stack.Screen
        options={{
          title: library.name,
          headerLeft: () => (
            <IconButton
              name="menu"
              label="Libraries"
              color={colors.text}
              onPress={openDrawer}
            />
          ),
        }}
      />
      {/* Nothing carries over from one library to the next, such as how far it was scrolled. */}
      <AlbumView key={library.id} library={library} albumId={null} />
    </>
  );
}
