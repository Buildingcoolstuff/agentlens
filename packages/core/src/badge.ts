/**
 * Shields.io-Compatible Dynamic SVG Badge Generator (badge.ts)
 *
 * Pure JS (zero Node built-ins): shared across @agentlens/core, CLI, Runtime Edge, and Web Studio.
 * Threshold colors per specification:
 *  - Green  (#10b981): S_fetch >= 80
 *  - Amber  (#f59e0b): 60 <= S_fetch < 80
 *  - Red    (#ef4444): S_fetch < 60
 */

import { isValidHexColor, stripXmlControlChars } from './security.js';

export type BadgeStyle = 'flat' | 'flat-square' | 'for-the-badge';

export interface SvgBadgeOptions {
  /** Left-side label text (default: 'Agent Readiness') */
  label?: string;
  /** Visual badge style matching Shields.io styles (default: 'flat') */
  style?: BadgeStyle;
  /** Override right-side value text instead of "<score>/100" */
  valueText?: string;
  /** Override right-side hex background color */
  color?: string;
}

export interface ShieldsEndpointPayload {
  schemaVersion: 1;
  label: string;
  message: string;
  color: 'brightgreen' | 'yellow' | 'red' | 'lightgrey';
}

function escapeXmlText(input: string): string {
  return stripXmlControlChars(input)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function getBadgeHexColor(score: number): string {
  if (!Number.isFinite(score)) return '#64748b';
  if (score < 60) return '#ef4444'; // red
  if (score < 80) return '#f59e0b'; // amber/yellow
  return '#10b981'; // bright green
}

export function getShieldsNamedColor(score: number): ShieldsEndpointPayload['color'] {
  if (!Number.isFinite(score)) return 'lightgrey';
  if (score < 60) return 'red';
  if (score < 80) return 'yellow';
  return 'brightgreen';
}

function estimateTextWidth(text: string, uppercaseWide = false): number {
  const charWidth = uppercaseWide ? 7.6 : 6.4;
  return Math.max(46, Math.round(text.length * charWidth) + 14);
}

/**
 * Generates pixel-perfect, retina-optimized Shields.io style SVG badges.
 * Calling `generateSvgBadge(score)` keeps backward compatibility with CLI & Studio.
 */
export function generateSvgBadge(score: number, options: SvgBadgeOptions = {}): string {
  const style: BadgeStyle = options.style ?? 'flat';
  const rawLabel = stripXmlControlChars(options.label ?? 'Agent Readiness') || 'Agent Readiness';

  if (!Number.isFinite(score) && options.valueText === undefined) {
    return generateUnavailableBadge(rawLabel, 'unavailable', style);
  }

  const clamped = Number.isFinite(score) ? Math.max(0, Math.min(100, Math.round(score))) : 0;
  const rawValue = stripXmlControlChars(options.valueText ?? `${clamped}/100`);

  const displayLabel = style === 'for-the-badge' ? rawLabel.toUpperCase() : rawLabel;
  const displayValue = style === 'for-the-badge' ? rawValue.toUpperCase() : rawValue;

  const safeLabel = escapeXmlText(displayLabel);
  const safeValue = escapeXmlText(displayValue);
  const color =
    options.color && isValidHexColor(options.color)
      ? options.color.trim()
      : getBadgeHexColor(clamped);

  if (style === 'for-the-badge') {
    const labelWidth = estimateTextWidth(displayLabel, true) + 12;
    const valueWidth = estimateTextWidth(displayValue, true) + 10;
    const totalWidth = labelWidth + valueWidth;

    return `<svg xmlns="http://www.w3.org/2000/svg" width="${totalWidth}" height="28" role="img" aria-label="${safeLabel}: ${safeValue}">
  <title>${safeLabel}: ${safeValue}</title>
  <g shape-rendering="crispEdges">
    <rect width="${labelWidth}" height="28" fill="#24292e"/>
    <rect x="${labelWidth}" width="${valueWidth}" height="28" fill="${color}"/>
  </g>
  <g fill="#fff" text-anchor="middle" font-family="Verdana,Geneva,DejaVu Sans,sans-serif" text-rendering="geometricPrecision" font-size="100">
    <text x="${(labelWidth / 2) * 10}" y="175" transform="scale(.1)" fill="#fff" letter-spacing="1" textLength="${(labelWidth - 18) * 10}">${safeLabel}</text>
    <text x="${(labelWidth + valueWidth / 2) * 10}" y="175" transform="scale(.1)" fill="#fff" font-weight="bold" letter-spacing="1" textLength="${(valueWidth - 18) * 10}">${safeValue}</text>
  </g>
</svg>`;
  }

  const labelWidth =
    displayLabel === 'Agent Readiness' ? 104 : estimateTextWidth(displayLabel, false);
  const valueWidth =
    displayValue.endsWith('/100') && displayValue.length <= 7
      ? 56
      : estimateTextWidth(displayValue, false);
  const totalWidth = labelWidth + valueWidth;
  const rx = style === 'flat-square' ? 0 : 3;
  const useGradient = style === 'flat';

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${totalWidth}" height="20" role="img" aria-label="${safeLabel}: ${safeValue}">
  <title>${safeLabel}: ${safeValue}</title>${
    useGradient
      ? `
  <linearGradient id="s" x2="0" y2="100%">
    <stop offset="0" stop-color="#bbb" stop-opacity=".1"/>
    <stop offset="1" stop-opacity=".1"/>
  </linearGradient>`
      : ''
  }
  <clipPath id="r">
    <rect width="${totalWidth}" height="20" rx="${rx}" fill="#fff"/>
  </clipPath>
  <g clip-path="url(#r)">
    <rect width="${labelWidth}" height="20" fill="#24292e"/>
    <rect x="${labelWidth}" width="${valueWidth}" height="20" fill="${color}"/>${
      useGradient ? `\n    <rect width="${totalWidth}" height="20" fill="url(#s)"/>` : ''
    }
  </g>
  <g fill="#fff" text-anchor="middle" font-family="-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif" text-rendering="geometricPrecision" font-size="110">
    <text aria-hidden="true" x="${(labelWidth / 2) * 10}" y="150" fill="#010101" fill-opacity=".3" transform="scale(.1)" textLength="${(labelWidth - 16) * 10}">${safeLabel}</text>
    <text x="${(labelWidth / 2) * 10}" y="140" transform="scale(.1)" fill="#fff" textLength="${(labelWidth - 16) * 10}">${safeLabel}</text>
    <text aria-hidden="true" x="${(labelWidth + valueWidth / 2) * 10}" y="150" fill="#010101" fill-opacity=".3" transform="scale(.1)" textLength="${(valueWidth - 16) * 10}">${safeValue}</text>
    <text x="${(labelWidth + valueWidth / 2) * 10}" y="140" transform="scale(.1)" fill="#fff" textLength="${(valueWidth - 16) * 10}">${safeValue}</text>
  </g>
</svg>`;
}

/**
 * Generates a neutral slate Shields.io badge for unreachable/invalid URLs so Markdown READMEs never show broken images.
 */
export function generateUnavailableBadge(
  label = 'GEO Readiness',
  reason = 'unavailable',
  style: BadgeStyle = 'flat'
): string {
  return generateSvgBadge(0, {
    label,
    valueText: reason,
    color: '#64748b',
    style,
  });
}

/**
 * Formats Shields.io Custom Endpoint JSON (`https://img.shields.io/endpoint?url=...`).
 */
export function buildShieldsEndpointJson(
  score: number,
  label = 'GEO Readiness'
): ShieldsEndpointPayload {
  const safeLabel = stripXmlControlChars(label) || 'GEO Readiness';
  if (!Number.isFinite(score)) {
    return {
      schemaVersion: 1,
      label: safeLabel,
      message: 'unavailable',
      color: 'lightgrey',
    };
  }
  const clamped = Math.max(0, Math.min(100, Math.round(score)));
  return {
    schemaVersion: 1,
    label: safeLabel,
    message: `${clamped}/100`,
    color: getShieldsNamedColor(clamped),
  };
}
