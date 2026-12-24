// Begrenzung pro Besucher. Freunde im selben WLAN teilen sich eine Adresse, deshalb großzügig.
import { isIPv6 } from 'node:net';

// Dem Header nur glauben, wenn die Verbindung wirklich vom eigenen Proxy kommt.
export function visitor(remote: string, realIp: unknown, proxy: string | undefined): string {
  const ip = proxy && remote === proxy && typeof realIp === 'string' && realIp ? realIp : remote;
  if (!isIPv6(ip) || ip.startsWith('::ffff:')) return ip;
  // IPv6: ein Anschluss hat ein ganzes /64, einzelne Adressen wären beliebig wechselbar.
  const [head, tail] = ip.split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const full = tail === undefined ? left : [...left, ...Array(8 - left.length - right.length).fill('0'), ...right];
  return full.slice(0, 4).map((x) => parseInt(x, 16).toString(16)).join(':');
}

export function limiter(max: number, windowMs: number) {
  const hits = new Map<string, { n: number; until: number }>();
  const current = (key: string, now: number) => {
    const h = hits.get(key);
    return h && h.until > now ? h : undefined;
  };
  return {
    full: (key: string, now = Date.now()) => (current(key, now)?.n ?? 0) >= max,
    hit(key: string, now = Date.now()) {
      const h = current(key, now);
      if (h) h.n++;
      else hits.set(key, { n: 1, until: now + windowMs });
    },
    sweep(now = Date.now()) {
      for (const [key, h] of hits) if (h.until <= now) hits.delete(key);
    },
  };
}
