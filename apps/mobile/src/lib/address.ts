/** Where to look for a server, given what was typed. Best first. */
export function candidates(typed: string): URL[] {
  const address = typed.trim();
  const schemes = /^https?:\/\//i.test(address)
    ? ['']
    : ['https://', 'http://'];
  return schemes.flatMap((scheme) => {
    try {
      const url = new URL(scheme + address);
      return url.hostname ? [url] : [];
    } catch {
      return [];
    }
  });
}

/**
 * Whether the server that was found, after any redirects, is one to send a password to. Over plain
 * HTTP, that's only if it was asked for, or if nothing was and the host is private.
 */
export function isSafe(found: URL, typed: string): boolean {
  if (found.protocol === 'https:') return true;
  const scheme = typed
    .trim()
    .match(/^https?:\/\//i)?.[0]
    .toLowerCase();
  return scheme ? scheme === 'http://' : isPrivate(found.hostname);
}

/** Whether a host is on a home network or a VPN, where plain HTTP is normal. */
export function isPrivate(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (host.includes(':')) return /^(::1$|f[cd]|fe[89ab])/.test(host);
  const ip = host.match(/^(\d+)\.(\d+)\.\d+\.\d+$/);
  if (ip) {
    const [a, b] = [Number(ip[1]), Number(ip[2])];
    return (
      a === 10 ||
      a === 127 ||
      (a === 192 && b === 168) ||
      (a === 172 && b >= 16 && b < 32) ||
      (a === 169 && b === 254) ||
      // Tailscale
      (a === 100 && b >= 64 && b < 128)
    );
  }
  return (
    !host.includes('.') ||
    /\.(local|lan|internal|home\.arpa|ts\.net)$/.test(host)
  );
}

/**
 * Whether a host can only be on a tailnet: a Tailscale IP or a MagicDNS name. Names without dots are
 * looked up there too.
 */
export function isOnTailnet(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (host.includes(':')) return host.startsWith('fd7a:115c:a1e0:');
  const ip = host.match(/^100\.(\d+)\.\d+\.\d+$/);
  if (ip) return Number(ip[1]) >= 64 && Number(ip[1]) < 128;
  if (host === 'localhost') return false;
  return !host.includes('.') || host.endsWith('.ts.net');
}

/**
 * The session in a `Set-Cookie` header, as `name=token`. The name is different for every server.
 * A proxy can add cookies of its own, and they all arrive as one string.
 */
export function sessionCookie(header: string | null): string | null {
  return header?.match(/\bphotos_[0-9a-f]+=[^;,\s]+/)?.[0] ?? null;
}

/** The title of the server's web page, which is what its owner calls the library. */
export function pageTitle(html: string): string | null {
  const title = html.match(/<title>([^<]*)<\/title>/)?.[1].trim();
  if (!title) return null;
  return title
    .replaceAll('&lt;', '<')
    .replaceAll('&quot;', '"')
    .replaceAll('&amp;', '&');
}
