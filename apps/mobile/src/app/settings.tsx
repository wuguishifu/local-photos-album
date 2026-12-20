import { useMutation } from '@tanstack/react-query';
import { StyleSheet, Text, View } from 'react-native';

import { Form } from '@/components/form';
import { Button, ErrorText } from '@/components/ui';
import {
  isTailnetSupported,
  signInToTailnet,
  signOutOfTailnet,
  useTailnet,
} from '@/lib/tailnet';
import { useColors } from '@/lib/theme';

export default function Settings() {
  const colors = useColors();
  return (
    <Form>
      <View style={styles.intro}>
        <Text
          accessibilityRole="header"
          style={[styles.title, { color: colors.text }]}
        >
          Tailscale
        </Text>
        <Text style={[styles.text, { color: colors.soft }]}>
          Sign in to open libraries that are on your tailnet. This app joins it
          as a device of its own, so you don’t need the Tailscale app.
        </Text>
      </View>
      {isTailnetSupported ? (
        <Tailnet />
      ) : (
        <Text style={[styles.text, { color: colors.text }]}>
          This needs iOS 17 or later.
        </Text>
      )}
    </Form>
  );
}

function Tailnet() {
  const { state, self, error } = useTailnet();
  const signIn = useMutation({ mutationFn: signInToTailnet });
  const signOut = useMutation({ mutationFn: signOutOfTailnet });
  const failure = signOut.error ?? signIn.error;

  if (signIn.isPending || state === 'stopped' || state === 'needsLogin') {
    return (
      <>
        <ErrorText>{failure?.message ?? error ?? null}</ErrorText>
        <Button
          title="Sign in to Tailscale"
          busy={signIn.isPending}
          onPress={() => {
            signOut.reset();
            signIn.mutate();
          }}
        />
      </>
    );
  }
  return (
    <>
      {state === 'running' ? (
        <Status title="Connected" detail={self?.dnsName || self?.ips[0]} />
      ) : state === 'needsMachineAuth' ? (
        <Status
          title="Waiting for approval"
          detail="An admin of your tailnet has to approve this device."
        />
      ) : (
        <Status title="Connecting…" />
      )}
      <ErrorText>{failure?.message ?? error ?? null}</ErrorText>
      <Button
        kind="plain"
        title="Sign out of Tailscale"
        busy={signOut.isPending}
        onPress={() => signOut.mutate()}
      />
    </>
  );
}

function Status({ title, detail }: { title: string; detail?: string }) {
  const colors = useColors();
  return (
    <View
      accessible
      accessibilityLiveRegion="polite"
      style={[styles.status, { backgroundColor: colors.surface }]}
    >
      <Text style={[styles.statusTitle, { color: colors.text }]}>{title}</Text>
      {detail && (
        <Text style={[styles.detail, { color: colors.soft }]}>{detail}</Text>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  intro: { gap: 6 },
  title: { fontSize: 20, fontWeight: '700' },
  text: { fontSize: 16, lineHeight: 23 },
  status: { gap: 2, padding: 16, borderRadius: 12 },
  statusTitle: { fontSize: 17, fontWeight: '600' },
  detail: { fontSize: 14, lineHeight: 20 },
});
