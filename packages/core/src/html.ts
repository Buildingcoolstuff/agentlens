/**
 * Deterministic, Zero-Dependency Linear O(N) HTML Scanner (html.ts)
 *
 * Replaces backtracking regexes with deterministic indexOf / stack scanning and
 * zero-allocation per-call cursor structs so malformed or adversarial documents
 * (e.g. 20k+ unclosed tags) parse in strictly linear time.
 */

const VOID_ELEMENTS = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr',
]);

const NON_VISIBLE_CONTAINERS = new Set([
  'head',
  'title',
  'template',
  'svg',
  'iframe',
]);

const NON_ELEMENT_CONTAINER_TAGS = new Set([
  'script',
  'style',
  'noscript',
  'svg',
  'iframe',
  'head',
  'html',
  'title',
  'template',
]);

const NAMED_HTML_ENTITIES = new Map<string, string>([
  ['amp', '&'],
  ['lt', '<'],
  ['gt', '>'],
  ['quot', '"'],
  ['apos', "'"],
  ['nbsp', ' '],
  ['mdash', '\u2014'],
  ['ndash', '\u2013'],
  ['hellip', '\u2026'],
  ['rsquo', '\u2019'],
  ['lsquo', '\u2018'],
  ['rdquo', '\u201D'],
  ['ldquo', '\u201C'],
  ['euro', '\u20AC'],
  ['pound', '\u00A3'],
  ['yen', '\u00A5'],
  ['copy', '\u00A9'],
  ['reg', '\u00AE'],
  ['trade', '\u2122'],
]);

