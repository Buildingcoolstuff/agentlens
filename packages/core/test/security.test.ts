import { describe, it, expect } from 'vitest';
import {
  escapeHtmlText,
  escapeLiquidHtmlText,
  escapeLiquidScriptJson,
  escapePhpSingleQuoted,
  escapeScriptJson,
  isSafePublicHostname,
  isValidHexColor,
  readResponseTextWithLimit,
  safeFetchWithGuards,
  stripXmlControlChars,
  validatePublicHttpUrl,
} from '../src/security.js';

describe('@agentlens/core — Security, SSRF & Escaping Utilities', () => {
  describe('validatePublicHttpUrl & isSafePublicHostname', () => {
    it('accepts valid public HTTP/HTTPS URLs and trims surrounding whitespace', () => {
      const parsed = validatePublicHttpUrl('  https://docs.example.com/pricing?tier=pro  ');
      expect(parsed.protocol).toBe('https:');
      expect(parsed.hostname).toBe('docs.example.com');
      expect(isSafePublicHostname('example.com')).toBe(true);
      expect(isSafePublicHostname('8.8.8.8')).toBe(true);
    });

    it('rejects non-HTTP(S) schemes, empty inputs, and embedded credentials', () => {
      const invalidInputs = [
        '',
        '   ',
        'not-a-url',
        'javascript:alert(1)',
        'file:///etc/passwd',
        'data:text/html,<script>alert(1)</script>',
        'ftp://files.example.com/archive.zip',
        'https://user:secret@example.com/admin',
        'https://token@example.com/',
      ];

      for (const candidate of invalidInputs) {
        expect(() => validatePublicHttpUrl(candidate)).toThrow();
      }
    });

    it('enforces default ports 80/443 unless explicitly allowed', () => {
      expect(() => validatePublicHttpUrl('https://example.com:8443/api')).toThrow();
      expect(() => validatePublicHttpUrl('http://example.com:8080/')).toThrow();

      const customPort = validatePublicHttpUrl('https://example.com:8443/api', {
        allowedPorts: [8443],
      });
      expect(customPort.port).toBe('8443');

      const anyPort = validatePublicHttpUrl('http://example.com:3000/health', {
        allowAnyPort: true,
      });
      expect(anyPort.port).toBe('3000');
    });

    it('blocks localhost, internal host suffixes, loopback, RFC1918, link-local, CGNAT, and obfuscated IPv4', () => {
      const blockedUrls = [
        'http://localhost/admin',
        'http://localhost./admin',
        'http://sub.localhost/api',
        'http://printer.local/',
        'http://metadata.internal/',
        'http://app.localdomain/',
        'http://127.0.0.1/',
        'http://127.255.0.1/',
        'http://127.1/',
        'http://10.1/',
        'http://192.168.1/',
        'http://0177.0.0.1/',
        'http://0x7f.0.0.1/',
        'http://10.0.0.5/',
        'http://172.16.0.1/',
        'http://172.31.255.254/',
        'http://192.168.1.10/',
        'http://169.254.169.254/latest/meta-data/',
        'http://100.64.0.1/',
        'http://192.0.0.1/',
        'http://192.0.2.1/',
        'http://198.18.0.1/',
        'http://198.51.100.1/',
        'http://203.0.113.1/',
        'http://224.0.0.1/',
        'http://240.0.0.1/',
        'http://0.0.0.0/',
        'http://2130706433/',
        'http://0x7f000001/',
      ];

      for (const blocked of blockedUrls) {
        expect(() => validatePublicHttpUrl(blocked)).toThrow();
      }

      const blockedDirectIpv4Hosts = [
        '127.1',
        '10.1',
        '192.168.1',
        '0177.0.0.1',
        '0177.1',
        '0x7f.0.0.1',
        '0x7f.1',
        '017700000001',
        '2130706433',
        '0x7f000001',
        '192.0.0.1',
        '198.18.0.1',
        '224.0.0.1',
        '240.0.0.1',
      ];
      for (const host of blockedDirectIpv4Hosts) {
        expect(isSafePublicHostname(host)).toBe(false);
      }

      // 172.32.0.1 is outside RFC1918 172.16.0.0/12
      expect(isSafePublicHostname('172.32.0.1')).toBe(true);
    });

    it('blocks loopback, link-local, site-local, transition, embedded-IPv4, and zone-ID IPv6 hosts', () => {
      const blockedIpv6Urls = [
        'http://[::1]/',
        'http://[::]/',
        'http://[::127.0.0.1]/',
        'http://[::7f00:1]/',
        'http://[fe80::1]/',
        'http://[fec0::1]/',
        'http://[fc00::1]/',
        'http://[fd12:3456:789a::1]/',
        'http://[ff02::1]/',
        'http://[100::1]/',
        'http://[2001:db8::1]/',
        'http://[2001:2::1]/',
        'http://[2001:0000:4136:e378::1]/',
        'http://[2002:7f00:0001::1]/',
        'http://[::ffff:127.0.0.1]/',
        'http://[::ffff:0:127.0.0.1]/',
        'http://[::ffff:169.254.169.254]/',
        'http://[64:ff9b::127.0.0.1]/',
        'http://[64:ff9b::10.0.0.1]/',
        'http://[64:ff9b:1::1]/',
        'http://[fe80::1%25eth0]/',
      ];

      for (const blocked of blockedIpv6Urls) {
        expect(() => validatePublicHttpUrl(blocked)).toThrow();
      }

      const blockedDirectIpv6Hosts = [
        '::127.0.0.1',
        '::ffff:0:127.0.0.1',
        '::ffff:127.0.0.1',
        '2002:7f00:0001::1',
        '2001:0000:4136:e378::1',
        'fec0::1',
        '64:ff9b::127.0.0.1',
        '64:ff9b:1::1',
        'fe80::1%25eth0',
        'fe80::1%eth0',
        '2606:4700:4700::1111%eth0',
      ];
      for (const host of blockedDirectIpv6Hosts) {
        expect(isSafePublicHostname(host)).toBe(false);
      }

      expect(isSafePublicHostname('2606:4700:4700::1111')).toBe(true);
      expect(isSafePublicHostname('2002:0808:0808::1')).toBe(true);
    });

    it('permits private hosts only when allowPrivate is true', () => {
      const local = validatePublicHttpUrl('http://127.0.0.1:4000/test', {
        allowPrivate: true,
        allowAnyPort: true,
      });
      expect(local.hostname).toBe('127.0.0.1');
      expect(local.port).toBe('4000');
    });
  });

  describe('Escaping & Color Helpers', () => {
    it('strips XML control characters and escapes HTML special characters', () => {
      expect(stripXmlControlChars('abc\x00def\x07\x0B\n\t')).toBe('abcdef\n\t');
      expect(escapeHtmlText('<a href="x">Tom & \'Jerry\'</a>\x00')).toBe(
        '&lt;a href=&quot;x&quot;&gt;Tom &amp; &#39;Jerry&#39;&lt;/a&gt;'
      );
    });

    it('escapes inline script JSON safely against </script> breakout and line separators', () => {
      const escaped = escapeScriptJson(
        '{"name":"</script><script>alert(1)</script>","sep":"\u2028\u2029&"}'
      );
      expect(escaped).not.toContain('</script>');
      expect(escaped).toContain('\\u003c/script\\u003e');
      expect(escaped).toContain('\\u0026');
      expect(escaped).toContain('\\u2028');
      expect(escaped).toContain('\\u2029');
      expect(JSON.parse(escaped)).toEqual({
        name: '</script><script>alert(1)</script>',
        sep: '\u2028\u2029&',
      });
    });

    it('escapes PHP single-quoted string literals', () => {
      expect(escapePhpSingleQuoted("O'Reilly\\Tools's")).toBe("O\\'Reilly\\\\Tools\\'s");
    });

    it('escapes Liquid SSTI delimiters in HTML and JSON script payloads without breaking JSON', () => {
      const liquidHtml = escapeLiquidHtmlText('{{ 7*7 }} {% endraw %} 100% <ok>');
      expect(liquidHtml).not.toContain('{{');
      expect(liquidHtml).not.toContain('{%');
      expect(liquidHtml).toContain('&#123;&#123; 7*7 &#125;&#125;');
      expect(liquidHtml).toContain('100&#37;');

      const liquidJson = escapeLiquidScriptJson(
        JSON.stringify({ msg: '{{ 7*7 }} {% endraw %} </script>', ratio: '100%' })
      );
      expect(liquidJson).not.toContain('{{');
      expect(liquidJson).not.toContain('{%');
      expect(liquidJson).not.toContain('</script>');
      expect(JSON.parse(liquidJson)).toEqual({
        msg: '{{ 7*7 }} {% endraw %} </script>',
        ratio: '100%',
      });
    });

    it('validates 3-digit and 6-digit hex color strings', () => {
      expect(isValidHexColor('#fff')).toBe(true);
      expect(isValidHexColor('#10b981')).toBe(true);
      expect(isValidHexColor('red')).toBe(false);
      expect(isValidHexColor('#12345')).toBe(false);
    });
  });

  describe('readResponseTextWithLimit & safeFetchWithGuards', () => {
    it('rejects responses exceeding byte limits and blocks redirects to private hosts', async () => {
      const hugeRes = new Response('a'.repeat(512));
      await expect(readResponseTextWithLimit(hugeRes, 128)).rejects.toThrow();

      const okRes = new Response('hello agentlens');
      await expect(readResponseTextWithLimit(okRes, 1024)).resolves.toBe('hello agentlens');

      const mockFetch: typeof fetch = async () =>
        new Response(null, {
          status: 302,
          headers: { location: 'http://127.0.0.1/internal-secret' },
        });

      await expect(
        safeFetchWithGuards('https://example.com/start', { fetchFn: mockFetch })
      ).rejects.toThrow();
    });

    it('keeps timeout active through slow response body reads and aborts stalling streams', async () => {
      let streamCancelled = false;
      const slowFetch: typeof fetch = async () => {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode('<html>partial'));
          },
          pull() {
            // Never resolves — simulates slowloris/trickle stream after headers arrive
            return new Promise<void>(() => {});
          },
          cancel() {
            streamCancelled = true;
          },
        });
        return new Response(stream, { status: 200 });
      };

      const { response } = await safeFetchWithGuards('https://example.com/slow-body', {
        fetchFn: slowFetch,
        timeoutMs: 60,
      });

      await expect(readResponseTextWithLimit(response, 4096)).rejects.toThrow();
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(streamCancelled).toBe(true);
    });

    it('explicitly cancels unread response bodies on redirect hops, maxRedirects, and rejectNonOk', async () => {
      let cancelledStreams = 0;
      const makeTrackedResponse = (status: number, headers?: Record<string, string>) => {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode('unread payload'));
          },
          cancel() {
            cancelledStreams += 1;
          },
        });
        return new Response(stream, { status, headers });
      };

      const redirectLoopFetch: typeof fetch = async () =>
        makeTrackedResponse(302, { location: 'https://example.com/hop2' });

      await expect(
        safeFetchWithGuards('https://example.com/hop1', {
          fetchFn: redirectLoopFetch,
          maxRedirects: 1,
        })
      ).rejects.toThrow(/maximum redirect/i);
      expect(cancelledStreams).toBe(2);

      const badStatusFetch: typeof fetch = async () => makeTrackedResponse(503);
      await expect(
        safeFetchWithGuards('https://example.com/unavailable', {
          fetchFn: badStatusFetch,
          rejectNonOk: true,
        })
      ).rejects.toThrow(/HTTP 503/i);
      expect(cancelledStreams).toBe(3);
    });
  });
});
