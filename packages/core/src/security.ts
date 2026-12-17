/**
 * Shared SSRF Guards, Safe Fetcher & Template Escaping Utilities (security.ts)
 *
 * Pure Web-Standard TypeScript (zero Node built-ins) so it runs identically in
 * Cloudflare Workers, Edge runtimes, MCP server, CLI, Studio, and Chrome Extension.
 */

export function stripXmlControlChars(input: string): string {
  // Remove XML 1.0 illegal control characters while preserving tab/LF/CR
  return input.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '');
}

export function escapeHtmlText(input: string): string {
  return stripXmlControlChars(input)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function escapeScriptJson(jsonStr: string): string {
  return jsonStr
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

export function escapePhpSingleQuoted(input: string): string {
  return input.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

const VALID_HEX_COLOR_REGEX = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;

export function isValidHexColor(color: string): boolean {
  return VALID_HEX_COLOR_REGEX.test(color.trim());
}

function isPrivateOrReservedIpv4Octets(octets: number[]): boolean {
  if (octets.length !== 4) return true;
  const [a = 0, b = 0, c = 0] = octets;
  if (a === 0 || a === 10 || a === 127) return true; // "this", RFC1918, loopback
  if (a === 169 && b === 254) return true; // link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // RFC1918
  if (a === 192 && b === 168) return true; // RFC1918
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT / Alibaba metadata 100.100.100.200
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true; // IETF / TEST-NET-1
  if (a === 198 && (b === 18 || b === 19)) return true; // Benchmarking
  if (a === 198 && b === 51 && c === 100) return true; // TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // TEST-NET-3
  if (a >= 224) return true; // Multicast & reserved
  return false;
}

function parseDottedOrNumericIpv4(host: string): number[] | null {
  // Dotted 4-part decimal/hex/octal
  const parts = host.split('.');
  if (parts.length === 4 && parts.every((p) => /^(?:0x[0-9a-f]+|0[0-7]*|[1-9]\d*)$/i.test(p))) {
    const nums = parts.map((p) =>
      p.startsWith('0x') || p.startsWith('0X')
        ? parseInt(p, 16)
        : p.length > 1 && p.startsWith('0')
          ? parseInt(p, 8)
          : parseInt(p, 10)
    );
    if (nums.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)) {
      return nums;
    }
  }
  // Single-integer decimal or hex representation (e.g. 2130706433 or 0x7f000001)
  if (/^(?:0x[0-9a-f]{1,8}|\d{1,10})$/i.test(host)) {
    const num = host.startsWith('0x') || host.startsWith('0X') ? parseInt(host, 16) : Number(host);
    if (Number.isInteger(num) && num >= 0 && num <= 0xffffffff) {
      return [(num >>> 24) & 0xff, (num >>> 16) & 0xff, (num >>> 8) & 0xff, num & 0xff];
    }
  }
  return null;
}

function expandIpv6Words(rawHost: string): number[] | null {
  let host = rawHost;
  const zoneIdx = host.indexOf('%');
  if (zoneIdx !== -1) {
    host = host.slice(0, zoneIdx);
  }
  if (!host.includes(':')) return null;

  // Handle embedded IPv4 tail like ::ffff:127.0.0.1
  const lastColon = host.lastIndexOf(':');
  const tail = host.slice(lastColon + 1);
  if (tail.includes('.')) {
    const octets = parseDottedOrNumericIpv4(tail);
    if (!octets) return null;
    const hi = ((octets[0]! << 8) | octets[1]!).toString(16);
    const lo = ((octets[2]! << 8) | octets[3]!).toString(16);
    host = `${host.slice(0, lastColon + 1)}${hi}:${lo}`;
  }

  const sides = host.split('::');
  if (sides.length > 2) return null;
  const left = sides[0] ? sides[0].split(':') : [];
  const right = sides[1] ? sides[1].split(':') : [];
  const missing = 8 - (left.length + right.length);
  if (sides.length === 1 && missing !== 0) return null;
  if (missing < 0) return null;

  const full = [...left, ...Array<string>(missing).fill('0'), ...right];
  if (full.length !== 8) return null;

  const words: number[] = [];
  for (const w of full) {
    if (!/^[0-9a-f]{1,4}$/i.test(w)) return null;
    words.push(parseInt(w, 16));
  }
  return words;
}

function isPrivateOrReservedIpv6Words(words: number[]): boolean {
  if (words.length !== 8) return true;
  const allZeroExceptLast = words.slice(0, 7).every((w) => w === 0);
  // :: (unspecified) or ::1 (loopback)
  if (allZeroExceptLast && (words[7] === 0 || words[7] === 1)) return true;

  const w0 = words[0] ?? 0;
  // fc00::/7 Unique local
  if ((w0 & 0xfe00) === 0xfc00) return true;
  // fe80::/10 Link-local (covers fe80 through febf)
  if ((w0 & 0xffc0) === 0xfe80) return true;
  // ff00::/8 Multicast
  if ((w0 & 0xff00) === 0xff00) return true;
  // ::ffff:0:0/96 IPv4-mapped IPv6 & ::ffff:0:0:0/96 IPv4-translated
  if (
    words[0] === 0 &&
    words[1] === 0 &&
    words[2] === 0 &&
    words[3] === 0 &&
    words[4] === 0 &&
    words[5] === 0xffff
  ) {
    const hi = words[6] ?? 0;
    const lo = words[7] ?? 0;
    return isPrivateOrReservedIpv4Octets([
      (hi >>> 8) & 0xff,
      hi & 0xff,
      (lo >>> 8) & 0xff,
      lo & 0xff,
    ]);
  }
  // 64:ff9b::/96 NAT64 well-known prefix -> check embedded IPv4
  if (words[0] === 0x0064 && words[1] === 0xff9b && words[2] === 0 && words[3] === 0 && words[4] === 0 && words[5] === 0) {
    const hi = words[6] ?? 0;
    const lo = words[7] ?? 0;
    return isPrivateOrReservedIpv4Octets([
      (hi >>> 8) & 0xff,
      hi & 0xff,
      (lo >>> 8) & 0xff,
      lo & 0xff,
    ]);
  }
  return false;
}

/**
 * Hardened SSRF host guard rejecting loopback, link-local, RFC1918, CGNAT,
 * trailing-dot localhost, obfuscated IPs, and IPv4-mapped IPv6 addresses.
 */
export function isSafePublicHostname(hostname: string): boolean {
  const cleaned = hostname.toLowerCase().trim().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
  if (!cleaned) return false;

  if (
    cleaned === 'localhost' ||
    cleaned.endsWith('.localhost') ||
    cleaned.endsWith('.local') ||
    cleaned.endsWith('.internal') ||
    cleaned.endsWith('.localdomain')
  ) {
    return false;
  }

  const ipv4Octets = parseDottedOrNumericIpv4(cleaned);
  if (ipv4Octets) {
    return !isPrivateOrReservedIpv4Octets(ipv4Octets);
  }

  const ipv6Words = expandIpv6Words(cleaned);
  if (ipv6Words) {
    return !isPrivateOrReservedIpv6Words(ipv6Words);
  }

  return cleaned.includes('.');
}

export interface ValidatePublicUrlOptions {
  allowPrivate?: boolean;
  allowedPorts?: number[];
  allowAnyPort?: boolean;
}

/**
 * Normalizes and validates an untrusted URL against scheme, credentials, port, and SSRF rules.
 */
export function validatePublicHttpUrl(
  rawInput: string,
  options: ValidatePublicUrlOptions = {}
): URL {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    throw new Error('URL cannot be empty.');
  }

  const withScheme = /^[a-zA-Z][a-zA-Z\d+\-.]*:\/\//.test(trimmed)
    ? trimmed
    : trimmed.startsWith('//')
      ? `https:${trimmed}`
      : `https://${trimmed}`;

  const parsed = new URL(withScheme);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Only http:// and https:// URLs are supported.');
  }

  if (parsed.username || parsed.password) {
    throw new Error('Embedded URL credentials are not permitted.');
  }

  const allowedPorts = options.allowedPorts ?? [80, 443];
  if (parsed.port && !options.allowAnyPort) {
    const portNum = Number(parsed.port);
    if (!Number.isInteger(portNum) || !allowedPorts.includes(portNum)) {
      throw new Error(`Port "${parsed.port}" is not permitted for public fetching.`);
    }
  }

  if (!options.allowPrivate && !isSafePublicHostname(parsed.hostname)) {
    throw new Error('Private, localhost, or internal IP hostnames cannot be fetched.');
  }

  return parsed;
}

