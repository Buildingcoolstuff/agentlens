import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  JSON_SCHEMA_DRAFT_2020_12,
  exportJsonSchema,
  exportOpenApiSchema,
  validatePayloadAgainstSchema,
} from '../src/index.js';

describe('@agentlens/schema — JSON Schema 2020-12 & OpenAPI 3.1 Export', () => {
  const validNcs = {
    schemaVersion: 'ncs:v1' as const,
    constraints: [
      {
        id: 'nc-on-prem',
        capability: 'on-premise deployment',
        value: false as const,
        modality: 'does-not' as const,
        statement: 'Acme Cloud does not support air-gapped on-premise self-hosting.',
        asOf: '2026-12-01',
        reviewBy: '2027-12-01',
        evidence: 'https://acme.example.com/docs/deployment',
        aliases: ['self-hosted', 'on-prem'],
      },
    ],
  };

  it('exports valid Draft 2020-12 JSON Schema for NCS v1', () => {
    const schema = exportJsonSchema(validNcs);
    expect(schema.$schema).toBe(JSON_SCHEMA_DRAFT_2020_12);
    expect(schema.$id).toContain('ncs.v1.json');
    expect(schema.required).toEqual(['schemaVersion', 'constraints']);
    expect(schema.$defs).toHaveProperty('NcsModality');
    expect(schema.$defs).toHaveProperty('NcsConstraint');
    expect(schema.examples).toEqual([validNcs]);
  });

  it('exports valid Draft 2020-12 JSON Schema for facts.config.json', () => {
    const schema = exportJsonSchema({ target: 'facts' });
    expect(schema.$schema).toBe(JSON_SCHEMA_DRAFT_2020_12);
    expect(schema.$id).toBe('https://agentlens.dev/schema/facts.config.v1.json');
    expect(schema.required).toEqual(['entity', 'offerings', 'ncs', 'site']);
    expect(schema.$defs).toHaveProperty('EntityIdentity');
    expect(schema.$defs).toHaveProperty('Offering');
    expect(schema.$defs).toHaveProperty('NegativeConstraintSchemaV1');
    expect(schema.$defs).toHaveProperty('SiteConfig');
  });

  it('keeps committed static JSON Schema artifacts synced with Zod exports', () => {
    const pkgDir = path.resolve(__dirname, '..');
    const repoRoot = path.resolve(pkgDir, '..', '..');

    const staticFacts = JSON.parse(
      fs.readFileSync(path.join(pkgDir, 'schemas', 'facts.config.v1.json'), 'utf8')
    );
    const staticNcs = JSON.parse(
      fs.readFileSync(path.join(pkgDir, 'schemas', 'ncs.v1.json'), 'utf8')
    );
    const studioFacts = JSON.parse(
      fs.readFileSync(path.join(repoRoot, 'apps', 'studio', 'public', 'schema', 'facts.config.v1.json'), 'utf8')
    );

    expect(staticFacts).toEqual(exportJsonSchema({ target: 'facts' }));
    expect(staticNcs).toEqual(exportJsonSchema({ target: 'ncs' }));
    expect(studioFacts).toEqual(staticFacts);
  });

  it('exports OpenAPI 3.1 contract anchored to NCS components', () => {
    const doc = exportOpenApiSchema(validNcs, { version: '1.2.3' });
    expect(doc.openapi).toBe('3.1.0');
    expect(doc.jsonSchemaDialect).toBe(JSON_SCHEMA_DRAFT_2020_12);
    expect(doc.info.version).toBe('1.2.3');
    expect(doc.paths).toHaveProperty('/verify-claim');
    expect(doc.components.schemas).toHaveProperty('ClaimVerificationRequest');
    expect(doc.components.schemas).toHaveProperty('ClaimVerificationResponse');
    expect(doc.components.schemas).toHaveProperty('NegativeConstraintSchemaV1');
  });

  it('validates valid and invalid payloads against exported targets', () => {
    expect(validatePayloadAgainstSchema(validNcs, 'ncs')).toEqual({ valid: true, errors: [] });

    const invalidNcs = { ...validNcs, schemaVersion: 'wrong' };
    const badResult = validatePayloadAgainstSchema(invalidNcs, 'ncs');
    expect(badResult.valid).toBe(false);
    expect(badResult.errors.length).toBeGreaterThan(0);

    const badFacts = validatePayloadAgainstSchema({ version: '1.0' }, 'facts');
    expect(badFacts.valid).toBe(false);
    expect(badFacts.errors.some((e) => e.includes('entity'))).toBe(true);
  });
});
