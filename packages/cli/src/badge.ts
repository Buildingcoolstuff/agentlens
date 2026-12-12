/**
 * Dynamic SVG Shield Badge Generator (badge.ts)
 *
 * Re-exports shared Shields.io badge generator from @agentlens/core.
 */

export {
  buildShieldsEndpointJson,
  generateSvgBadge,
  generateUnavailableBadge,
  getBadgeHexColor,
  getShieldsNamedColor,
  type BadgeStyle,
  type ShieldsEndpointPayload,
  type SvgBadgeOptions,
} from '@agentlens/core';
