/**
 * SSRF Protection & Safe Outbound Fetch Utility
 *
 * Blocks requests to private IP ranges, loopback, link-local, CGNAT, cloud metadata
 * endpoints (AWS/GCP/Azure), and internal hostnames — including across DNS resolution
 * and HTTP redirects.
 */

import dns from 'node:dns/promises';
import net from 'node:net';
import { withTimeout } from '../utils/resilience';

export class SsrfBlockedError extends Error {
  public readonly reason: string;

  constructor(message: string, reason: string) {
    super(message);
    this.name = 'SsrfBlockedError';
    this.reason = reason;
  }
}

export interface SafeUrlOptions {
  allowHttp?: boolean;
  skipDnsLookup?: boolean;
  allowedHosts?: readonly string[];
}

export interface SafeFetchOptions extends SafeUrlOptions {
  timeoutMs?: number;
  maxRedirects?: number;
}

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'ip6-localhost',
  'ip6-loopback',
  'metadata.google.internal',
  'metadata.goog',
  'metadata',
  'instance-data',
]);

const BLOCKED_HOSTNAME_SUFFIXES = [
  '.localhost',
  '.local',
  '.internal',
  '.home.arpa',
];

function ipv4ToInt(ip: string): number | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const octet = Number.parseInt(part, 10);
    if (octet < 0 || octet > 255) return null;
    value = (value << 8) | octet;
  }
  return value >>> 0;
}

function inIpv4Cidr(ipInt: number, network: string, prefixLen: number): boolean {
  const netInt = ipv4ToInt(network);
  if (netInt === null) return false;
  const mask = prefixLen === 0 ? 0 : (~0 << (32 - prefixLen)) >>> 0;
  return (ipInt & mask) === (netInt & mask);
}

/**
 * Determine whether an IPv4 or IPv6 address belongs to a private, loopback,
 * link-local, multicast, CGNAT, or cloud metadata range.
 */