/**
 * Reads a fetch Response up to `maxBytes` UTF-8 bytes safely (preventing unbounded memory OOM).
 */
export async function readResponseTextWithLimit(
  res: Response,
  maxBytes = 2 * 1024 * 1024
): Promise<string> {
  const contentLengthHeader = res.headers.get('content-length');
  if (contentLengthHeader) {
    const declared = Number(contentLengthHeader);
    if (Number.isFinite(declared) && declared > maxBytes) {
      try {
        await res.body?.cancel();
      } catch {
        // ignore cancel failure
      }
      throw new Error(`Upstream response exceeds maximum allowed size (${maxBytes} bytes).`);
    }
  }

  if (!res.body || typeof res.body.getReader !== 'function') {
    const text = await res.text();
    const byteLen = new TextEncoder().encode(text).length;
    if (byteLen > maxBytes) {
      throw new Error(`Upstream response exceeds maximum allowed size (${maxBytes} bytes).`);
    }
    return text;
  }

  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => {});
          throw new Error(`Upstream response exceeds maximum allowed size (${maxBytes} bytes).`);
        }
        chunks.push(value);
      }
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // ignore release failure
    }
  }

  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(merged);
}

export interface SafeFetchOptions {
  fetchFn?: typeof fetch;
  timeoutMs?: number;
  maxRedirects?: number;
  headers?: Record<string, string>;
  allowPrivate?: boolean;
  allowedPorts?: number[];
  allowAnyPort?: boolean;
  signal?: AbortSignal;
}

