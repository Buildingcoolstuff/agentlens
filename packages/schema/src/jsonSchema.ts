import { AvailabilitySchema } from './offerings.js';
import {
  NcsModalitySchema,
  NegativeConstraintSchemaV1,
  type NegativeConstraintSchemaV1Type,
} from './ncs.js';
import { FactsConfigSchema, type FactsConfig } from './config.js';

export const JSON_SCHEMA_DRAFT_2020_12 = 'https://json-schema.org/draft/2020-12/schema';

export interface JsonSchemaDocument {
  $schema: string;
  $id: string;
  title: string;
  description: string;
  type: 'object';
  additionalProperties: boolean;
  required: string[];
  properties: Record<string, unknown>;
  $defs: Record<string, unknown>;
  examples?: unknown[];
}

export interface OpenApiSchemaDocument {
  openapi: '3.1.0';
  jsonSchemaDialect: string;
  info: {
    title: string;
    version: string;
    description: string;
    license: { name: string; identifier: string };
  };
  servers: Array<{ url: string; description: string }>;
  paths: Record<string, unknown>;
  components: {
    schemas: Record<string, unknown>;
  };
}

export type ExportSchemaTarget = 'ncs' | 'facts';

export interface ExportJsonSchemaOptions {
  target?: ExportSchemaTarget;
  id?: string;
  ncsConfig?: Partial<NegativeConstraintSchemaV1Type>;
  factsConfig?: Partial<FactsConfig>;
}

const ISO_DATE_PATTERN = '^\\d{4}-\\d{2}-\\d{2}$';
const ISO_DATE_OR_DATETIME_PATTERN =
  '^\\d{4}-\\d{2}-\\d{2}(T\\d{2}:\\d{2}:\\d{2}(\\.\\d+)?(Z|[+-]\\d{2}:\\d{2})?)?$';
const NO_BARE_PRONOUN_PATTERN =
  '^(?!(?:it|they|we|this|he|she|these|those|its|their|our|you)(?:[\\s.,;:!?\'"’)\\]]|$))';