const ENTITY_REGEX = /&(?:#(\d+)|#[xX]([0-9a-fA-F]+)|([a-zA-Z][a-zA-Z0-9]{0,31}));/g;

function safeCodePoint(cp: number): string {
  if (!Number.isFinite(cp) || cp <= 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) {
    return '\uFFFD';
  }
  return String.fromCodePoint(cp);
}

/**
 * Decodes HTML named, decimal numeric, and hexadecimal numeric entities in a single linear pass.
 * Single-pass semantics guarantee `&amp;lt;` decodes to `&lt;` without double-unescaping.
 */
export function decodeHtmlEntities(input: string): string {
  if (!input.includes('&')) return input;
  return input.replace(
    ENTITY_REGEX,
    (fullMatch, decDigits: string | undefined, hexDigits: string | undefined, named: string | undefined) => {
      if (decDigits !== undefined) {
        return safeCodePoint(Number.parseInt(decDigits, 10));
      }
      if (hexDigits !== undefined) {
        return safeCodePoint(Number.parseInt(hexDigits, 16));
      }
      if (named !== undefined) {
        const direct = NAMED_HTML_ENTITIES.get(named);
        if (direct !== undefined) return direct;
        const lower = NAMED_HTML_ENTITIES.get(named.toLowerCase());
        if (lower !== undefined) return lower;
      }
      return fullMatch;
    }
  );
}

function isWhitespaceCode(code: number): boolean {
  return code === 32 || code === 9 || code === 10 || code === 13 || code === 12;
}

function isAsciiAlphaCode(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function isTagNameCharCode(code: number): boolean {
  return (
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    (code >= 48 && code <= 57) ||
    code === 45 ||
    code === 58
  );
}

function findQuotedTagEnd(html: string, startPos: number): number {
  const len = html.length;
  let quote = 0;
  for (let i = startPos; i < len; i++) {
    const code = html.charCodeAt(i);
    if (quote === 0) {
      if (code === 34 || code === 39) {
        quote = code;
      } else if (code === 62) {
        return i + 1;
      }
    } else if (code === quote) {
      quote = 0;
    }
  }
  return len;
}

function equalsAsciiIgnoreCaseRange(
  html: string,
  start: number,
  end: number,
  lowerTarget: string
): boolean {
  if (end - start !== lowerTarget.length) return false;
  for (let i = 0; i < lowerTarget.length; i++) {
    let code = html.charCodeAt(start + i);
    if (code >= 65 && code <= 90) {
      code += 32;
    }
    if (code !== lowerTarget.charCodeAt(i)) {
      return false;
    }
  }
  return true;
}

function containsAsciiIgnoreCaseInRange(
  html: string,
  start: number,
  end: number,
  lowerNeedle: string
): boolean {
  const needleLen = lowerNeedle.length;
  const limit = end - needleLen;
  if (needleLen === 0 || limit < start) return false;
  const firstChar = lowerNeedle.charCodeAt(0);

  for (let i = start; i <= limit; i++) {
    let code = html.charCodeAt(i);
    if (code >= 65 && code <= 90) code += 32;
    if (code !== firstChar) continue;

    let matched = true;
    for (let j = 1; j < needleLen; j++) {
      let c = html.charCodeAt(i + j);
      if (c >= 65 && c <= 90) c += 32;
      if (c !== lowerNeedle.charCodeAt(j)) {
        matched = false;
        break;
      }
    }
    if (matched) return true;
  }

  return false;
}

function findClosingRawTag(
  html: string,
  fromIndex: number,
  tagNameLower: string
): { start: number; end: number } | null {
  let pos = fromIndex;
  const len = html.length;
  const nameLen = tagNameLower.length;

  while (pos < len) {
    const closeLt = html.indexOf('</', pos);
    if (closeLt === -1) return null;

    const nameStart = closeLt + 2;
    const afterName = nameStart + nameLen;
    if (afterName < len && equalsAsciiIgnoreCaseRange(html, nameStart, afterName, tagNameLower)) {
      const boundary = html.charCodeAt(afterName);
      if (isWhitespaceCode(boundary) || boundary === 62 || boundary === 47) {
        const gt = html.indexOf('>', afterName);
        return {
          start: closeLt,
          end: gt === -1 ? len : gt + 1,
        };
      }
    }
    pos = closeLt + 2;
  }

  return null;
}

interface CursorTag {
  kind: 'open' | 'close' | 'comment' | 'decl' | 'text';
  nameStart: number;
  nameEnd: number;
  attrsStart: number;
  attrsEnd: number;
  selfClosing: boolean;
  start: number;
  end: number;
}

function createCursorTag(): CursorTag {
  return {
    kind: 'text',
    nameStart: 0,
    nameEnd: 0,
    attrsStart: 0,
    attrsEnd: 0,
    selfClosing: false,
    start: 0,
    end: 0,
  };
}

function getTagNameLower(html: string, tag: CursorTag): string {
  return html.slice(tag.nameStart, tag.nameEnd).toLowerCase();
}

function tagNameEquals(html: string, tag: CursorTag, lowerName: string): boolean {
  return equalsAsciiIgnoreCaseRange(html, tag.nameStart, tag.nameEnd, lowerName);
}

/**
 * Populates a pre-allocated CursorTag at `<` without allocating strings or objects.
 */
function readTagInto(html: string, ltPos: number, out: CursorTag): void {
  const len = html.length;
  if (ltPos + 1 >= len) {
    out.kind = 'text';
    out.start = ltPos;
    out.end = ltPos + 1;
    out.selfClosing = false;
    return;
  }

  const nextCode = html.charCodeAt(ltPos + 1);

  if (nextCode === 33) {
    if (html.startsWith('<!--', ltPos)) {
      const closeComment = html.indexOf('-->', ltPos + 4);
      out.kind = 'comment';
      out.start = ltPos;
      out.end = closeComment === -1 ? len : closeComment + 3;
      out.selfClosing = true;
      return;
    }
    const gt = html.indexOf('>', ltPos + 2);
    out.kind = 'decl';
    out.start = ltPos;
    out.end = gt === -1 ? len : gt + 1;
    out.selfClosing = true;
    return;
  }

  if (nextCode === 63) {
    const gt = html.indexOf('>', ltPos + 2);
    out.kind = 'decl';
    out.start = ltPos;
    out.end = gt === -1 ? len : gt + 1;
    out.selfClosing = true;
    return;
  }

  const isClosing = nextCode === 47;
  const nameStart = isClosing ? ltPos + 2 : ltPos + 1;
  if (nameStart >= len || !isAsciiAlphaCode(html.charCodeAt(nameStart))) {
    out.kind = 'text';
    out.start = ltPos;
    out.end = ltPos + 1;
    out.selfClosing = false;
    return;
  }

  let nameEnd = nameStart + 1;
  while (nameEnd < len && isTagNameCharCode(html.charCodeAt(nameEnd))) {
    nameEnd++;
  }

  if (nameEnd < len) {
    const boundary = html.charCodeAt(nameEnd);
    if (!isWhitespaceCode(boundary) && boundary !== 62 && boundary !== 47) {
      out.kind = 'text';
      out.start = ltPos;
      out.end = ltPos + 1;
      out.selfClosing = false;
      return;
    }
  }

  const tagEnd = findQuotedTagEnd(html, nameEnd);
  out.nameStart = nameStart;
  out.nameEnd = nameEnd;
  out.start = ltPos;
  out.end = tagEnd;

  if (isClosing) {
    out.kind = 'close';
    out.attrsStart = 0;
    out.attrsEnd = 0;
    out.selfClosing = false;
    return;
  }

  const rawEndWithoutGt = tagEnd > ltPos && html.charCodeAt(tagEnd - 1) === 62 ? tagEnd - 1 : tagEnd;
  let attrsEnd = rawEndWithoutGt;
  let selfClosing = false;
  let scanBack = rawEndWithoutGt - 1;
  while (scanBack >= nameEnd && isWhitespaceCode(html.charCodeAt(scanBack))) {
    scanBack--;
  }
  if (scanBack >= nameEnd && html.charCodeAt(scanBack) === 47) {
    selfClosing = true;
    attrsEnd = scanBack;
  }

  out.kind = 'open';
  out.attrsStart = nameEnd;
  out.attrsEnd = attrsEnd > nameEnd ? attrsEnd : nameEnd;
  out.selfClosing = selfClosing;
}

interface ParsedAttrs {
  id?: string;
  className?: string;
  role?: string;
  type?: string;
  hidden: boolean;
  styleHidden: boolean;
}

function isHiddenStyleValue(styleValue: string): boolean {
  const declarations = styleValue.split(';');
  for (const decl of declarations) {
    const colonIdx = decl.indexOf(':');
    if (colonIdx === -1) continue;
    const prop = decl.slice(0, colonIdx).trim().toLowerCase();
    if (prop !== 'display' && prop !== 'visibility') continue;

    let val = decl.slice(colonIdx + 1).trim().toLowerCase();
    const bangIdx = val.indexOf('!');
    if (bangIdx !== -1) {
      val = val.slice(0, bangIdx).trim();
    }
    if ((prop === 'display' && val === 'none') || (prop === 'visibility' && val === 'hidden')) {
      return true;
    }
  }
  return false;
}

function parseAttributesRange(html: string, attrsStart: number, attrsEnd: number): ParsedAttrs {
  const result: ParsedAttrs = {
    hidden: false,
    styleHidden: false,
  };
  let i = attrsStart;

  while (i < attrsEnd) {
    while (i < attrsEnd && (isWhitespaceCode(html.charCodeAt(i)) || html.charCodeAt(i) === 47)) {
      i++;
    }
    if (i >= attrsEnd) break;

    const nameStart = i;
    while (i < attrsEnd) {
      const code = html.charCodeAt(i);
      if (isWhitespaceCode(code) || code === 61 || code === 47 || code === 62) break;
      i++;
    }
    if (i === nameStart) break;
    const attrName = html.slice(nameStart, i).toLowerCase();

    while (i < attrsEnd && isWhitespaceCode(html.charCodeAt(i))) {
      i++;
    }

    let attrVal = '';
    if (i < attrsEnd && html.charCodeAt(i) === 61) {
      i++;
      while (i < attrsEnd && isWhitespaceCode(html.charCodeAt(i))) {
        i++;
      }
      if (i < attrsEnd) {
        const quote = html.charCodeAt(i);
        if (quote === 34 || quote === 39) {
          i++;
          const valStart = i;
          while (i < attrsEnd && html.charCodeAt(i) !== quote) {
            i++;
          }
          attrVal = html.slice(valStart, i);
          if (i < attrsEnd && html.charCodeAt(i) === quote) {
            i++;
          }
        } else {
          const valStart = i;
          while (i < attrsEnd && !isWhitespaceCode(html.charCodeAt(i)) && html.charCodeAt(i) !== 62) {
            i++;
          }
          attrVal = html.slice(valStart, i);
        }
      }
    }

    if (attrName === 'hidden') {
      result.hidden = true;
    } else if (attrName === 'id') {
      result.id = attrVal;
    } else if (attrName === 'class') {
      result.className = attrVal;
    } else if (attrName === 'role') {
      result.role = attrVal;
    } else if (attrName === 'type') {
      result.type = attrVal;
    } else if (attrName === 'style' && isHiddenStyleValue(attrVal)) {
      result.styleHidden = true;
    }
  }

  return result;
}

function parseAttributesQuick(
  html: string,
  attrsStart: number,
  attrsEnd: number,
  wantIdClass: boolean,
  wantRole: boolean
): ParsedAttrs | null {
  if (attrsEnd <= attrsStart) return null;

  let hidden = false;
  let styleHidden = false;
  let id: string | undefined;
  let className: string | undefined;
  let role: string | undefined;
  let touched = false;

  let i = attrsStart;
  while (i < attrsEnd) {
    while (i < attrsEnd && (isWhitespaceCode(html.charCodeAt(i)) || html.charCodeAt(i) === 47)) {
      i++;
    }
    if (i >= attrsEnd) break;

    const nameStart = i;
    while (i < attrsEnd) {
      const code = html.charCodeAt(i);
      if (isWhitespaceCode(code) || code === 61 || code === 47 || code === 62) break;
      i++;
    }
    const nameLen = i - nameStart;
    if (nameLen === 0) break;

    let interest: 0 | 1 | 2 | 3 | 4 | 5 = 0; // 1=hidden, 2=style, 3=role, 4=id, 5=class
    if (nameLen === 6 && equalsAsciiIgnoreCaseRange(html, nameStart, i, 'hidden')) {
      interest = 1;
    } else if (nameLen === 5 && equalsAsciiIgnoreCaseRange(html, nameStart, i, 'style')) {
      interest = 2;
    } else if (wantRole && nameLen === 4 && equalsAsciiIgnoreCaseRange(html, nameStart, i, 'role')) {
      interest = 3;
    } else if (wantIdClass && nameLen === 2 && equalsAsciiIgnoreCaseRange(html, nameStart, i, 'id')) {
      interest = 4;
    } else if (wantIdClass && nameLen === 5 && equalsAsciiIgnoreCaseRange(html, nameStart, i, 'class')) {
      interest = 5;
    }

    while (i < attrsEnd && isWhitespaceCode(html.charCodeAt(i))) {
      i++;
    }

    let valStart = i;
    let valEnd = i;
    let hasValue = false;
    if (i < attrsEnd && html.charCodeAt(i) === 61) {
      hasValue = true;
      i++;
      while (i < attrsEnd && isWhitespaceCode(html.charCodeAt(i))) {
        i++;
      }
      if (i < attrsEnd) {
        const quote = html.charCodeAt(i);
        if (quote === 34 || quote === 39) {
          i++;
          valStart = i;
          while (i < attrsEnd && html.charCodeAt(i) !== quote) {
            i++;
          }
          valEnd = i;
          if (i < attrsEnd && html.charCodeAt(i) === quote) {
            i++;
          }
        } else {
          valStart = i;
          while (i < attrsEnd && !isWhitespaceCode(html.charCodeAt(i)) && html.charCodeAt(i) !== 62) {
            i++;
          }
          valEnd = i;
        }
      }
    }

    if (interest === 1) {
      hidden = true;
      touched = true;
    } else if (interest === 2 && hasValue && valEnd > valStart) {
      const styleVal = html.slice(valStart, valEnd);
      if (isHiddenStyleValue(styleVal)) {
        styleHidden = true;
        touched = true;
      }
    } else if (interest === 3 && hasValue) {
      role = html.slice(valStart, valEnd);
      touched = true;
    } else if (interest === 4 && hasValue) {
      id = html.slice(valStart, valEnd);
      touched = true;
    } else if (interest === 5 && hasValue) {
      className = html.slice(valStart, valEnd);
      touched = true;
    }
  }

  return touched ? { hidden, styleHidden, id, className, role } : null;
}

function hasHiddenOrHiddenStyleInRange(html: string, attrsStart: number, attrsEnd: number): boolean {
  const attrs = parseAttributesQuick(html, attrsStart, attrsEnd, false, false);
  return attrs !== null && (attrs.hidden || attrs.styleHidden);
}

function matchRawTextTagName(html: string, tag: CursorTag): string | null {
  const len = tag.nameEnd - tag.nameStart;
  if (len === 6 && equalsAsciiIgnoreCaseRange(html, tag.nameStart, tag.nameEnd, 'script')) return 'script';
  if (len === 5 && equalsAsciiIgnoreCaseRange(html, tag.nameStart, tag.nameEnd, 'style')) return 'style';
  if (len === 8 && equalsAsciiIgnoreCaseRange(html, tag.nameStart, tag.nameEnd, 'noscript')) return 'noscript';
  return null;
}

function matchNonVisibleContainerName(html: string, tag: CursorTag): string | null {
  const len = tag.nameEnd - tag.nameStart;
  if (len === 4 && equalsAsciiIgnoreCaseRange(html, tag.nameStart, tag.nameEnd, 'head')) return 'head';
  if (len === 5 && equalsAsciiIgnoreCaseRange(html, tag.nameStart, tag.nameEnd, 'title')) return 'title';
  if (len === 8 && equalsAsciiIgnoreCaseRange(html, tag.nameStart, tag.nameEnd, 'template')) return 'template';
  if (len === 3 && equalsAsciiIgnoreCaseRange(html, tag.nameStart, tag.nameEnd, 'svg')) return 'svg';
  if (len === 6 && equalsAsciiIgnoreCaseRange(html, tag.nameStart, tag.nameEnd, 'iframe')) return 'iframe';
  return null;
}

/**
 * Extracts raw contents of all `<script type="application/ld+json">...</script>` blocks in O(N) time.
 * Skips HTML comments and stops cleanly if an unclosed `<script>` tag reaches EOF.
 */
export function extractJsonLdScriptContents(html: string): string[] {
  const contents: string[] = [];
  const len = html.length;
  const tag = createCursorTag();
  let pos = 0;

  while (pos < len) {
    const lt = html.indexOf('<', pos);
    if (lt === -1) break;

    readTagInto(html, lt, tag);
    if (tag.kind === 'text') {
      pos = lt + 1;
      continue;
    }

    if (tag.kind === 'open' && !tag.selfClosing) {
      const rawTag = matchRawTextTagName(html, tag);
      if (rawTag === 'script') {
        const close = findClosingRawTag(html, tag.end, 'script');
        if (!close) break;

        if (containsAsciiIgnoreCaseInRange(html, tag.attrsStart, tag.attrsEnd, 'ld+json')) {
          const attrs = parseAttributesRange(html, tag.attrsStart, tag.attrsEnd);
          const mimeType = (attrs.type ?? '').split(';')[0]?.trim().toLowerCase();
          if (mimeType === 'application/ld+json') {
            contents.push(html.slice(tag.end, close.start));
          }
        }
        pos = close.end;
        continue;
      }

      if (rawTag !== null) {
        const close = findClosingRawTag(html, tag.end, rawTag);
        if (!close) break;
        pos = close.end;
        continue;
      }
    }

    pos = tag.end;
  }

  return contents;
}

interface VisibleStackFrame {
  tag: string;
  skipTriggered: boolean;
}

/**
 * Strips `<head>`, `<title>`, `<script>`, `<style>`, `<noscript>`, `<template>`, `<svg>`,
 * `<iframe>`, HTML comments, hidden elements (`hidden`, `display:none`, `visibility:hidden`),
 * and all HTML tags in O(N) time, then decodes HTML entities in a single pass.
 *
 * Only pushes stack frames while inside an active skipped subtree so normal open/unclosed
 * content tags incur zero stack/Map allocations.
 */
export function extractVisibleTextLinear(html: string): string {
  const len = html.length;
  if (len === 0) return '';

  const chunks: string[] = [];
  const skipStack: VisibleStackFrame[] = [];
  const skipTagCounts = new Map<string, number>();
  const tag = createCursorTag();
  let skipDepth = 0;
  let lastWasSpace = true;
  let pos = 0;

  const appendSpaceIfNeeded = (): void => {
    if (!lastWasSpace) {
      chunks.push(' ');
      lastWasSpace = true;
    }
  };

  const appendVisibleSlice = (slice: string): void => {
    if (!slice || skipDepth > 0) return;
    const decoded = decodeHtmlEntities(slice);
    const collapsed = decoded.replace(/\s+/g, ' ');
    if (!collapsed) return;

    if (collapsed === ' ') {
      appendSpaceIfNeeded();
      return;
    }

    const text = collapsed.startsWith(' ') && lastWasSpace ? collapsed.slice(1) : collapsed;
    if (!text) return;

    chunks.push(text);
    lastWasSpace = text.endsWith(' ');
  };

  const popSkipFrame = (): void => {
    const frame = skipStack.pop();
    if (!frame) return;
    const prev = skipTagCounts.get(frame.tag) ?? 0;
    if (prev <= 1) skipTagCounts.delete(frame.tag);
    else skipTagCounts.set(frame.tag, prev - 1);
    if (frame.skipTriggered) {
      skipDepth = Math.max(0, skipDepth - 1);
    }
  };

  const closeSkippedThrough = (targetTag: string): void => {
    if ((skipTagCounts.get(targetTag) ?? 0) === 0) return;
    while (skipStack.length > 0) {
      const top = skipStack[skipStack.length - 1]!;
      popSkipFrame();
      if (top.tag === targetTag) break;
    }
  };

  while (pos < len) {
    const lt = html.indexOf('<', pos);
    if (lt === -1) {
      if (skipDepth === 0) {
        appendVisibleSlice(html.slice(pos));
      }
      break;
    }

    if (lt > pos && skipDepth === 0) {
      appendVisibleSlice(html.slice(pos, lt));
    }

    readTagInto(html, lt, tag);
    if (tag.kind === 'text') {
      appendVisibleSlice('<');
      pos = lt + 1;
      continue;
    }

    if (tag.kind === 'comment' || tag.kind === 'decl') {
      if (skipDepth === 0) appendSpaceIfNeeded();
      pos = tag.end;
      continue;
    }

    if (tag.kind === 'close') {
      if (skipDepth > 0 && skipTagCounts.size > 0) {
        const closeTag = getTagNameLower(html, tag);
        closeSkippedThrough(closeTag);
      }
      if (skipDepth === 0) {
        appendSpaceIfNeeded();
      }
      pos = tag.end;
      continue;
    }

    // Opening tag
    if (skipDepth > 0 && tagNameEquals(html, tag, 'body')) {
      closeSkippedThrough('title');
      closeSkippedThrough('head');
    }

    if (!tag.selfClosing) {
      const rawTag = matchRawTextTagName(html, tag);
      if (rawTag !== null) {
        const close = findClosingRawTag(html, tag.end, rawTag);
        if (!close) break;
        if (skipDepth === 0) appendSpaceIfNeeded();
        pos = close.end;
        continue;
      }
    }

    const nonVisibleName = !tag.selfClosing ? matchNonVisibleContainerName(html, tag) : null;
    const hiddenTriggered =
      !tag.selfClosing &&
      nonVisibleName === null &&
      hasHiddenOrHiddenStyleInRange(html, tag.attrsStart, tag.attrsEnd);
    const triggersSkip = nonVisibleName !== null || hiddenTriggered;

    if (skipDepth === 0 && !triggersSkip) {
      // Fast path for normal visible/void tags: zero stack allocations
      appendSpaceIfNeeded();
      pos = tag.end;
      continue;
    }

    const tagName = nonVisibleName ?? getTagNameLower(html, tag);
    if (!tag.selfClosing && !VOID_ELEMENTS.has(tagName)) {
      if (skipDepth === 0) {
        appendSpaceIfNeeded();
      }
      if (triggersSkip) {
        skipDepth++;
      }
      skipStack.push({ tag: tagName, skipTriggered: triggersSkip });
      skipTagCounts.set(tagName, (skipTagCounts.get(tagName) ?? 0) + 1);
    } else if (skipDepth === 0) {
      appendSpaceIfNeeded();
    }

    pos = tag.end;
  }

  return chunks.join('').trim();
}

export interface BalancedRange {
  selector: string;
  innerStart: number;
  innerEnd: number;
}

/**
 * Finds the primary content container (`main`, `[role="main"]`, `article`, `body`)
 * in a single O(N) pass with balanced nested tag matching and zero allocations for normal content tags.
 */
export function extractMainContentLinear(html: string): { content: string; selector: string } {
  const len = html.length;
  interface ContainerFrame {
    tag: string;
    innerStart: number;
    roleMainSelector?: string;
    skipTriggered: boolean;
    wasSkipped: boolean;
  }

  const stack: ContainerFrame[] = [];
  const tagCounts = new Map<string, number>();
  const tag = createCursorTag();
  let skipDepth = 0;

  let mainMatch: BalancedRange | null = null;
  let roleMainMatch: BalancedRange | null = null;
  let articleMatch: BalancedRange | null = null;
  let bodyMatch: BalancedRange | null = null;

  const popFrame = (): ContainerFrame | undefined => {
    const f = stack.pop();
    if (!f) return undefined;
    const prev = tagCounts.get(f.tag) ?? 0;
    if (prev <= 1) tagCounts.delete(f.tag);
    else tagCounts.set(f.tag, prev - 1);
    if (f.skipTriggered) skipDepth = Math.max(0, skipDepth - 1);
    return f;
  };

  let pos = 0;
  while (pos < len) {
    const lt = html.indexOf('<', pos);
    if (lt === -1) break;

    readTagInto(html, lt, tag);
    if (tag.kind === 'text') {
      pos = lt + 1;
      continue;
    }

    if (tag.kind === 'comment' || tag.kind === 'decl') {
      pos = tag.end;
      continue;
    }

    if (tag.kind === 'close') {
      if (tagCounts.size > 0) {
        const closeName = getTagNameLower(html, tag);
        if ((tagCounts.get(closeName) ?? 0) > 0) {
          while (stack.length > 0) {
            const popped = popFrame()!;
            if (!popped.wasSkipped && !popped.skipTriggered) {
              if (popped.tag === 'main' && !mainMatch && (tagCounts.get('main') ?? 0) === 0) {
                mainMatch = { selector: 'main', innerStart: popped.innerStart, innerEnd: tag.start };
              } else if (popped.roleMainSelector && !roleMainMatch) {
                roleMainMatch = {
                  selector: popped.roleMainSelector,
                  innerStart: popped.innerStart,
                  innerEnd: tag.start,
                };
              } else if (
                popped.tag === 'article' &&
                !articleMatch &&
                (tagCounts.get('article') ?? 0) === 0
              ) {
                articleMatch = {
                  selector: 'article',
                  innerStart: popped.innerStart,
                  innerEnd: tag.start,
                };
              } else if (popped.tag === 'body' && !bodyMatch && (tagCounts.get('body') ?? 0) === 0) {
                bodyMatch = { selector: 'body', innerStart: popped.innerStart, innerEnd: tag.start };
              }
            }
            if (popped.tag === closeName) break;
          }
        }
      }
      pos = tag.end;
      continue;
    }

    if (skipDepth > 0 && tagNameEquals(html, tag, 'body')) {
      while ((tagCounts.get('title') ?? 0) > 0 && stack.length > 0) popFrame();
      while ((tagCounts.get('head') ?? 0) > 0 && stack.length > 0) popFrame();
    }

    if (!tag.selfClosing) {
      const rawTag = matchRawTextTagName(html, tag);
      if (rawTag !== null) {
        const close = findClosingRawTag(html, tag.end, rawTag);
        if (!close) break;
        pos = close.end;
        continue;
      }
    }

    if (!tag.selfClosing) {
      const isMain = tagNameEquals(html, tag, 'main');
      const isArticle = !isMain && tagNameEquals(html, tag, 'article');
      const isBody = !isMain && !isArticle && tagNameEquals(html, tag, 'body');
      const nonVis = !isMain && !isArticle && !isBody ? matchNonVisibleContainerName(html, tag) : null;

      let hiddenOrRole = false;
      if (
        !isMain &&
        !isArticle &&
        !isBody &&
        nonVis === null &&
        tag.attrsEnd > tag.attrsStart
      ) {
        hiddenOrRole =
          containsAsciiIgnoreCaseInRange(html, tag.attrsStart, tag.attrsEnd, 'hidden') ||
          containsAsciiIgnoreCaseInRange(html, tag.attrsStart, tag.attrsEnd, 'style') ||
          containsAsciiIgnoreCaseInRange(html, tag.attrsStart, tag.attrsEnd, 'role');
      }

      if (skipDepth === 0 && !isMain && !isArticle && !isBody && nonVis === null && !hiddenOrRole) {
        pos = tag.end;
        continue;
      }

      let skipTriggered = nonVis !== null;
      let roleMainSelector: string | undefined;
      let tagLower = isMain ? 'main' : isArticle ? 'article' : isBody ? 'body' : nonVis;

      if (hiddenOrRole || ((isMain || isArticle || isBody) && tag.attrsEnd > tag.attrsStart)) {
        const attrs = parseAttributesRange(html, tag.attrsStart, tag.attrsEnd);
        if (attrs.hidden || attrs.styleHidden) {
          skipTriggered = true;
        }
        if (skipDepth === 0 && !skipTriggered && attrs.role?.toLowerCase() === 'main') {
          tagLower = tagLower ?? getTagNameLower(html, tag);
          roleMainSelector = `${tagLower}[role="main"]`;
        }
      }

      tagLower = tagLower ?? getTagNameLower(html, tag);
      const trackFrame =
        skipDepth > 0 || skipTriggered || isMain || isArticle || isBody || roleMainSelector !== undefined;

      if (trackFrame && !VOID_ELEMENTS.has(tagLower)) {
        const wasSkipped = skipDepth > 0;
        if (skipTriggered) skipDepth++;
        stack.push({
          tag: tagLower,
          innerStart: tag.end,
          roleMainSelector: !wasSkipped && !skipTriggered ? roleMainSelector : undefined,
          skipTriggered,
          wasSkipped,
        });
        tagCounts.set(tagLower, (tagCounts.get(tagLower) ?? 0) + 1);
      }
    }

    pos = tag.end;
  }

  const chosen = mainMatch ?? roleMainMatch ?? articleMatch ?? bodyMatch;
  if (chosen) {
    const content = html.slice(chosen.innerStart, chosen.innerEnd);
    if (content) {
      return { content, selector: chosen.selector };
    }
  }

  return { content: html, selector: 'html' };
}

export interface SuspenseChunkMatch {
  kind: 'div' | 'template';
  id: string;
  innerHtml: string;
}

/**
 * Extracts Next.js App Router streaming suspense blocks (`<div hidden id="S:...">` and
 * `<template id="B:...">`) using balanced tag-depth counting in O(N) time.
 */
export function extractSuspenseChunksLinear(html: string): SuspenseChunkMatch[] {
  const results: SuspenseChunkMatch[] = [];
  const len = html.length;
  const tag = createCursorTag();
  let pos = 0;

  let activeDiv: { id: string; innerStart: number; depth: number } | null = null;
  let activeTemplate: { id: string; innerStart: number; depth: number } | null = null;

  while (pos < len) {
    const lt = html.indexOf('<', pos);
    if (lt === -1) break;

    readTagInto(html, lt, tag);
    if (tag.kind === 'text') {
      pos = lt + 1;
      continue;
    }

    if (tag.kind === 'comment' || tag.kind === 'decl') {
      pos = tag.end;
      continue;
    }

    if (tag.kind === 'open' && !tag.selfClosing) {
      const rawTag = matchRawTextTagName(html, tag);
      if (rawTag !== null) {
        const close = findClosingRawTag(html, tag.end, rawTag);
        if (!close) break;
        pos = close.end;
        continue;
      }

      if (tagNameEquals(html, tag, 'div')) {
        if (activeDiv) {
          activeDiv.depth++;
        } else if (
          containsAsciiIgnoreCaseInRange(html, tag.attrsStart, tag.attrsEnd, 'hidden') &&
          containsAsciiIgnoreCaseInRange(html, tag.attrsStart, tag.attrsEnd, 's:')
        ) {
          const attrs = parseAttributesRange(html, tag.attrsStart, tag.attrsEnd);
          if (attrs.hidden && attrs.id && attrs.id.startsWith('S:') && attrs.id.length > 2) {
            activeDiv = {
              id: attrs.id.slice(2),
              innerStart: tag.end,
              depth: 1,
            };
          }
        }
      } else if (tagNameEquals(html, tag, 'template')) {
        if (activeTemplate) {
          activeTemplate.depth++;
        } else if (containsAsciiIgnoreCaseInRange(html, tag.attrsStart, tag.attrsEnd, 'b:')) {
          const attrs = parseAttributesRange(html, tag.attrsStart, tag.attrsEnd);
          if (attrs.id && attrs.id.startsWith('B:') && attrs.id.length > 2) {
            activeTemplate = {
              id: attrs.id.slice(2),
              innerStart: tag.end,
              depth: 1,
            };
          }
        }
      }
    } else if (tag.kind === 'close') {
      if (activeDiv && tagNameEquals(html, tag, 'div')) {
        activeDiv.depth--;
        if (activeDiv.depth === 0) {
          results.push({
            kind: 'div',
            id: activeDiv.id,
            innerHtml: html.slice(activeDiv.innerStart, tag.start),
          });
          activeDiv = null;
        }
      } else if (activeTemplate && tagNameEquals(html, tag, 'template')) {
        activeTemplate.depth--;
        if (activeTemplate.depth === 0) {
          results.push({
            kind: 'template',
            id: activeTemplate.id,
            innerHtml: html.slice(activeTemplate.innerStart, tag.start),
          });
          activeTemplate = null;
        }
      }
    }

    pos = tag.end;
  }

  return results;
}

export interface ExtractedVisibleElement {
  tag: string;
  id?: string;
  className?: string;
  text: string;
}

/**
 * Extracts non-empty visible HTML elements in a single O(N) pass using an
 * incremental visible-text buffer so nested/unclosed tags never degrade to O(N^2).
 */
export function extractVisibleElementsLinear(html: string): ExtractedVisibleElement[] {
  const len = html.length;
  if (len === 0) return [];

  interface ElementFrame {
    tag: string;
    id?: string;
    className?: string;
    textStart: number;
    skipTriggered: boolean;
    slotIndex: number;
  }

  const stack: ElementFrame[] = [];
  const tagCounts = new Map<string, number>();
  const pendingSlots: Array<{
    tag: string;
    id?: string;
    className?: string;
    textStart: number;
    textEnd: number;
  } | null> = [];

  const textChunks: string[] = [];
  const tag = createCursorTag();
  let textBufLen = 0;
  let lastWasSpace = true;
  let skipDepth = 0;
  let pos = 0;

  const pushTextChunk = (s: string): void => {
    if (!s) return;
    textChunks.push(s);
    textBufLen += s.length;
  };

  const appendSpaceIfNeeded = (): void => {
    if (!lastWasSpace) {
      pushTextChunk(' ');
      lastWasSpace = true;
    }
  };

  const appendVisibleSlice = (slice: string): void => {
    if (!slice || skipDepth > 0) return;
    const decoded = decodeHtmlEntities(slice);
    const collapsed = decoded.replace(/\s+/g, ' ');
    if (!collapsed) return;

    if (collapsed === ' ') {
      appendSpaceIfNeeded();
      return;
    }

    const text = collapsed.startsWith(' ') && lastWasSpace ? collapsed.slice(1) : collapsed;
    if (!text) return;

    pushTextChunk(text);
    lastWasSpace = text.endsWith(' ');
  };

  const popFrame = (): ElementFrame | undefined => {
    const f = stack.pop();
    if (!f) return undefined;
    const prev = tagCounts.get(f.tag) ?? 0;
    if (prev <= 1) tagCounts.delete(f.tag);
    else tagCounts.set(f.tag, prev - 1);
    if (f.skipTriggered) skipDepth = Math.max(0, skipDepth - 1);
    return f;
  };

  while (pos < len) {
    const lt = html.indexOf('<', pos);
    if (lt === -1) {
      if (skipDepth === 0) appendVisibleSlice(html.slice(pos));
      break;
    }

    if (lt > pos && skipDepth === 0) {
      appendVisibleSlice(html.slice(pos, lt));
    }

    readTagInto(html, lt, tag);
    if (tag.kind === 'text') {
      appendVisibleSlice('<');
      pos = lt + 1;
      continue;
    }

    if (tag.kind === 'comment' || tag.kind === 'decl') {
      if (skipDepth === 0) appendSpaceIfNeeded();
      pos = tag.end;
      continue;
    }

    if (tag.kind === 'close') {
      if (tagCounts.size > 0) {
        const closeTag = getTagNameLower(html, tag);
        if ((tagCounts.get(closeTag) ?? 0) > 0) {
          while (stack.length > 0) {
            const popped = popFrame()!;
            if (popped.slotIndex !== -1 && textBufLen > popped.textStart) {
              pendingSlots[popped.slotIndex] = {
                tag: popped.tag,
                id: popped.id,
                className: popped.className,
                textStart: popped.textStart,
                textEnd: Math.min(textBufLen, popped.textStart + 400),
              };
            }
            if (popped.tag === closeTag) break;
          }
        }
      }
      if (skipDepth === 0) appendSpaceIfNeeded();
      pos = tag.end;
      continue;
    }

    if (!tag.selfClosing) {
      const rawTag = matchRawTextTagName(html, tag);
      if (rawTag !== null) {
        const close = findClosingRawTag(html, tag.end, rawTag);
        if (!close) break;
        if (skipDepth === 0) appendSpaceIfNeeded();
        pos = close.end;
        continue;
      }
    }

    const tagName = getTagNameLower(html, tag);
    if (!tag.selfClosing && !VOID_ELEMENTS.has(tagName)) {
      const wasSkipped = skipDepth > 0;
      if (!wasSkipped) {
        appendSpaceIfNeeded();
      }

      let id: string | undefined;
      let className: string | undefined;
      let skipTriggered = NON_VISIBLE_CONTAINERS.has(tagName);

      if (tag.attrsEnd > tag.attrsStart) {
        const mayNeedAttrs =
          containsAsciiIgnoreCaseInRange(html, tag.attrsStart, tag.attrsEnd, 'id') ||
          containsAsciiIgnoreCaseInRange(html, tag.attrsStart, tag.attrsEnd, 'class') ||
          containsAsciiIgnoreCaseInRange(html, tag.attrsStart, tag.attrsEnd, 'hidden') ||
          containsAsciiIgnoreCaseInRange(html, tag.attrsStart, tag.attrsEnd, 'style');
        if (mayNeedAttrs) {
          const attrs = parseAttributesRange(html, tag.attrsStart, tag.attrsEnd);
          id = attrs.id;
          className = attrs.className;
          if (attrs.hidden || attrs.styleHidden) {
            skipTriggered = true;
          }
        }
      }

      if (skipTriggered) skipDepth++;

      let slotIndex = -1;
      if (!wasSkipped && !skipTriggered && !NON_ELEMENT_CONTAINER_TAGS.has(tagName)) {
        slotIndex = pendingSlots.length;
        pendingSlots.push(null);
      }

      stack.push({
        tag: tagName,
        id,
        className,
        textStart: textBufLen,
        skipTriggered,
        slotIndex,
      });
      tagCounts.set(tagName, (tagCounts.get(tagName) ?? 0) + 1);
    } else if (skipDepth === 0) {
      appendSpaceIfNeeded();
    }

    pos = tag.end;
  }

  const fullText = textChunks.join('');
  const out: ExtractedVisibleElement[] = [];

  for (const slot of pendingSlots) {
    if (!slot) continue;
    const rawSlice = fullText.slice(slot.textStart, slot.textEnd).trim();
    if (rawSlice.length > 0) {
      out.push({
        tag: slot.tag,
        id: slot.id,
        className: slot.className,
        text: rawSlice,
      });
    }
  }

  return out;
}

/**
 * Extracts normalized visible text of the first non-hidden `<h1>` in O(N) time.
 */
export function extractFirstH1TextLinear(html: string): string | null {
  const len = html.length;
  const tag = createCursorTag();
  let pos = 0;
  let skipDepth = 0;
  const openStack: Array<{ tag: string; skipTriggered: boolean }> = [];
  const tagCounts = new Map<string, number>();

  const popFrame = () => {
    const f = openStack.pop();
    if (!f) return undefined;
    const prev = tagCounts.get(f.tag) ?? 0;
    if (prev <= 1) tagCounts.delete(f.tag);
    else tagCounts.set(f.tag, prev - 1);
    if (f.skipTriggered) skipDepth = Math.max(0, skipDepth - 1);
    return f;
  };

  while (pos < len) {
    const lt = html.indexOf('<', pos);
    if (lt === -1) break;

    readTagInto(html, lt, tag);
    if (tag.kind === 'text') {
      pos = lt + 1;
      continue;
    }

    if (tag.kind === 'comment' || tag.kind === 'decl') {
      pos = tag.end;
      continue;
    }

    if (tag.kind === 'close') {
      if (skipDepth > 0) {
        const closeTag = getTagNameLower(html, tag);
        if ((tagCounts.get(closeTag) ?? 0) > 0) {
          while (openStack.length > 0) {
            const popped = popFrame()!;
            if (popped.tag === closeTag) break;
          }
        }
      }
      pos = tag.end;
      continue;
    }

    if (skipDepth > 0 && tagNameEquals(html, tag, 'body')) {
      while ((tagCounts.get('title') ?? 0) > 0 && openStack.length > 0) popFrame();
      while ((tagCounts.get('head') ?? 0) > 0 && openStack.length > 0) popFrame();
    }

    if (!tag.selfClosing) {
      const rawTag = matchRawTextTagName(html, tag);
      if (rawTag !== null) {
        const close = findClosingRawTag(html, tag.end, rawTag);
        if (!close) break;
        pos = close.end;
        continue;
      }
    }

    if (!tag.selfClosing) {
      const nonVis = matchNonVisibleContainerName(html, tag);
      const isHidden = nonVis !== null || hasHiddenOrHiddenStyleInRange(html, tag.attrsStart, tag.attrsEnd);

      if (tagNameEquals(html, tag, 'h1') && skipDepth === 0 && !isHidden) {
        const innerCursor = createCursorTag();
        let h1Depth = 1;
        let scanPos = tag.end;
        while (scanPos < len) {
          const nextLt = html.indexOf('<', scanPos);
          if (nextLt === -1) break;
          readTagInto(html, nextLt, innerCursor);
          if (innerCursor.kind === 'text') {
            scanPos = nextLt + 1;
            continue;
          }
          if (innerCursor.kind === 'open' && !innerCursor.selfClosing) {
            const rawInner = matchRawTextTagName(html, innerCursor);
            if (rawInner !== null) {
              const close = findClosingRawTag(html, innerCursor.end, rawInner);
              if (!close) break;
              scanPos = close.end;
              continue;
            }
            if (tagNameEquals(html, innerCursor, 'h1')) {
              h1Depth++;
            }
          } else if (innerCursor.kind === 'close' && tagNameEquals(html, innerCursor, 'h1')) {
            h1Depth--;
            if (h1Depth === 0) {
              const visible = extractVisibleTextLinear(html.slice(tag.end, innerCursor.start));
              return visible.length > 0 ? visible : null;
            }
          }
          scanPos = innerCursor.end;
        }
        return null;
      }

      if (skipDepth > 0 || isHidden) {
        const tagName = nonVis ?? getTagNameLower(html, tag);
        if (!VOID_ELEMENTS.has(tagName)) {
          if (isHidden) skipDepth++;
          openStack.push({ tag: tagName, skipTriggered: isHidden });
          tagCounts.set(tagName, (tagCounts.get(tagName) ?? 0) + 1);
        }
      }
    }

    pos = tag.end;
  }

  return null;
}

export interface RawDiffAnalysis {
  rawVisibleFullText: string;
  rawMainText: string;
  mainContainerSelector: string;
  suspenseChunks: SuspenseChunkMatch[];
}

/**
 * Single-pass O(N) raw HTML analyzer for `diffDualDOM`: simultaneously extracts
 * Suspense trap chunks (balanced nested `<div>` / `<template>`), primary
 * container visible text, and full-page stripped visible text in one scan.
 */
export function analyzeRawHtmlForDiffLinear(html: string): RawDiffAnalysis {
  const len = html.length;
  if (len === 0) {
    return {
      rawVisibleFullText: '',
      rawMainText: '',
      mainContainerSelector: 'html',
      suspenseChunks: [],
    };
  }

  interface Frame {
    tag: string;
    roleMainSelector?: string;
    skipTriggered: boolean;
    wasSkipped: boolean;
    textStart: number;
  }

  const stack: Frame[] = [];
  const tagCounts = new Map<string, number>();
  const chunks: string[] = [];
  const suspenseChunks: SuspenseChunkMatch[] = [];
  const tag = createCursorTag();

  let textBufLen = 0;
  let lastWasSpace = true;
  let skipDepth = 0;
  let pos = 0;

  interface MatchedRange {
    selector: string;
    textStart: number;
    textEnd: number;
  }

  const matches: {
    main: MatchedRange | null;
    roleMain: MatchedRange | null;
    article: MatchedRange | null;
    body: MatchedRange | null;
  } = {
    main: null,
    roleMain: null,
    article: null,
    body: null,
  };

  let activeDiv: { id: string; innerStart: number; depth: number } | null = null;
  let activeTemplate: { id: string; innerStart: number; depth: number } | null = null;
  const mayHaveAttrsOfInterest = /hidden|style|role/i.test(html);

  const pushChunk = (s: string): void => {
    chunks.push(s);
    textBufLen += s.length;
  };

  const appendSpaceIfNeeded = (): void => {
    if (!lastWasSpace) {
      pushChunk(' ');
      lastWasSpace = true;
    }
  };

  const appendVisibleSlice = (slice: string): void => {
    if (!slice || skipDepth > 0) return;
    const decoded = decodeHtmlEntities(slice);
    const collapsed = decoded.replace(/\s+/g, ' ');
    if (!collapsed) return;

    if (collapsed === ' ') {
      appendSpaceIfNeeded();
      return;
    }

    const text = collapsed.startsWith(' ') && lastWasSpace ? collapsed.slice(1) : collapsed;
    if (!text) return;

    pushChunk(text);
    lastWasSpace = text.endsWith(' ');
  };

  const popFrame = (): Frame | undefined => {
    const f = stack.pop();
    if (!f) return undefined;
    const prev = tagCounts.get(f.tag) ?? 0;
    if (prev <= 1) tagCounts.delete(f.tag);
    else tagCounts.set(f.tag, prev - 1);
    if (f.skipTriggered) skipDepth = Math.max(0, skipDepth - 1);
    return f;
  };

  const closeThrough = (targetTag: string, closeTextEnd: number): void => {
    if ((tagCounts.get(targetTag) ?? 0) === 0) return;
    while (stack.length > 0) {
      const popped = popFrame()!;
      if (!popped.wasSkipped && !popped.skipTriggered) {
        if (popped.tag === 'main' && !matches.main && (tagCounts.get('main') ?? 0) === 0) {
          matches.main = { selector: 'main', textStart: popped.textStart, textEnd: closeTextEnd };
        } else if (popped.roleMainSelector && !matches.roleMain) {
          matches.roleMain = {
            selector: popped.roleMainSelector,
            textStart: popped.textStart,
            textEnd: closeTextEnd,
          };
        } else if (popped.tag === 'article' && !matches.article && (tagCounts.get('article') ?? 0) === 0) {
          matches.article = { selector: 'article', textStart: popped.textStart, textEnd: closeTextEnd };
        } else if (popped.tag === 'body' && !matches.body && (tagCounts.get('body') ?? 0) === 0) {
          matches.body = { selector: 'body', textStart: popped.textStart, textEnd: closeTextEnd };
        }
      }
      if (popped.tag === targetTag) break;
    }
  };

  while (pos < len) {
    const lt = html.indexOf('<', pos);
    if (lt === -1) {
      if (skipDepth === 0) appendVisibleSlice(html.slice(pos));
      break;
    }

    if (lt > pos && skipDepth === 0) {
      appendVisibleSlice(html.slice(pos, lt));
    }

    readTagInto(html, lt, tag);
    if (tag.kind === 'text') {
      appendVisibleSlice('<');
      pos = lt + 1;
      continue;
    }

    if (tag.kind === 'comment' || tag.kind === 'decl') {
      if (skipDepth === 0) appendSpaceIfNeeded();
      pos = tag.end;
      continue;
    }

    if (tag.kind === 'close') {
      if (activeDiv && tagNameEquals(html, tag, 'div')) {
        activeDiv.depth--;
        if (activeDiv.depth === 0) {
          suspenseChunks.push({
            kind: 'div',
            id: activeDiv.id,
            innerHtml: html.slice(activeDiv.innerStart, tag.start),
          });
          activeDiv = null;
        }
      } else if (activeTemplate && tagNameEquals(html, tag, 'template')) {
        activeTemplate.depth--;
        if (activeTemplate.depth === 0) {
          suspenseChunks.push({
            kind: 'template',
            id: activeTemplate.id,
            innerHtml: html.slice(activeTemplate.innerStart, tag.start),
          });
          activeTemplate = null;
        }
      }

      if (tagCounts.size > 0) {
        const closeName = getTagNameLower(html, tag);
        closeThrough(closeName, textBufLen);
      }
      if (skipDepth === 0) appendSpaceIfNeeded();
      pos = tag.end;
      continue;
    }

    if (skipDepth > 0 && tagNameEquals(html, tag, 'body')) {
      closeThrough('title', textBufLen);
      closeThrough('head', textBufLen);
    }

    if (!tag.selfClosing) {
      const nameLen = tag.nameEnd - tag.nameStart;
      if (skipDepth === 0 && !mayHaveAttrsOfInterest && (nameLen < 3 || nameLen > 8)) {
        appendSpaceIfNeeded();
        pos = tag.end;
        continue;
      }

      const rawTag =
        nameLen === 5 || nameLen === 6 || nameLen === 8 ? matchRawTextTagName(html, tag) : null;
      if (rawTag !== null) {
        const close = findClosingRawTag(html, tag.end, rawTag);
        if (!close) break;
        if (skipDepth === 0) appendSpaceIfNeeded();
        pos = close.end;
        continue;
      }

      const isDiv = nameLen === 3 && tagNameEquals(html, tag, 'div');
      const nonVis = !isDiv && nameLen >= 3 && nameLen <= 8 ? matchNonVisibleContainerName(html, tag) : null;
      const isMain = !isDiv && nonVis === null && nameLen === 4 && tagNameEquals(html, tag, 'main');
      const isArticle = !isDiv && nonVis === null && !isMain && nameLen === 7 && tagNameEquals(html, tag, 'article');
      const isBody = !isDiv && nonVis === null && !isMain && !isArticle && nameLen === 4 && tagNameEquals(html, tag, 'body');

      if (isDiv && activeDiv) {
        activeDiv.depth++;
      } else if (nonVis === 'template' && activeTemplate) {
        activeTemplate.depth++;
      }

      const needId = isDiv || nonVis === 'template';
      const quick =
        mayHaveAttrsOfInterest || needId
          ? parseAttributesQuick(html, tag.attrsStart, tag.attrsEnd, needId, skipDepth === 0 && mayHaveAttrsOfInterest)
          : null;

      if (isDiv && !activeDiv && quick?.hidden && quick.id && quick.id.startsWith('S:') && quick.id.length > 2) {
        activeDiv = { id: quick.id.slice(2), innerStart: tag.end, depth: 1 };
      } else if (
        nonVis === 'template' &&
        !activeTemplate &&
        quick?.id &&
        quick.id.startsWith('B:') &&
        quick.id.length > 2
      ) {
        activeTemplate = { id: quick.id.slice(2), innerStart: tag.end, depth: 1 };
      }

      const triggersSkip = nonVis !== null || (quick !== null && (quick.hidden || quick.styleHidden));
      const roleMainSelector =
        skipDepth === 0 && !triggersSkip && quick?.role?.toLowerCase() === 'main'
          ? `${getTagNameLower(html, tag)}[role="main"]`
          : undefined;

      const needsFrame =
        skipDepth > 0 || triggersSkip || isMain || isArticle || isBody || roleMainSelector !== undefined;

      if (!needsFrame) {
        appendSpaceIfNeeded();
        pos = tag.end;
        continue;
      }

      const tagName =
        isDiv
          ? 'div'
          : nonVis ?? (isMain ? 'main' : isArticle ? 'article' : isBody ? 'body' : getTagNameLower(html, tag));
      if (!VOID_ELEMENTS.has(tagName)) {
        if (skipDepth === 0) appendSpaceIfNeeded();
        const wasSkipped = skipDepth > 0;
        if (triggersSkip) skipDepth++;
        stack.push({
          tag: tagName,
          roleMainSelector: !wasSkipped && !triggersSkip ? roleMainSelector : undefined,
          skipTriggered: triggersSkip,
          wasSkipped,
          textStart: textBufLen,
        });
        tagCounts.set(tagName, (tagCounts.get(tagName) ?? 0) + 1);
      } else if (skipDepth === 0) {
        appendSpaceIfNeeded();
      }
    } else if (skipDepth === 0) {
      appendSpaceIfNeeded();
    }

    pos = tag.end;
  }

  const joined = chunks.join('');
  const rawVisibleFullText = joined.trim();
  const chosen = matches.main ?? matches.roleMain ?? matches.article ?? matches.body;

  if (chosen) {
    const rawMainText = joined.slice(chosen.textStart, chosen.textEnd).trim();
    if (rawMainText.length > 0 || rawVisibleFullText.length === 0) {
      return {
        rawVisibleFullText,
        rawMainText,
        mainContainerSelector: chosen.selector,
        suspenseChunks,
      };
    }
  }

  return {
    rawVisibleFullText,
    rawMainText: rawVisibleFullText,
    mainContainerSelector: 'html',
    suspenseChunks,
  };
}
