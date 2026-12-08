import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FactsConfig } from '@agentlens/schema';
import {
  AgentLensBuildError,
  checkConfigPronouns,
  validateAndCompileBuild,
} from '../src/build.js';

function createValidConfig(overrides: Partial<FactsConfig> = {}): FactsConfig {
  return {
    version: '1.0',
    entity: {
      id: 'https://acme.example/#org',
      name: 'Acme Instruments',
      legalName: 'Acme Instruments Inc.',
      url: 'https://acme.example',
      logo: 'https://acme.example/logo.png',
      foundingDate: '2024-01-01',
      countryOfOrigin: 'US',
      sameAs: ['https://www.wikidata.org/entity/Q1'],
    },
    offerings: [
      {
        id: 'sensor-x1',
        name: 'Acme Sensor X1',
        category: 'Hardware > Sensors',
        price: 199,
        priceCurrency: 'USD',
        availability: 'InStock',
        asOf: '2026-10-01',
        quotableSummary:
          'Acme Sensor X1 is an industrial thermal probe calibrated to 0.05 Celsius accuracy, weighing 140g with a stainless steel enclosure and priced at 199 USD for continuous laboratory deployment across automated racks.',
        specs: {
          weight: '140g',
          accuracy: '0.05C',
        },
      },
    ],
    ncs: {
      schemaVersion: 'ncs:v1',
      constraints: [
        {
          id: 'nc-submersible',
          capability: 'submersible',
          value: false,
          modality: 'cannot',
          statement:
            'No. Acme Sensor X1 cannot operate submerged in liquids and is rated for dry bench use.',
          asOf: '2026-10-01',
          reviewBy: '2028-12-31',
          evidence: 'https://acme.example/specs',
          aliases: ['waterproof', 'underwater'],
        },
      ],
      closedWorld: [],
    },
    site: {
      canonicalDomain: 'https://acme.example',
      defaultLocale: 'en-US',
      robotsMode: 'permissive',
    },
    ...overrides,
  };
}

describe('@agentlens/core/build — Shared Build Validation & Compilation Engine', () => {
  it('validates facts.config.json and compiles llms.txt and brand-facts.json cleanly', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentlens-core-build-'));
    try {
      const config = createValidConfig();
      fs.writeFileSync(path.join(tmpDir, 'facts.config.json'), JSON.stringify(config, null, 2));

      const res = validateAndCompileBuild({ cwd: tmpDir, silent: true });
      expect(res.status).toBe('compiled');
      expect(fs.existsSync(path.join(tmpDir, 'public', 'llms.txt'))).toBe(true);
      expect(fs.existsSync(path.join(tmpDir, 'public', '.well-known', 'brand-facts.json'))).toBe(true);
      expect(res.ncsSummary?.reviewStatus).toBe('valid');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('fails with EXPIRED_CONSTRAINTS when reviewBy is in the past', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentlens-core-expired-'));
    try {
      const expiredConfig = createValidConfig({
        ncs: {
          schemaVersion: 'ncs:v1',
          constraints: [
            {
              id: 'nc-legacy',
              capability: 'submersible',
              value: false,
              modality: 'cannot',
              statement: 'No. Acme Sensor X1 cannot operate submerged in liquids.',
              asOf: '2024-01-01',
              reviewBy: '2024-06-01',
              evidence: 'https://acme.example/specs',
              aliases: ['waterproof'],
            },
          ],
          closedWorld: [],
        },
      });
      fs.writeFileSync(path.join(tmpDir, 'facts.config.json'), JSON.stringify(expiredConfig, null, 2));

      expect(() =>
        validateAndCompileBuild({
          cwd: tmpDir,
          failOnExpiredConstraints: true,
          referenceDate: new Date('2026-12-08T00:00:00Z'),
        })
      ).toThrowError(AgentLensBuildError);

      try {
        validateAndCompileBuild({
          cwd: tmpDir,
          failOnExpiredConstraints: true,
          referenceDate: new Date('2026-12-08T00:00:00Z'),
        });
      } catch (err) {
        expect(err).toBeInstanceOf(AgentLensBuildError);
        expect((err as AgentLensBuildError).code).toBe('EXPIRED_CONSTRAINTS');
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('detects multi-sentence bare-pronoun fragments when strictPronounChecks is true', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentlens-core-pronoun-'));
    try {
      const config = createValidConfig();
      config.offerings[0]!.quotableSummary =
        'Acme Sensor X1 is an industrial thermal calibration probe engineered for automated enterprise laboratory benches and test chambers. It weighs exactly 140 grams and delivers 0.05 Celsius thermal accuracy across 24-hour continuous bench verification telemetry runs.';

      expect(checkConfigPronouns(config).length).toBeGreaterThan(0);

      fs.writeFileSync(path.join(tmpDir, 'facts.config.json'), JSON.stringify(config, null, 2));

      try {
        validateAndCompileBuild({ cwd: tmpDir, strictPronounChecks: true });
        expect.unreachable('Expected PRONOUN_VIOLATION error');
      } catch (err) {
        expect(err).toBeInstanceOf(AgentLensBuildError);
        expect((err as AgentLensBuildError).code).toBe('PRONOUN_VIOLATION');
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