function buildSharedDefs(): Record<string, unknown> {
  return {
    Availability: {
      type: 'string',
      enum: [...AvailabilitySchema.options],
      description: 'Schema.org product availability state.',
    },
    NcsModality: {
      type: 'string',
      enum: [...NcsModalitySchema.options],
      description: 'Machine-parseable negative capability modality.',
    },
    NcsConstraint: {
      type: 'object',
      additionalProperties: false,
      required: ['id', 'capability', 'value', 'modality', 'statement', 'asOf', 'reviewBy', 'evidence', 'aliases'],
      properties: {
        id: { type: 'string', minLength: 1, description: 'Unique constraint identifier (e.g. nc-waterproof).' },
        capability: { type: 'string', minLength: 1, description: 'Canonical capability key (e.g. waterproof).' },
        value: {
          const: false,
          type: 'boolean',
          description: 'Negative constraints must explicitly assert false.',
        },
        modality: { $ref: '#/$defs/NcsModality' },
        statement: {
          type: 'string',
          minLength: 10,
          description: 'Polarity-first or subject-first sentence stating what the product cannot do.',
        },
        scope: { type: 'string', description: 'Optional applicability scope or product line filter.' },
        asOf: {
          type: 'string',
          format: 'date',
          pattern: ISO_DATE_PATTERN,
          description: 'Verification date (YYYY-MM-DD).',
        },
        reviewBy: {
          type: 'string',
          format: 'date',
          pattern: ISO_DATE_PATTERN,
          description: 'Required review expiration date (YYYY-MM-DD). Expired entries fail CI gates.',
        },
        evidence: {
          type: 'string',
          format: 'uri',
          pattern: '^https?://',
          description: 'Authoritative http(s) documentation URL backing this boundary.',
        },
        aliases: {
          type: 'array',
          minItems: 1,
          items: { type: 'string', minLength: 1 },
          description: 'Synonyms and search phrasings watched by AgentLens guards.',
        },
      },
    },
    NcsClosedWorld: {
      type: 'object',
      additionalProperties: false,
      required: ['class', 'exhaustive', 'members', 'asOf'],
      properties: {
        class: { type: 'string', minLength: 1, description: 'Closed-world category label.' },
        exhaustive: {
          const: true,
          type: 'boolean',
          description: 'Exhaustive closed-world declarations must set exhaustive to true.',
        },
        members: {
          type: 'array',
          minItems: 1,
          items: { type: 'string', minLength: 1 },
        },
        asOf: {
          type: 'string',
          format: 'date',
          pattern: ISO_DATE_PATTERN,
        },
      },
    },
    NegativeConstraintSchemaV1: {
      type: 'object',
      additionalProperties: false,
      required: ['schemaVersion', 'constraints'],
      properties: {
        schemaVersion: {
          const: 'ncs:v1',
          type: 'string',
          default: 'ncs:v1',
        },
        constraints: {
          type: 'array',
          minItems: 1,
          items: { $ref: '#/$defs/NcsConstraint' },
        },
        closedWorld: {
          type: 'array',
          default: [],
          items: { $ref: '#/$defs/NcsClosedWorld' },
        },
      },
    },
    ReplacesEntity: {
      type: 'object',
      additionalProperties: false,
      required: ['previousName', 'retiredDate', 'reason', 'disambiguationNotice'],
      properties: {
        previousName: { type: 'string', minLength: 1 },
        retiredDate: { type: 'string', format: 'date', pattern: ISO_DATE_PATTERN },
        reason: { type: 'string', minLength: 5 },
        disambiguationNotice: { type: 'string', minLength: 10 },
      },
    },
    EntityIdentity: {
      type: 'object',
      additionalProperties: false,
      required: ['id', 'name', 'legalName', 'url', 'logo', 'foundingDate', 'countryOfOrigin', 'sameAs'],
      properties: {
        id: { type: 'string', format: 'uri', pattern: '^https?://' },
        name: { type: 'string', minLength: 1 },
        legalName: { type: 'string', minLength: 1 },
        url: { type: 'string', format: 'uri', pattern: '^https?://' },
        logo: { type: 'string', format: 'uri', pattern: '^https?://' },
        foundingDate: { type: 'string', pattern: '^\\d{4}(-\\d{2}-\\d{2})?$' },
        countryOfOrigin: { type: 'string', minLength: 2, maxLength: 2 },
        sameAs: {
          type: 'array',
          minItems: 1,
          items: { type: 'string', format: 'uri', pattern: '^https?://' },
        },
        replacesEntity: { $ref: '#/$defs/ReplacesEntity' },
      },
    },
    Offering: {
      type: 'object',
      additionalProperties: false,
      required: ['id', 'name', 'category', 'price', 'priceCurrency', 'availability', 'asOf', 'quotableSummary'],
      properties: {
        id: { type: 'string', minLength: 1 },
        name: { type: 'string', minLength: 1 },
        category: { type: 'string', minLength: 1 },
        price: { type: 'number', minimum: 0 },
        priceCurrency: { type: 'string', minLength: 3, maxLength: 3 },
        availability: { $ref: '#/$defs/Availability' },
        asOf: { type: 'string', pattern: ISO_DATE_OR_DATETIME_PATTERN },
        quotableSummary: {
          type: 'string',
          minLength: 120,
          pattern: NO_BARE_PRONOUN_PATTERN,
          description: 'Self-contained 40-60 word subject-first summary (30-70 words allowed).',
        },
        specs: {
          type: 'object',
          default: {},
          additionalProperties: {
            type: ['string', 'number', 'boolean'],
          },
        },
        url: { type: 'string', format: 'uri', pattern: '^https?://' },
        image: { type: 'string', format: 'uri', pattern: '^https?://' },
      },
    },
    SiteConfig: {
      type: 'object',
      additionalProperties: false,
      required: ['canonicalDomain'],
      properties: {
        canonicalDomain: { type: 'string', format: 'uri', pattern: '^https?://' },
        defaultLocale: { type: 'string', default: 'en-US' },
        robotsMode: { type: 'string', enum: ['strict', 'permissive'], default: 'permissive' },
      },
    },
  };
}

