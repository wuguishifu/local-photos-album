import { useMutation } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import { useRef, useState } from 'react';
import type { TextInputInstance } from 'react-native';

import { FormError } from '@/components/errors';
import { Form } from '@/components/form';
import { Button, Field } from '@/components/ui';
import { findServer, signIn } from '@/lib/api';
import { addLibrary, getLibraries } from '@/lib/libraries';

export default function AddLibrary() {
  const router = useRouter();
  const [address, setAddress] = useState('');
  const [name, setName] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const nameField = useRef<TextInputInstance>(null);
  const usernameField = useRef<TextInputInstance>(null);
  const passwordField = useRef<TextInputInstance>(null);

  const { mutate, isPending, error } = useMutation({
    mutationFn: async () => {
      const user = username.trim();
      const { url, title } = await findServer(address);
      const same = getLibraries().find(
        (library) => library.url === url && library.username === user,
      );
      if (same) throw new Error(`You already have this one, as ${same.name}.`);
      const session = await signIn(url, user, password);
      const host = new URL(url).host;
      addLibrary(
        { name: name.trim() || title || host, url, username: user },
        session,
      );
    },
    onSuccess: () => router.back(),
  });
  const submit = () => {
    if (!isPending) mutate();
  };

  return (
    <Form>
      <Field
        label="Address"
        value={address}
        onChangeText={setAddress}
        placeholder="photos.example.com"
        autoCapitalize="none"
        autoCorrect={false}
        keyboardType="url"
        textContentType="URL"
        returnKeyType="next"
        submitBehavior="submit"
        onSubmitEditing={() => nameField.current?.focus()}
      />
      <Field
        ref={nameField}
        label="Name"
        hint="Only you see this. Leave it empty to use the library’s own name."
        value={name}
        onChangeText={setName}
        placeholder="Family photos"
        returnKeyType="next"
        submitBehavior="submit"
        onSubmitEditing={() => usernameField.current?.focus()}
      />
      <Field
        ref={usernameField}
        label="Username"
        value={username}
        onChangeText={setUsername}
        autoCapitalize="none"
        autoCorrect={false}
        textContentType="username"
        autoComplete="username"
        returnKeyType="next"
        submitBehavior="submit"
        onSubmitEditing={() => passwordField.current?.focus()}
      />
      <Field
        ref={passwordField}
        label="Password"
        value={password}
        onChangeText={setPassword}
        secureTextEntry
        textContentType="password"
        autoComplete="current-password"
        returnKeyType="go"
        onSubmitEditing={submit}
      />
      <FormError error={error} />
      <Button title="Add library" busy={isPending} onPress={submit} />
    </Form>
  );
}
