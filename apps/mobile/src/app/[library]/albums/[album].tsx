import { Stack, useLocalSearchParams } from 'expo-router';

import { AlbumView } from '@/components/album-view';
import { Message } from '@/components/ui';
import { useLibrary } from '@/lib/libraries';

export default function AlbumScreen() {
  const params = useLocalSearchParams<{
    library: string;
    album: string;
    name?: string;
  }>();
  const library = useLibrary(params.library);
  return (
    <>
      <Stack.Screen options={{ title: params.name ?? '' }} />
      {library ? (
        <AlbumView library={library} albumId={Number(params.album)} />
      ) : (
        <Message text="This library isn’t here anymore." />
      )}
    </>
  );
}