function isExportOptions(
  input: unknown
): input is ExportJsonSchemaOptions {
  if (!input || typeof input !== 'object') return false;
  const obj = input as Record<string, unknown>;
  return 'target' in obj || 'ncsConfig' in obj || 'factsConfig' in obj || 'id' in obj;
}

/**
 * Exports standard JSON Schema Draft 2020-12 from either an NCS v1 definition or full FactsConfig ledger.
 */
export function exportJsonSchema(
  input?: Partial<NegativeConstraintSchemaV1Type> | Partial<FactsConfig> | ExportJsonSchemaOptions
): JsonSchemaDocument {
  const defs = buildSharedDefs();

  let target: ExportSchemaTarget = 'ncs';
  let customId: string | undefined;
  let examplePayload: unknown;

  if (isExportOptions(input)) {
    target = input.target ?? (input.factsConfig ? 'facts' : 'ncs');
    customId = input.id;
    examplePayload = input.target === 'facts' ? input.factsConfig : input.ncsConfig;
  } else if (input && typeof input === 'object') {
    const obj = input as Record<string, unknown>;
    if ('entity' in obj || 'offerings' in obj || 'site' in obj) {
      target = 'facts';
      examplePayload = input;
    } else {
      target = 'ncs';
      examplePayload = input;
    }
  }

  if (target === 'facts') {
    const doc: JsonSchemaDocument = {
      $schema: JSON_SCHEMA_DRAFT_2020_12,
      $id: customId ?? 'https://agentlens.dev/schema/facts.config.v1.json',
      title: 'AgentLens facts.config.json Specification (v1.0)',
      description:
        'Canonical machine-readable entity, offering, Negative Constraint Schema (ncs:v1), and crawler policy ledger for Generative Engine Optimization (GEO).',
      type: 'object',
      additionalProperties: false,
      required: ['entity', 'offerings', 'ncs', 'site'],
      properties: {
        $schema: { type: 'string', description: 'Optional JSON Schema identifier URL.' },
        version: { const: '1.0', type: 'string', default: '1.0' },
        entity: { $ref: '#/$defs/EntityIdentity' },
        offerings: {
          type: 'array',
          minItems: 1,
          items: { $ref: '#/$defs/Offering' },
        },
        ncs: { $ref: '#/$defs/NegativeConstraintSchemaV1' },
        site: { $ref: '#/$defs/SiteConfig' },
      },
      $defs: defs,
    };

    if (examplePayload && Object.keys(examplePayload as Record<string, unknown>).length > 0) {
      doc.examples = [examplePayload];
    }
    return doc;
  }

  const ncsDefs = {
    NcsModality: defs['NcsModality'],
    NcsConstraint: defs['NcsConstraint'],
    NcsClosedWorld: defs['NcsClosedWorld'],
  };

  const doc: JsonSchemaDocument = {
    $schema: JSON_SCHEMA_DRAFT_2020_12,
    $id: customId ?? 'https://agentlens.dev/schema/ncs.v1.json',
    title: 'AgentLens Negative Constraint Schema (ncs:v1)',
    description:
      'Deterministic anti-hallucination boundary schema declaring explicit non-capabilities, review expiry dates, and closed-world sets.',
    type: 'object',
    additionalProperties: false,
    required: ['schemaVersion', 'constraints'],
    properties: {
      schemaVersion: { const: 'ncs:v1', type: 'string', default: 'ncs:v1' },
      constraints: {
        type: 'array',
        minItems: 1,
        items: { $ref: '#/$defs/NcsConstraint' },
      },
      closedWorld: {
        type: 'array',
        default: [],
        items: { $ref: '#/$defs/NcsClosedWorld' },
      },
    },
    $defs: ncsDefs,
  };

  if (examplePayload && Object.keys(examplePayload as Record<string, unknown>).length > 0) {
    doc.examples = [examplePayload];
  }
  return doc;
}

