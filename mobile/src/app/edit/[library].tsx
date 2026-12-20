import { Image } from 'expo-image';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useState } from 'react';
import { Alert, StyleSheet, Text } from 'react-native';

import { Form } from '@/components/form';
import { Button, Field } from '@/components/ui';
import { signOut } from '@/lib/api';
import {
  type Library,
  removeLibrary,
  renameLibrary,
  useLibrary,
  useSession,
} from '@/lib/libraries';
import { queryClient } from '@/lib/queries';
import { useColors } from '@/lib/theme';

export default function EditLibrary() {
  const params = useLocalSearchParams<{ library: string }>();
  const library = useLibrary(params.library);
  // Gone for a moment while the screen closes, after it's removed.
  return library ? <Edit library={library} /> : null;
}

function Edit({ library }: { library: Library }) {
  const router = useRouter();
  const colors = useColors();
  const signedIn = !!useSession(library.id);
  const [name, setName] = useState(library.name);

  const save = () => {
    renameLibrary(library.id, name.trim() || library.name);
    router.back();
  };
  /** Signs out, and drops everything of the library's that was kept to show it faster. */
  const leave = () => {
    signOut(library);
    queryClient.removeQueries({ queryKey: [library.id] });
    // There's one image cache, so the other libraries load theirs again.
    Image.clearMemoryCache();
    Image.clearDiskCache();
  };
  const remove = () =>
    Alert.alert(
      `Remove ${library.name}?`,
      'This only removes it from the app. Its photos stay where they are.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Remove',
          style: 'destructive',
          onPress: () => {
            leave();
            removeLibrary(library.id);
            router.back();
          },
        },
      ],
    );

  return (
    <Form>
      <Field
        label="Name"
        value={name}
        onChangeText={setName}
        returnKeyType="done"
        onSubmitEditing={save}
      />
      <Text style={[styles.server, { color: colors.soft }]}>
        {library.username} on {library.url}
      </Text>
      <Button title="Save" onPress={save} />
      {signedIn && (
        <Button
          kind="plain"
          title="Sign out"
          onPress={() => {
            leave();
            router.back();
          }}
        />
      )}
      <Button kind="danger" title="Remove library" onPress={remove} />
    </Form>
  );
}

const styles = StyleSheet.create({
  server: { fontSize: 14, lineHeight: 20 },
});