/**
 * Fetches an external HTTP/HTTPS URL using `redirect: 'manual'`, re-validating every redirect hop
 * against SSRF rules so open redirects cannot bounce to internal or metadata hosts.
 */
export async function safeFetchWithGuards(
  rawUrl: string,
  options: SafeFetchOptions = {}
): Promise<{ response: Response; finalUrl: string }> {
  const fetchFn = options.fetchFn ?? globalThis.fetch;
  const maxRedirects = options.maxRedirects ?? 3;
  const timeoutMs = options.timeoutMs ?? 10000;

  let currentUrl = validatePublicHttpUrl(rawUrl, {
    allowPrivate: options.allowPrivate,
    allowedPorts: options.allowedPorts,
    allowAnyPort: options.allowAnyPort,
  }).toString();

  const controller = new AbortController();
  const onParentAbort = () => controller.abort();
  options.signal?.addEventListener('abort', onParentAbort, { once: true });
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    for (let hop = 0; hop <= maxRedirects; hop += 1) {
      const response = await fetchFn(currentUrl, {
        headers: options.headers,
        redirect: 'manual',
        signal: controller.signal,
      });

      const isRedirect = response.status >= 300 && response.status < 400;
      const location = response.headers.get('location');
      if (isRedirect && location) {
        if (hop >= maxRedirects) {
          throw new Error(`Exceeded maximum redirect hops (${maxRedirects}).`);
        }
        try {
          await response.body?.cancel();
        } catch {
          // ignore
        }
        const nextUrlObj = new URL(location, currentUrl);
        currentUrl = validatePublicHttpUrl(nextUrlObj.toString(), {
          allowPrivate: options.allowPrivate,
          allowedPorts: options.allowedPorts,
          allowAnyPort: options.allowAnyPort,
        }).toString();
        continue;
      }

      return { response, finalUrl: currentUrl };
    }
    throw new Error('Redirect resolution loop terminated unexpectedly.');
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', onParentAbort);
  }
}
