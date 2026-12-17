import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const SAFE_VERSION_REGEX = /^(?:latest|next|\d+(?:\.\d+){0,2}(?:-[0-9A-Za-z.-]+)?)$/;
const SAFE_GIT_REF_REGEX = /^[A-Za-z0-9._/-]+$/;
const WINDOWS_SHELL_META_REGEX = /[&|<>^%!`$\r\n;]/;

function escapeWorkflowCommandData(value) {
  return String(value ?? '')
    .replace(/%/g, '%25')
    .replace(/\r/g, '%0D')
    .replace(/\n/g, '%0A');
}

function escapeWorkflowCommandProperty(value) {
  return escapeWorkflowCommandData(value).replace(/:/g, '%3A').replace(/,/g, '%2C');
}

function resolveWindowsNpxCliJs() {
  const candidates = [
    path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npx-cli.js'),
    process.env.APPDATA
      ? path.join(process.env.APPDATA, 'npm', 'node_modules', 'npm', 'bin', 'npx-cli.js')
      : '',
  ].filter(Boolean);

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

/**
 * Resolves the target URL or local file path to audit.
 */
export function resolveAuditTarget(inputs) {
  const file = (inputs.file || '').trim();
  const url = (inputs.url || '').trim();

  if (file) return { target: file, isFile: true };
  if (url) return { target: url, isFile: false };

  throw new Error(
    'AgentLens Action requires either "url" or "file" input to be specified.'
  );
}

/**
 * Resolves how to invoke the AgentLens CLI (explicit path > local monorepo > local node_modules > npx).
 */
export function resolveCliInvocation({
  cwd = process.cwd(),
  actionDir = __dirname,
  cliPath = '',
  version = 'latest',
  platform = process.platform,
  existsSync = fs.existsSync,
} = {}) {
  if (cliPath && cliPath.trim()) {
    const resolved = path.resolve(cwd, cliPath.trim());
    if (!existsSync(resolved)) {
      throw new Error(`Configured cli-path does not exist: ${resolved}`);
    }
    return { command: process.execPath, baseArgs: [resolved], source: 'custom-cli-path' };
  }

  // On pull_request_target, the checked-out PR workspace is untrusted; never load binaries from cwd.
  const isUntrustedPrTarget = process.env.GITHUB_EVENT_NAME === 'pull_request_target';
  const candidateBins = isUntrustedPrTarget
    ? [path.resolve(actionDir, '../../../packages/cli/dist/bin.js')]
    : [
        path.resolve(actionDir, '../../../packages/cli/dist/bin.js'),
        path.resolve(cwd, 'packages/cli/dist/bin.js'),
        path.resolve(cwd, 'node_modules/agentlens/dist/bin.js'),
      ];

  for (const binPath of candidateBins) {
    if (existsSync(binPath)) {
      return { command: process.execPath, baseArgs: [binPath], source: 'workspace-bin' };
    }
  }

  const trimmedVersion = (version || 'latest').trim();
  if (!SAFE_VERSION_REGEX.test(trimmedVersion)) {
    throw new Error(`Invalid agentlens-version input: "${trimmedVersion}"`);
  }

  const pkg =
    trimmedVersion && trimmedVersion !== 'latest'
      ? `agentlens@${trimmedVersion}`
      : 'agentlens@latest';

  if (platform === 'win32') {
    const npxCliJs = resolveWindowsNpxCliJs();
    if (npxCliJs) {
      return { command: process.execPath, baseArgs: [npxCliJs, '--yes', pkg], source: 'npx' };
    }
    return { command: 'npx.cmd', baseArgs: ['--yes', pkg], source: 'npx' };
  }

  return { command: 'npx', baseArgs: ['--yes', pkg], source: 'npx' };
}

/**
 * Builds deterministic CLI arguments for `agentlens audit`.
 */
export function buildCliArgs({
  target,
  threshold = '80',
  maxGapIncrease = '10',
  render = false,
  sarif = true,
  badge = false,
  sarifPath,
  reportPath,
  markdownPath,
  baselinePath,
  commentKey,
}) {
  const normalizedTarget = String(target ?? '').trim();
  if (!normalizedTarget || normalizedTarget.startsWith('-')) {
    throw new Error(`Invalid audit target: "${normalizedTarget}"`);
  }

  const args = [
    'audit',
    normalizedTarget,
    '--threshold',
    String(threshold),
    '--max-gap-increase',
    String(maxGapIncrease),
    '--json',
    reportPath,
    '--markdown',
    markdownPath,
    '--comment-marker',
  ];

  if (commentKey) {
    const trimmedKey = String(commentKey).trim();
    if (trimmedKey.startsWith('-')) {
      throw new Error(`Invalid comment-key: "${trimmedKey}"`);
    }
    args.push('--comment-key', trimmedKey);
  }
  if (render) {
    args.push('--render');
  }
  if (sarif && sarifPath) {
    args.push('--sarif', sarifPath);
  }
  if (!badge) {
    args.push('--no-badge');
  }
  if (baselinePath) {
    args.push('--baseline', baselinePath);
  }

  return args;
}

/**
 * Extracts GitHub Action outputs from generated JSON report and baseline report.
 */
export function extractActionOutputs({
  report,
  baselineReport = null,
  exitCode,
  sarifPath,
  reportPath,
  markdownPath,
  commentKey = '',
}) {
  const sFetch = typeof report?.sFetch === 'number' ? String(report.sFetch) : '';
  const sRender = typeof report?.sRender === 'number' ? String(report.sRender) : '';
  const blindnessGap =
    typeof report?.blindnessGap === 'number' ? String(report.blindnessGap) : '';
  const baselineSFetch =
    typeof baselineReport?.sFetch === 'number' ? String(baselineReport.sFetch) : '';
  const gapDelta =
    typeof report?.blindnessGap === 'number' &&
    typeof baselineReport?.blindnessGap === 'number'
      ? String(report.blindnessGap - baselineReport.blindnessGap)
      : '';
  const safeKey = String(commentKey || '').trim().replace(/[^a-zA-Z0-9._-]/g, '-');
  const sarifCategory = safeKey ? `agentlens-geo-${safeKey}` : 'agentlens-geo';

  return {
    's-fetch': sFetch,
    's-render': sRender,
    'blindness-gap': blindnessGap,
    status: exitCode === 0 ? 'pass' : 'fail',
    'exit-code': String(exitCode),
    'sarif-file': sarifPath && fs.existsSync(sarifPath) ? sarifPath : '',
    'sarif-category': sarifCategory,
    'report-file': reportPath && fs.existsSync(reportPath) ? reportPath : '',
    'markdown-file': markdownPath && fs.existsSync(markdownPath) ? markdownPath : '',
    'baseline-s-fetch': baselineSFetch,
    'gap-delta': gapDelta,
  };
}

/**
 * Appends key=value entries safely to GITHUB_OUTPUT.
 */
export function writeActionOutputs(outputs, outputFilePath = process.env.GITHUB_OUTPUT) {
  if (!outputFilePath) return false;
  const lines = [];
  for (const [key, value] of Object.entries(outputs)) {
    const str = String(value ?? '');
    if (str.includes('\n') || str.includes('\r')) {
      let delimiter = `EOF_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
      while (str.includes(delimiter)) {
        delimiter = `${delimiter}_${Math.random().toString(36).slice(2, 6)}`;
      }
      lines.push(`${key}<<${delimiter}\n${str}\n${delimiter}`);
    } else {
      lines.push(`${key}=${str}`);
    }
  }
  fs.appendFileSync(outputFilePath, `${lines.join('\n')}\n`, 'utf8');
  return true;
}

