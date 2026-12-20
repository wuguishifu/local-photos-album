// The app's own connection to a tailnet, for libraries that are only reachable over Tailscale. It's
// off until someone signs in, and from then on it connects whenever the app opens.

import * as Tsnet from '@wuguishifu/expo-tsnet';
import Storage from 'expo-sqlite/kv-store';
import * as WebBrowser from 'expo-web-browser';
import { Platform } from 'react-native';

import { TailnetError } from './api';
import { queryClient } from './queries';

export { useTailnet } from '@wuguishifu/expo-tsnet';

const STORAGE_KEY = 'tailnet';
const TIMEOUT = 30_000;

/** iOS can only send requests through the app's own connection since 17. */
export const isTailnetSupported =
  Platform.OS !== 'ios' || parseInt(Platform.Version, 10) >= 17;

const start = () =>
  Tsnet.start({
    hostname: 'photo-albums',
    // For a self-hosted control server, such as Headscale. Set when the app is built.
    controlUrl: process.env.EXPO_PUBLIC_TAILNET_CONTROL_URL || undefined,
  });

let wasRunning = false;

/** Call once, before anything is loaded. */
export function resumeTailnet() {
  if (!isTailnetSupported) return;
  Tsnet.addStatusListener(({ state }) => {
    const running = state === 'running';
    if (running && !wasRunning) {
      Storage.setItemSync(STORAGE_KEY, 'on');
      // What couldn't be reached a moment ago may be now.
      queryClient.refetchQueries({
        predicate: ({ state }) => state.error instanceof TailnetError,
      });
    }
    wasRunning = running;
  });
  if (Storage.getItemSync(STORAGE_KEY)) {
    // The status has the reason too, for the settings.
    start().catch((error) => console.warn("Couldn't start Tailscale", error));
  }
}

/** Opens Tailscale's sign-in page, and closes it again once that's done. */
export async function signInToTailnet() {
  await start();
  const { authUrl } = await settled();
  // Already signed in, so it only had to connect.
  if (!authUrl) return;
  const subscription = Tsnet.addStatusListener(({ authUrl }) => {
    // Only iOS can close it. On Android it's a tab of the browser.
    if (!authUrl && Platform.OS === 'ios') WebBrowser.dismissBrowser();
  });
  try {
    await WebBrowser.openBrowserAsync(authUrl);
  } finally {
    subscription.remove();
  }
}

/** Waits until it's clear whether someone has to sign in. */
function settled() {
  return new Promise<Tsnet.TailnetStatus>((resolve, reject) => {
    const check = (status: Tsnet.TailnetStatus) => {
      if (status.error) finish(() => reject(new Error(status.error)));
      else if (status.authUrl || !WAITING.has(status.state)) {
        finish(() => resolve(status));
      }
    };
    const finish = (done: () => void) => {
      clearTimeout(timer);
      subscription.remove();
      done();
    };
    const timer = setTimeout(
      () => finish(() => reject(new Error("Can't reach Tailscale."))),
      TIMEOUT,
    );
    const subscription = Tsnet.addStatusListener(check);
    check(Tsnet.getStatus());
  });
}

const WAITING = new Set<Tsnet.TailnetState>(['starting', 'needsLogin']);

export async function signOutOfTailnet() {
  await Tsnet.logout();
  Storage.removeItemSync(STORAGE_KEY);
  // Signing out leaves it running, waiting for someone to sign in again.
  await Tsnet.stop();
}
