#!/usr/bin/env node
import { Command } from 'commander';
import { getAsciiBanner } from './banner.js';
import { initCommand, type InitCommandOptions } from './commands/init.js';
import { compileCommand } from './commands/compile.js';
import { auditCommand, type AuditCommandOptions } from './commands/audit.js';
import { devCommand, type DevProxyOptions } from './commands/dev.js';
import { exportSchemaCommand, type ExportSchemaCommandOptions } from './commands/exportSchema.js';

const program = new Command();

program
  .name('agentlens')
  .description('The Open-Source Agentic Web & GEO Engine — Audit in the Browser, Compile in the Build, Orient at the Edge.')
  .version('1.0.0')
  .addHelpText('before', () => getAsciiBanner());

program
  .command('init [target]')
  .description('Initialize facts.config.json by querying the public Wikidata SPARQL / Search API')
  .option('-y, --yes', 'Non-interactive mode with automatic defaults', false)
  .option('--name <brand>', 'Explicit brand or organization entity name')
  .option('--domain <url>', 'Canonical website domain (e.g. https://example.com)')
  .option('--country <code2>', 'Country of origin ISO alpha-2 code (e.g. US, IN, GB)')
  .option('--force', 'Overwrite existing facts.config.json without warning', false)
  .action(async (target?: string, opts?: InitCommandOptions) => {
    await initCommand(target, opts);
  });

program
  .command('compile')
  .description('Compile facts.config.json into public/.well-known/brand-facts.json, llms.txt, and framework components')
  .action(async () => {
    await compileCommand();
  });

program
  .command('audit [url]')
  .description('Audit a URL, local HTML file, or full sitemap.xml for AI crawler readiness, render parity, and negative constraint integrity')
  .option('--sitemap [source]', 'Crawl sitemap.xml or sitemap index URL/file for batch domain auditing')
  .option('--limit <count>', 'Maximum number of URLs to audit in --sitemap batch mode (default: 50)', '50')
  .option('--concurrency <n>', 'Concurrent worker count for --sitemap batch mode (default: 5)', '5')
  .option('--delay <ms>', 'Rate-limit delay in milliseconds between requests per worker (default: 100)', '100')
  .option('--format <formats>', 'Comma-separated export formats: json, md, sarif, all')
  .option('--output <dir>', 'Output directory for exported audit reports and badges (default: current directory)')
  .option('--sarif [path]', 'Emit GitHub Actions SARIF v2.1.0 log (default: agentlens.sarif)')
  .option('--json [path]', 'Export structured AgentLensReport JSON (default: agentlens-report.json)')
  .option('--markdown [path]', 'Export GitHub Flavored Markdown report (default: agentlens-summary.md)')
  .option('--baseline <path>', 'Compare against a baseline AgentLensReport JSON for delta & regression checks')
  .option('--max-gap-increase <points>', 'Maximum allowed Blindness Gap increase vs baseline before failing (default: 10)', '10')
  .option('--threshold <score>', 'Minimum S_fetch score required for CI exit 0 (default: 80)', '80')
  .option('--no-badge', 'Skip writing dynamic agentlens-badge.svg file')
  .option('--render', 'Launch headless browser to capture hydrated DOM and evaluate true blindness gap', false)
  .option('--comment-marker', 'Include sticky PR comment HTML marker in generated Markdown summary', false)
  .option('--comment-key <key>', 'Optional unique identifier appended to sticky PR comment marker')
  .option('--no-github-annotations', 'Disable GitHub Actions ::error/::warning workflow annotations')
  .action(async (url: string | undefined, opts: AuditCommandOptions) => {
    await auditCommand(url, opts);
  });

program
  .command('sarif <url>')
  .description('Run audit and output SARIF v2.1.0 file directly')
  .action(async (url: string) => {
    await auditCommand(url, { sarif: true, badge: false });
  });

program
  .command('export-schema')
  .description('Export AgentLens JSON Schema (Draft 2020-12) or OpenAPI 3.1 specification for NCS or facts.config.json')
  .option('--format <format>', 'Output schema format: json-schema | openapi (default: json-schema)', 'json-schema')
  .option('--target <target>', 'Schema target when format=json-schema: ncs | facts (default: ncs)', 'ncs')
  .option('--config <path>', 'Optional path to facts.config.json for contextual examples')
  .option('--out <file>', 'Write generated schema to file instead of stdout')
  .action(async (opts: ExportSchemaCommandOptions) => {
    await exportSchemaCommand(opts);
  });

program
  .command('dev [target]')
  .description('Start a live local GEO development reverse proxy with file watching and instant re-audits')
  .option('--proxy <url>', 'Upstream local dev server URL to proxy (e.g. http://localhost:3000)')
  .option('--port <number>', 'Port for the AgentLens proxy server (default: 4000)', '4000')
  .option('--watch', 'Watch local project files and trigger live re-audits on change', true)
  .option('--no-watch', 'Disable file system watcher')
  .option('--path <dir>', 'Workspace directory to watch (default: current directory)', '.')
  .option('--render', 'Capture hydrated DOM via headless browser on each proxied HTML audit', false)
  .action(async (target: string | undefined, opts: Partial<DevProxyOptions>) => {
    const proxyTarget = opts.proxy ?? target;
    if (!proxyTarget) {
      throw new Error('Missing upstream dev server URL. Usage: agentlens dev --proxy http://localhost:3000');
    }
    const handle = await devCommand({
      proxy: proxyTarget,
      port: opts.port,
      watch: opts.watch,
      path: opts.path,
      render: opts.render,
    });
    const shutdown = async () => {
      await handle.close();
      process.exit(0);
    };
    process.once('SIGINT', () => void shutdown());
    process.once('SIGTERM', () => void shutdown());
  });

void program.parseAsync(process.argv).catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