function runCliCommand(invocation, args, { cwd, suppressSummary = false } = {}) {
  const env = { ...process.env };
  if (suppressSummary) {
    delete env.GITHUB_STEP_SUMMARY;
    env.GITHUB_ACTIONS = 'false';
  }

  const allArgs = [...invocation.baseArgs, ...args];
  const needsWinCmdShell =
    process.platform === 'win32' && invocation.command.toLowerCase().endsWith('.cmd');

  if (needsWinCmdShell) {
    for (const arg of allArgs) {
      if (WINDOWS_SHELL_META_REGEX.test(arg)) {
        throw new Error(`Refusing unsafe Windows shell argument: "${arg}"`);
      }
    }
  }

  return spawnSync(invocation.command, allArgs, {
    cwd,
    env,
    stdio: 'inherit',
    shell: needsWinCmdShell,
  });
}

function tryPrepareBaseBranchBaseline({
  cwd,
  tempDir,
  invocation,
  fileTarget,
  render,
}) {
  const baseRef = (process.env.GITHUB_BASE_REF || '').trim();
  if (
    !baseRef ||
    baseRef.startsWith('-') ||
    baseRef.includes('..') ||
    !SAFE_GIT_REF_REGEX.test(baseRef)
  ) {
    return null;
  }

  try {
    const absTarget = path.resolve(cwd, fileTarget);
    const repoRoot = execFileSync('git', ['rev-parse', '--show-toplevel'], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();

    const relTarget = path.relative(repoRoot, absTarget).replace(/\\/g, '/');
    if (!relTarget || relTarget.startsWith('..') || path.isAbsolute(relTarget)) {
      return null;
    }

    // Ensure origin/<baseRef> is available even on shallow actions/checkout runs
    try {
      execFileSync('git', ['rev-parse', '--verify', `origin/${baseRef}`], {
        cwd: repoRoot,
        stdio: 'ignore',
      });
    } catch {
      try {
        execFileSync('git', ['fetch', '--no-tags', '--depth=1', 'origin', '--', baseRef], {
          cwd: repoRoot,
          stdio: 'ignore',
        });
      } catch {
        return null;
      }
    }

    let baseHtml;
    try {
      baseHtml = execFileSync('git', ['show', `origin/${baseRef}:${relTarget}`], {
        cwd: repoRoot,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      });
    } catch {
      // File may be newly added in this PR
      return null;
    }

    const baseStageDir = path.join(tempDir, 'base-checkout');
    const stagedTarget = path.join(baseStageDir, relTarget);
    fs.mkdirSync(path.dirname(stagedTarget), { recursive: true });
    fs.writeFileSync(stagedTarget, baseHtml, 'utf8');

    // Copy base facts.config.json & robots.txt if present on base branch
    const siblingFiles = [
      path.posix.join(path.posix.dirname(relTarget), 'facts.config.json'),
      'facts.config.json',
      path.posix.join(path.posix.dirname(relTarget), 'robots.txt'),
      'robots.txt',
    ];
    for (const relCfg of siblingFiles) {
      const normalized = relCfg.replace(/^\.\//, '');
      try {
        const content = execFileSync('git', ['show', `origin/${baseRef}:${normalized}`], {
          cwd: repoRoot,
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'ignore'],
        });
        const dest = path.join(baseStageDir, normalized);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.writeFileSync(dest, content, 'utf8');
      } catch {
        // Optional
      }
    }

    const baselineReportPath = path.join(tempDir, 'baseline-report.json');
    const baseArgs = [
      'audit',
      stagedTarget,
      '--threshold',
      '0',
      '--no-badge',
      '--no-github-annotations',
      '--json',
      baselineReportPath,
    ];
    if (render) {
      baseArgs.push('--render');
    }

    console.log(
      `::group::${escapeWorkflowCommandData(`AgentLens Baseline Audit (origin/${baseRef}:${relTarget})`)}`
    );
    runCliCommand(invocation, baseArgs, { cwd: baseStageDir, suppressSummary: true });
    console.log('::endgroup::');

    return fs.existsSync(baselineReportPath) ? baselineReportPath : null;
  } catch {
    return null;
  }
}

export async function main() {
  const cwd = path.resolve(process.cwd(), process.env.INPUT_WORKING_DIRECTORY || '.');
  const { target, isFile } = resolveAuditTarget({
    url: process.env.INPUT_URL,
    file: process.env.INPUT_FILE,
  });

  const render = String(process.env.INPUT_RENDER || 'false').toLowerCase() === 'true';
  const sarif = String(process.env.INPUT_SARIF || 'true').toLowerCase() !== 'false';
  const badge = String(process.env.INPUT_BADGE || 'false').toLowerCase() === 'true';
  const compareBase =
    String(process.env.INPUT_COMPARE_BASE || 'true').toLowerCase() === 'true';
  const deferFail =
    String(process.env.INPUT_DEFER_FAIL || 'true').toLowerCase() === 'true';
  const threshold = process.env.INPUT_THRESHOLD || '80';
  const maxGapIncrease = process.env.INPUT_MAX_GAP_INCREASE || '10';
  const commentKey = (process.env.INPUT_COMMENT_KEY || '').trim();

  const tempDir = fs.mkdtempSync(
    path.join(process.env.RUNNER_TEMP || os.tmpdir(), 'agentlens-action-')
  );
  const reportPath = path.join(tempDir, 'agentlens-report.json');
  const markdownPath = path.join(tempDir, 'agentlens-summary.md');
  const sarifPath = path.join(tempDir, 'agentlens.sarif');

  const invocation = resolveCliInvocation({
    cwd,
    actionDir: __dirname,
    cliPath: process.env.INPUT_CLI_PATH || '',
    version: process.env.INPUT_AGENTLENS_VERSION || 'latest',
  });

  let baselinePath = '';
  const explicitBaselineFile = (process.env.INPUT_BASELINE_FILE || '').trim();
  const explicitBaselineUrl = (process.env.INPUT_BASELINE_URL || '').trim();

  if (explicitBaselineFile) {
    const resolved = path.resolve(cwd, explicitBaselineFile);
    if (fs.existsSync(resolved)) {
      baselinePath = resolved;
    } else {
      console.warn(
        `::warning::${escapeWorkflowCommandData(`Configured baseline-file not found: ${resolved}`)}`
      );
    }
  } else if (explicitBaselineUrl) {
    if (explicitBaselineUrl.startsWith('-')) {
      throw new Error(`Invalid baseline-url: "${explicitBaselineUrl}"`);
    }
    const urlBaselinePath = path.join(tempDir, 'baseline-url-report.json');
    const urlBaselineArgs = [
      'audit',
      explicitBaselineUrl,
      '--threshold',
      '0',
      '--no-badge',
      '--no-github-annotations',
      '--json',
      urlBaselinePath,
    ];
    if (render) urlBaselineArgs.push('--render');

    console.log(
      `::group::${escapeWorkflowCommandData(`AgentLens Baseline Audit (${explicitBaselineUrl})`)}`
    );
    runCliCommand(invocation, urlBaselineArgs, { cwd, suppressSummary: true });
    console.log('::endgroup::');

    if (fs.existsSync(urlBaselinePath)) {
      baselinePath = urlBaselinePath;
    }
  } else if (compareBase && isFile) {
    const autoBase = tryPrepareBaseBranchBaseline({
      cwd,
      tempDir,
      invocation,
      fileTarget: target,
      render,
    });
    if (autoBase) {
      baselinePath = autoBase;
    }
  }

  const cliArgs = buildCliArgs({
    target,
    threshold,
    maxGapIncrease,
    render,
    sarif,
    badge,
    sarifPath,
    reportPath,
    markdownPath,
    baselinePath,
    commentKey,
  });

  const result = runCliCommand(invocation, cliArgs, { cwd });
  const exitCode = typeof result.status === 'number' ? result.status : 1;

  let report = null;
  let baselineReport = null;
  try {
    if (fs.existsSync(reportPath)) {
      report = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
    }
    if (baselinePath && fs.existsSync(baselinePath)) {
      baselineReport = JSON.parse(fs.readFileSync(baselinePath, 'utf8'));
    }
  } catch {
    // outputs remain empty if report failed before scoring
  }

  const outputs = extractActionOutputs({
    report,
    baselineReport,
    exitCode,
    sarifPath: sarif ? sarifPath : '',
    reportPath,
    markdownPath,
    commentKey,
  });

  writeActionOutputs(outputs);

  if (!deferFail && exitCode !== 0) {
    process.exit(exitCode);
  }
}

const isDirectExecution =
  process.argv[1] &&
  pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;

if (isDirectExecution) {
  main().catch((err) => {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(
      `::error title=${escapeWorkflowCommandProperty('AgentLens Action Error')}::${escapeWorkflowCommandData(msg)}`
    );
    process.exit(1);
  });
}