/**
 * Exports an OpenAPI 3.1.0 specification with NCS v1 parameter and payload schemas for API tooling.
 */
export function exportOpenApiSchema(
  ncsConfig?: Partial<NegativeConstraintSchemaV1Type>,
  options: { title?: string; version?: string; serverUrl?: string } = {}
): OpenApiSchemaDocument {
  const ncsJsonSchema = exportJsonSchema(ncsConfig);
  const rewrittenConstraints = JSON.parse(
    JSON.stringify(ncsJsonSchema.$defs).replace(/#\/\$defs\//g, '#/components/schemas/')
  ) as Record<string, unknown>;

  return {
    openapi: '3.1.0',
    jsonSchemaDialect: JSON_SCHEMA_DRAFT_2020_12,
    info: {
      title: options.title ?? 'AgentLens Brand Facts & NCS Verification API',
      version: options.version ?? '1.0.0',
      description:
        'OpenAPI 3.1 parameter and payload contract generated deterministically from @agentlens/schema Negative Constraint Schema (ncs:v1).',
      license: { name: 'MIT', identifier: 'MIT' },
    },
    servers: [
      {
        url: options.serverUrl ?? 'https://studio.agentlens.dev',
        description: 'AgentLens Edge Verification Endpoint',
      },
    ],
    paths: {
      '/verify-claim': {
        post: {
          operationId: 'verifyClaimAgainstNcs',
          summary: 'Verify natural language claim against Negative Constraint Schema (ncs:v1)',
          parameters: [
            {
              name: 'strict',
              in: 'query',
              required: false,
              schema: { type: 'boolean', default: true },
              description: 'Fail verification when any matching constraint is past reviewBy.',
            },
          ],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/ClaimVerificationRequest' },
              },
            },
          },
          responses: {
            '200': {
              description: 'Deterministic NCS verification result',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/ClaimVerificationResponse' },
                },
              },
            },
          },
        },
      },
    },
    components: {
      schemas: {
        ...rewrittenConstraints,
        NegativeConstraintSchemaV1: {
          type: ncsJsonSchema.type,
          additionalProperties: ncsJsonSchema.additionalProperties,
          required: ncsJsonSchema.required,
          properties: JSON.parse(
            JSON.stringify(ncsJsonSchema.properties).replace(/#\/\$defs\//g, '#/components/schemas/')
          ),
          ...(ncsJsonSchema.examples ? { examples: ncsJsonSchema.examples } : {}),
        },
        ClaimVerificationRequest: {
          type: 'object',
          additionalProperties: false,
          required: ['claim', 'ncs'],
          properties: {
            claim: {
              type: 'string',
              minLength: 1,
              description: 'Natural language claim to test against declared negative constraints.',
            },
            ncs: { $ref: '#/components/schemas/NegativeConstraintSchemaV1' },
          },
        },
        ClaimVerificationResponse: {
          type: 'object',
          additionalProperties: false,
          required: ['status', 'claim', 'reason', 'confidence'],
          properties: {
            status: { type: 'string', enum: ['supported', 'contradicted', 'unknown'] },
            claim: { type: 'string' },
            reason: { type: 'string' },
            confidence: { type: 'number', minimum: 0, maximum: 1 },
          },
        },
      },
    },
  };
}

/**
 * Validates an arbitrary payload against canonical AgentLens schema rules matching the exported Draft 2020-12 contract.
 */
export function validatePayloadAgainstSchema(
  payload: unknown,
  target: ExportSchemaTarget = 'ncs'
): { valid: boolean; errors: string[] } {
  const parsed =
    target === 'facts'
      ? FactsConfigSchema.safeParse(payload)
      : NegativeConstraintSchemaV1.safeParse(payload);

  if (parsed.success) {
    return { valid: true, errors: [] };
  }

  return {
    valid: false,
    errors: parsed.error.issues.map((issue) => {
      const p = issue.path.length > 0 ? issue.path.join('.') : '(root)';
      return `${p}: ${issue.message}`;
    }),
  };
}
