// The app's own connection to a tailnet, for libraries that are only reachable over Tailscale. It's
// off until someone signs in, and from then on it connects whenever the app opens.

import * as Tsnet from '@wuguishifu/expo-tsnet';
import Storage from 'expo-sqlite/kv-store';
import * as WebBrowser from 'expo-web-browser';
import { Platform } from 'react-native';

export { useTailnet } from '@wuguishifu/expo-tsnet';

const STORAGE_KEY = 'tailnet';
const TIMEOUT = 30_000;
/** How long a request that failed as the app opened waits for the tailnet to connect. */
const CONNECT_WAIT = 10_000;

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
/** Whether it's being started as the app opens, and still says it's stopped. */
let resuming = false;

/** Call once, before anything is loaded. `onConnect` runs whenever it connects. */
export function resumeTailnet(onConnect: () => void) {
  if (!isTailnetSupported) return;
  Tsnet.addStatusListener(({ state }) => {
    if (state !== 'stopped') resuming = false;
    const running = state === 'running';
    if (running && !wasRunning) {
      Storage.setItemSync(STORAGE_KEY, 'on');
      onConnect();
    }
    wasRunning = running;
  });
  if (Storage.getItemSync(STORAGE_KEY)) {
    resuming = true;
    start().catch((error) => {
      resuming = false;
      // The status has the reason too, for the settings.
      console.warn("Couldn't start Tailscale", error);
    });
  }
}

/**
 * Waits for the tailnet if it's on its way. It is for a moment after the app opens, and requests to
 * it until then fail at once instead of waiting. True once it's connected, and false if it isn't
 * coming or doesn't come in time.
 */
export function untilTailnetConnects(): Promise<boolean> {
  if (!isTailnetSupported) return Promise.resolve(false);
  return new Promise((resolve) => {
    const check = ({ state, error }: Tsnet.TailnetStatus) => {
      const coming = state === 'starting' || (state === 'stopped' && resuming);
      if (state === 'running') finish(true);
      else if (error || !coming) finish(false);
    };
    const finish = (connected: boolean) => {
      clearTimeout(timer);
      subscription.remove();
      resolve(connected);
    };
    const timer = setTimeout(() => finish(false), CONNECT_WAIT);
    const subscription = Tsnet.addStatusListener(check);
    check(Tsnet.getStatus());
  });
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
