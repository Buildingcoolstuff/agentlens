import fs from 'node:fs';
import path from 'node:path';
import pc from 'picocolors';
import { FactsConfigSchema } from '@agentlens/schema';
import { runCompile } from '../compiler.js';

export async function compileCommand(options: { cwd?: string; exitOnFail?: boolean } = {}): Promise<void> {
  const baseDir = options.cwd || process.cwd();
  const configPath = path.join(baseDir, 'facts.config.json');

  const fail = (message: string): never => {
    if (options.exitOnFail !== false) {
      process.exit(1);
    }
    throw new Error(message);
  };

  if (!fs.existsSync(configPath)) {
    const msg = `facts.config.json not found in ${baseDir}`;
    console.error(pc.red(`✖ Error: ${msg}`));
    console.error(pc.yellow('Run `npx agentlens init` to scaffold your configuration.'));
    fail(msg);
  }

  let rawConfig: unknown;
  try {
    rawConfig = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  } catch (err) {
    const msg = `Failed to parse JSON in ${configPath}: ${String(err)}`;
    console.error(pc.red(`✖ ${msg}`));
    fail(msg);
  }

  const parsed = FactsConfigSchema.safeParse(rawConfig);
  if (!parsed.success) {
    console.error(pc.red('✖ Schema validation failed for facts.config.json:'));
    for (const issue of parsed.error.issues) {
      console.error(pc.red(`  - [${issue.path.join('.')}]: ${issue.message}`));
    }
    fail('Schema validation failed for facts.config.json');
  }

  console.log(pc.bold(pc.cyan('\n⚙ Compiling AgentLens Artifacts & Boundaries...\n')));

  try {
    const result = runCompile(parsed.data!, baseDir);

    console.log(pc.green(`✔ Canonical Brand Facts: ${pc.bold(path.relative(baseDir, result.brandFactsPath))}`));
    console.log(pc.green(`✔ Prioritized llms.txt:   ${pc.bold(path.relative(baseDir, result.llmsTxtPath))}`));
    console.log(pc.green(`✔ Git Commit Timestamp:  ${pc.bold(result.gitTimestamp)}`));

    console.log(pc.cyan('\nSynchronized Framework Components:'));
    for (const file of result.generatedFiles) {
      if (file !== result.brandFactsPath && file !== result.llmsTxtPath) {
        console.log(`  - ${pc.bold(path.relative(baseDir, file))}`);
      }
    }

    console.log(pc.bold(pc.green('\n✨ Build compilation complete with 100% visible parity.\n')));
  } catch (err) {
    const msg = `Compilation error: ${String(err)}`;
    console.error(pc.red(`✖ ${msg}`));
    fail(msg);
  }
}
