export interface AuditTargetInput {
  file?: string;
  url?: string;
}

export interface ResolvedAuditTarget {
  target: string;
  isFile: boolean;
}

export interface ResolveCliInvocationOptions {
  cwd?: string;
  actionDir?: string;
  cliPath?: string;
  version?: string;
  platform?: NodeJS.Platform;
  existsSync?: (targetPath: string) => boolean;
}

export interface ResolvedCliInvocation {
  command: string;
  baseArgs: string[];
  source: 'custom-cli-path' | 'workspace-bin' | 'npx' | string;
}

export interface BuildCliArgsOptions {
  target: string;
  threshold?: string | number;
  maxGapIncrease?: string | number;
  render?: boolean;
  sarif?: boolean;
  badge?: boolean;
  sarifPath?: string;
  reportPath: string;
  markdownPath: string;
  baselinePath?: string;
  commentKey?: string;
}

export interface ScoreSummary {
  sFetch?: number;
  sRender?: number;
  blindnessGap?: number;
}

export interface ExtractActionOutputsOptions {
  report?: ScoreSummary | null;
  baselineReport?: ScoreSummary | null;
  exitCode: number;
  sarifPath?: string;
  reportPath?: string;
  markdownPath?: string;
  commentKey?: string;
}

export type ActionOutputs = {
  's-fetch': string;
  's-render': string;
  'blindness-gap': string;
  status: 'pass' | 'fail';
  'exit-code': string;
  'sarif-file': string;
  'sarif-category': string;
  'report-file': string;
  'markdown-file': string;
  'baseline-s-fetch': string;
  'gap-delta': string;
};

export declare function resolveAuditTarget(inputs: AuditTargetInput): ResolvedAuditTarget;
export declare function resolveCliInvocation(options?: ResolveCliInvocationOptions): ResolvedCliInvocation;
export declare function buildCliArgs(options: BuildCliArgsOptions): string[];
export declare function extractActionOutputs(options: ExtractActionOutputsOptions): ActionOutputs;
export declare function writeActionOutputs(
  outputs: Record<string, string | number | boolean | undefined>,
  outputFilePath?: string
): boolean;
export declare function main(): Promise<void>;
