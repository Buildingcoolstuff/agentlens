import fs from 'node:fs';
import path from 'node:path';
import pc from 'picocolors';
import {
  exportJsonSchema,
  exportOpenApiSchema,
  type ExportSchemaTarget,
  type FactsConfig,
  type NegativeConstraintSchemaV1Type,
} from '@agentlens/schema';

export type SchemaExportFormat = 'json-schema' | 'openapi';

export interface ExportSchemaCommandOptions {
  format?: string;
  target?: string;
  config?: string;
  out?: string;
  stdout?: boolean;
}

export interface ExportSchemaCommandResult {
  format: SchemaExportFormat;
  target: ExportSchemaTarget;
  schema: unknown;
  outputPath?: string;
}

export async function exportSchemaCommand(
  options: ExportSchemaCommandOptions = {}
): Promise<ExportSchemaCommandResult> {
  const rawFormat = (options.format ?? 'json-schema').trim().toLowerCase();
  let format: SchemaExportFormat;
  if (rawFormat === 'json-schema' || rawFormat === 'jsonschema') {
    format = 'json-schema';
  } else if (rawFormat === 'openapi' || rawFormat === 'openapi-3.1') {
    format = 'openapi';
  } else {
    throw new Error(
      `Unsupported --format "${options.format}". Expected "json-schema" or "openapi".`
    );
  }

  const rawTarget = (options.target ?? 'ncs').trim().toLowerCase();
  let target: ExportSchemaTarget;
  if (rawTarget === 'ncs') {
    target = 'ncs';
  } else if (rawTarget === 'facts' || rawTarget === 'facts.config') {
    target = 'facts';
  } else {
    throw new Error(
      `Unsupported --target "${options.target}". Expected "ncs" or "facts".`
    );
  }

  let loadedConfig: FactsConfig | undefined;
  const candidatePath = options.config
    ? path.resolve(process.cwd(), options.config)
    : path.join(process.cwd(), 'facts.config.json');

  if (options.config && !fs.existsSync(candidatePath)) {
    throw new Error(`Configured --config file not found: ${candidatePath}`);
  }

  if (fs.existsSync(candidatePath) && fs.statSync(candidatePath).isFile()) {
    loadedConfig = JSON.parse(fs.readFileSync(candidatePath, 'utf8')) as FactsConfig;
  }

  const ncsExample: Partial<NegativeConstraintSchemaV1Type> | undefined = loadedConfig?.ncs;

  const schema =
    format === 'openapi'
      ? exportOpenApiSchema(ncsExample)
      : target === 'facts'
        ? exportJsonSchema({ target: 'facts', factsConfig: loadedConfig })
        : exportJsonSchema(ncsExample);

  const jsonOutput = JSON.stringify(schema, null, 2);

  let outputPath: string | undefined;
  if (options.out) {
    outputPath = path.resolve(process.cwd(), options.out);
    fs.mkdirSync(path.dirname(outputPath), { recursive: true });
    fs.writeFileSync(outputPath, `${jsonOutput}\n`, 'utf8');
    console.log(pc.green(`✔ Exported ${format} (${target}) to: ${outputPath}`));
  } else if (options.stdout !== false) {
    console.log(jsonOutput);
  }

  return {
    format,
    target,
    schema,
    outputPath,
  };
}
