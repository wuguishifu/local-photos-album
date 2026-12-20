import { useMutation } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { Text, type TextInputInstance } from 'react-native';

import { signIn } from '@/lib/api';
import { type Library, startSession } from '@/lib/libraries';
import { useColors } from '@/lib/theme';

import { FormError } from './errors';
import { Form } from './form';
import { Button, Field } from './ui';

/** What a library shows when its session has ended. */
export function SignIn({ library }: { library: Library }) {
  const colors = useColors();
  const [username, setUsername] = useState(library.username);
  const [password, setPassword] = useState('');
  const passwordField = useRef<TextInputInstance>(null);
  const { mutate, isPending, error } = useMutation({
    mutationFn: async () => {
      const name = username.trim();
      const session = await signIn(library.url, name, password);
      startSession(library.id, name, session);
    },
  });
  const submit = () => {
    if (!isPending) mutate();
  };

  return (
    <Form>
      <Text style={{ color: colors.soft, fontSize: 16, lineHeight: 23 }}>
        You’re signed out of {library.name}. Sign in to see its albums.
      </Text>
      <Field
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
      <Button title="Sign in" busy={isPending} onPress={submit} />
    </Form>
  );
}
