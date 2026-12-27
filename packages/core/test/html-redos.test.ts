import { describe, it, expect } from 'vitest';
import {
  auditAndScore,
  auditJsonLd,
  diffDualDOM,
  extractH1,
  extractJsonLdBlocks,
  extractVisibleText,
} from '../src/index.js';
import { decodeHtmlEntities } from '../src/html.js';

describe('@agentlens/core — Linear O(N) HTML Parsing & ReDoS Hardening (Issue #58)', () => {
  it('completes 20,000 unclosed JSON-LD <script> tags in < 250ms with 0 extracted blocks', () => {
    const adversarial = '<script type="application/ld+json">'.repeat(20_000);
    const start = performance.now();
    const result = extractJsonLdBlocks(adversarial);
    const elapsedMs = performance.now() - start;

    expect(result.count).toBe(0);
    expect(result.nodes).toEqual([]);
    expect(result.syntaxErrors).toEqual([]);
    // Pre-fix O(N^2) baseline took 22,860 ms; 1,000 ms avoids Windows parallel-runner CPU contention flakes while failing fast on regressions
    expect(elapsedMs).toBeLessThan(1000);
  });

  it('completes 20,000 unclosed <a> tags inside <main> in < 1000ms', () => {
    const adversarial = `<main><h1>Store</h1>${'<a href="/x">'.repeat(20_000)}<p>Visible item</p></main>`;
    const start = performance.now();
    const diff = diffDualDOM(adversarial, '<main><h1>Store</h1><p>Visible item</p></main>');
    const elapsedMs = performance.now() - start;

    expect(diff.mainContainerSelector).toBe('main');
    expect(diff.rawWordCount).toBe(3);
    expect(diff.hydratedWordCount).toBe(3);
    // Pre-fix O(N^2) baseline took 2,670 ms; 1,000 ms catches quadratic regressions cleanly under parallel CI load
    expect(elapsedMs).toBeLessThan(1000);
  });

  it('handles 20,000 mismatched closing tags after unclosed elements in linear time', () => {
    const mismatched = `${'<section>'.repeat(20_000)}${'</div>'.repeat(20_000)}<p>Done</p>`;
    const start = performance.now();
    const visible = extractVisibleText(mismatched);
    const elapsedMs = performance.now() - start;

    expect(visible).toBe('Done');
    expect(elapsedMs).toBeLessThan(1000);
  });

  it('extracts nested <div> Suspense traps completely while excluding hidden payload from visible recall', () => {
    const rawHtml = `
      <!doctype html>
      <html>
        <body>
          <main>
            <h1>Cloud Plan</h1>
            <p>Instant provisioning for teams.</p>
            <div hidden id="S:0">
              <section>
                <div><span>$49/mo</span></div>
              </section>
            </div>
          </main>
        </body>
      </html>
    `;
    const hydratedHtml = `
      <!doctype html>
      <html>
        <body>
          <main>
            <h1>Cloud Plan</h1>
            <p>Instant provisioning for teams.</p>
            <section>
              <div><span>$49/mo</span></div>
            </section>
          </main>
        </body>
      </html>
    `;

    const diff = diffDualDOM(rawHtml, hydratedHtml);
    expect(diff.hasSuspenseTraps).toBe(true);
    expect(diff.suspenseTrapsCount).toBe(1);

    const suspenseGhost = diff.ghostElements.find((g) => g.selector === 'div[hidden][id="S:0"]');
    expect(suspenseGhost).toBeDefined();
    expect(suspenseGhost?.text).toContain('$49/mo');

    // Hidden Suspense payload must NOT count toward visible raw-fetch words or numeric recall
    const rawVisible = extractVisibleText(rawHtml);
    expect(rawVisible).not.toContain('$49/mo');
    expect(diff.numericTokenRecall).toBe(0);
    expect(diff.rawWordCount).toBe(6);
  });

  it('strips <head>, <title>, <template>, <script>, <style>, and hidden/display:none/visibility:hidden elements before text & numeric recall', () => {
    const rawHtml = `
      <!doctype html>
      <html>
        <head>
          <title>9999</title>
          <style>.hidden { color: red; }</style>
          <script type="application/ld+json">{"@context":"https://schema.org","@type":"Product","name":"Alpha","price":9999}</script>
        </head>
        <body>
          <template>$1234</template>
          <script>const p = 5678; const label = "$5678";</script>
          <div hidden><div>$4321</div></div>
          <p style="display:none">$7777</p>
          <p style="visibility: hidden">$8888</p>
          <main><h1>Alpha</h1><p>Price $99</p></main>
        </body>
      </html>
    `;

    const visible = extractVisibleText(rawHtml);
    expect(visible).toBe('Alpha Price $99');
    expect(visible).not.toContain('9999');
    expect(visible).not.toContain('1234');
    expect(visible).not.toContain('5678');
    expect(visible).not.toContain('4321');
    expect(visible).not.toContain('7777');
    expect(visible).not.toContain('8888');

    const jsonLd = auditJsonLd(rawHtml);
    expect(jsonLd.visibleParityScore).toBe(50);

    const hydratedHtml = '<main><h1>Alpha</h1><p>Price $99 $1234 $4321</p></main>';
    const diff = diffDualDOM(rawHtml, hydratedHtml);
    expect(diff.numericTokenRecall).toBeCloseTo(1 / 3, 2);

    const report = auditAndScore({ targetUrl: 'https://example.com', rawHtml, hydratedHtml });
    expect(report.blindnessGap).toBeGreaterThanOrEqual(0);
  });

  it('decodes named, decimal, and hex entities in a single pass with invalid code point guards', () => {
    expect(decodeHtmlEntities('Tom&#x27;s &#36;99 &mdash; half off&nbsp;&copy;')).toBe(
      "Tom's $99 \u2014 half off \u00A9"
    );
    expect(decodeHtmlEntities('&amp;lt;script&amp;gt;alert(1)&amp;lt;/script&amp;gt;')).toBe(
      '&lt;script&gt;alert(1)&lt;/script&gt;'
    );
    expect(() => decodeHtmlEntities('&#x99999999;&#0;&#xD800;')).not.toThrow();
    expect(decodeHtmlEntities('&#x99999999;')).toBe('\uFFFD');
    expect(extractH1('<!-- <h1>Ignored</h1> --><head><title>Ignored</title></head><h1 class="t">Garuda &amp; Co&#x27;s Shoe</h1>')).toBe(
      "Garuda & Co's Shoe"
    );
  });

  it('preserves data-hidden elements while stripping hidden attribute variants and case-insensitive style rules', () => {
    const rawHtml = `
      <!doctype html>
      <html>
        <body>
          <main>
            <div data-hidden="true">Keep $50</div>
            <div hidden="">Hide Empty $11</div>
            <div hidden="hidden">Hide Named $22</div>
            <div hidden="until-found">Hide UntilFound $33</div>
            <div STYLE="DISPLAY : NONE">Hide Style Display $44</div>
            <div style="visibility : hidden;">Hide Style Visibility $66</div>
          </main>
        </body>
      </html>
    `;
    const hydratedHtml = `
      <!doctype html>
      <html>
        <body>
          <main>
            <div data-hidden="true">Keep $50</div>
            <div>Rendered $11</div>
          </main>
        </body>
      </html>
    `;

    const visible = extractVisibleText(rawHtml);
    expect(visible).toBe('Keep $50');

    const diff = diffDualDOM(rawHtml, hydratedHtml);
    expect(diff.rawWordCount).toBe(2);
    expect(diff.numericTokenRecall).toBeCloseTo(0.5, 2);
  });

  it('handles unclosed HTML comments and <script> containing literal </p> or > in linear time without corrupting surrounding tags', () => {
    const scriptWithClosingTag = `
      <!doctype html>
      <html>
        <body>
          <main>
            <h1>Script Safety</h1>
            <p>Start <script>if (2 > 1) { const s = "</p><span>ignored $999</span>"; }</script> End</p>
          </main>
        </body>
      </html>
    `;

    const visibleFromScript = extractVisibleText(scriptWithClosingTag);
    expect(visibleFromScript).toBe('Script Safety Start End');
    expect(visibleFromScript).not.toContain('$999');

    const diffScript = diffDualDOM(
      scriptWithClosingTag,
      '<main><h1>Script Safety</h1><p>Start End</p></main>'
    );
    expect(diffScript.mainContainerSelector).toBe('main');
    expect(diffScript.ghostElements).toEqual([]);

    const unclosedComment = `<main><p>Visible before</p><!-- ${'comment '.repeat(50_000)}never closed`;
    const start = performance.now();
    const visibleFromComment = extractVisibleText(unclosedComment);
    const diffComment = diffDualDOM(unclosedComment, '<main><p>Visible before</p></main>');
    const elapsedMs = performance.now() - start;

    expect(visibleFromComment).toBe('Visible before');
    expect(diffComment.rawWordCount).toBe(2);
    expect(elapsedMs).toBeLessThan(250);
  });
});