export function isPrivateOrReservedIp(rawIp: string): boolean {
  const ip = rawIp.trim().toLowerCase().replace(/^\[|\]$/g, '');
  const version = net.isIP(ip);
  if (version === 4) {
    const ipInt = ipv4ToInt(ip);
    if (ipInt === null) return true;
    return (
      inIpv4Cidr(ipInt, '0.0.0.0', 8) ||       // "This" network / unspecified
      inIpv4Cidr(ipInt, '10.0.0.0', 8) ||      // RFC 1918 private
      inIpv4Cidr(ipInt, '100.64.0.0', 10) ||   // RFC 6598 CGNAT / Alibaba metadata
      inIpv4Cidr(ipInt, '127.0.0.0', 8) ||     // Loopback
      inIpv4Cidr(ipInt, '169.254.0.0', 16) ||  // Link-local & AWS/GCP/Azure IMDS (169.254.169.254)
      inIpv4Cidr(ipInt, '172.16.0.0', 12) ||   // RFC 1918 private
      inIpv4Cidr(ipInt, '192.0.0.0', 24) ||    // IETF protocol assignments
      inIpv4Cidr(ipInt, '192.0.2.0', 24) ||    // TEST-NET-1
      inIpv4Cidr(ipInt, '192.168.0.0', 16) ||  // RFC 1918 private
      inIpv4Cidr(ipInt, '198.18.0.0', 15) ||   // Benchmarking
      inIpv4Cidr(ipInt, '198.51.100.0', 24) || // TEST-NET-2
      inIpv4Cidr(ipInt, '203.0.113.0', 24) ||  // TEST-NET-3
      inIpv4Cidr(ipInt, '224.0.0.0', 4) ||     // Multicast
      inIpv4Cidr(ipInt, '240.0.0.0', 4)        // Reserved / broadcast
    );
  }

  if (version === 6) {
    // Strip zone index if present (e.g. fe80::1%eth0)
    const noZone = ip.split('%')[0] ?? ip;
    if (noZone === '::' || noZone === '::1' || noZone === '0:0:0:0:0:0:0:1' || noZone === '0:0:0:0:0:0:0:0') {
      return true;
    }

    // IPv4-mapped IPv6 addresses (e.g. ::ffff:127.0.0.1 or ::ffff:7f00:1)
    if (noZone.startsWith('::ffff:')) {
      const mapped = noZone.slice('::ffff:'.length);
      if (net.isIP(mapped) === 4) {
        return isPrivateOrReservedIp(mapped);
      }
      const hexParts = mapped.split(':');
      if (hexParts.length === 2) {
        const hi = Number.parseInt(hexParts[0] ?? '', 16);
        const lo = Number.parseInt(hexParts[1] ?? '', 16);
        if (Number.isFinite(hi) && Number.isFinite(lo)) {
          const reconstructed = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
          return isPrivateOrReservedIp(reconstructed);
        }
      }
      return true;
    }

    // Unique local (fc00::/7), link-local (fe80::/10), multicast (ff00::/8)
    const firstHextet = noZone.split(':')[0] ?? '';
    if (firstHextet) {
      const num = Number.parseInt(firstHextet, 16);
      if (Number.isFinite(num)) {
        if ((num & 0xfe00) === 0xfc00) return true; // fc00::/7 ULA
        if ((num & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
        if ((num & 0xff00) === 0xff00) return true; // ff00::/8 multicast
      }
    }

    return false;
  }

  return true;
}

/**
 * Validate an outbound URL synchronously (scheme, credentials, hostname, literal IP)
 * and optionally asynchronously via DNS lookup to defeat DNS rebinding.
 */
export async function assertSafeOutboundUrl(
  rawUrl: string,
  options: SafeUrlOptions = {}
): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new SsrfBlockedError('Invalid URL format', 'INVALID_URL');
  }

  const allowHttp = options.allowHttp ?? false;
  if (parsed.protocol !== 'https:' && !(allowHttp && parsed.protocol === 'http:')) {
    throw new SsrfBlockedError(
      `Disallowed URL protocol: ${parsed.protocol}`,
      'DISALLOWED_PROTOCOL'
    );
  }

  if (parsed.username || parsed.password) {
    throw new SsrfBlockedError('Credentials embedded in URL are not allowed', 'EMBEDDED_CREDENTIALS');
  }

  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!hostname) {
    throw new SsrfBlockedError('URL hostname is required', 'MISSING_HOSTNAME');
  }

  if (options.allowedHosts && options.allowedHosts.length > 0) {
    const allowed = options.allowedHosts.some(
      (h) => hostname === h.toLowerCase() || hostname.endsWith(`.${h.toLowerCase()}`)
    );
    if (!allowed) {
      throw new SsrfBlockedError(`Host "${hostname}" is not in the allowlist`, 'HOST_NOT_ALLOWED');
    }
  }

  if (
    BLOCKED_HOSTNAMES.has(hostname) ||
    BLOCKED_HOSTNAME_SUFFIXES.some((suffix) => hostname.endsWith(suffix))
  ) {
    throw new SsrfBlockedError(`Blocked internal hostname: ${hostname}`, 'INTERNAL_HOSTNAME');
  }

  // Literal IP check (covers IPv4, IPv6, and obfuscated integer/octal IPv4 normalized by WHATWG URL)
  if (net.isIP(hostname) !== 0) {
    if (isPrivateOrReservedIp(hostname)) {
      throw new SsrfBlockedError(`Blocked private/reserved IP address: ${hostname}`, 'PRIVATE_IP');
    }
    return parsed;
  }

  if (!options.skipDnsLookup) {
    try {
      const addresses = await dns.lookup(hostname, { all: true, verbatim: true });
      if (addresses.length === 0) {
        throw new SsrfBlockedError(`DNS resolution returned no addresses for ${hostname}`, 'DNS_EMPTY');
      }
      for (const entry of addresses) {
        if (isPrivateOrReservedIp(entry.address)) {
          throw new SsrfBlockedError(
            `Hostname "${hostname}" resolved to private/reserved IP`,
            'DNS_PRIVATE_IP'
          );
        }
      }
    } catch (error) {
      if (error instanceof SsrfBlockedError) {
        throw error;
      }
      throw new SsrfBlockedError(
        `DNS resolution failed for "${hostname}"`,
        'DNS_RESOLUTION_FAILED'
      );
    }
  }

  return parsed;
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

/**
 * Perform an SSRF-safe outbound HTTP request with bounded timeouts and
 * redirect target re-validation on every hop.
 */
export async function safeFetch(
  rawUrl: string,
  init: RequestInit = {},
  options: SafeFetchOptions = {}
): Promise<Response> {
  const timeoutMs = options.timeoutMs ?? 10_000;
  const maxRedirects = Math.max(0, options.maxRedirects ?? 3);

  let currentUrl = rawUrl;

  for (let hop = 0; hop <= maxRedirects; hop++) {
    const validatedUrl = await assertSafeOutboundUrl(currentUrl, options);

    const response = await withTimeout(
      (signal) =>
        fetch(validatedUrl.toString(), {
          ...init,
          redirect: 'manual',
          signal: init.signal ?? signal,
        }),
      timeoutMs,
      `safeFetch(${validatedUrl.hostname})`
    );

    if (REDIRECT_STATUSES.has(response.status)) {
      const location = response.headers.get('location');
      if (!location) {
        return response;
      }
      if (hop === maxRedirects) {
        throw new SsrfBlockedError(
          `Exceeded maximum redirect hops (${maxRedirects})`,
          'TOO_MANY_REDIRECTS'
        );
      }
      currentUrl = new URL(location, validatedUrl).toString();
      continue;
    }

    return response;
  }

  throw new SsrfBlockedError('Redirect handling failed', 'REDIRECT_ERROR');
}
