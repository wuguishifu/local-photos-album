import { useRouter } from 'expo-router';

import { TailnetError } from '@/lib/api';
import { useTailnet } from '@/lib/tailnet';

import { Button, ErrorText } from './ui';

/** Why a form couldn't be sent. */
export function FormError({ error }: { error: Error | null }) {
  const connected = useTailnet().state === 'running';
  // It's been solved since.
  if (!error || (connected && error instanceof TailnetError)) return null;
  return (
    <>
      <ErrorText>{error.message}</ErrorText>
      <TailnetHelp error={error} />
    </>
  );
}

/** The way to the settings, if that's where an error can be solved. */
export function TailnetHelp({ error }: { error: Error | null }) {
  const router = useRouter();
  if (!(error instanceof TailnetError)) return null;
  return (
    <Button
      kind="plain"
      title="Open settings"
      onPress={() => router.push('/settings')}
    />
  );
}
