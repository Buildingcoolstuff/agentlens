export declare const DEFAULT_STICKY_MARKER: string;

export interface GitHubComment {
  id: number;
  body?: string;
  user?: {
    type?: string;
    login?: string;
  } | null;
}

export interface ActionLogger {
  info: (message: string) => void;
  warning: (message: string) => void;
}

export interface UpsertStickyPrCommentOptions {
  github: {
    paginate: (fn: unknown, params: Record<string, unknown>) => Promise<GitHubComment[]>;
    rest: {
      issues: {
        listComments: unknown;
        createComment: (params: {
          owner: string;
          repo: string;
          issue_number: number;
          body: string;
        }) => Promise<{ data: GitHubComment }>;
        updateComment: (params: {
          owner: string;
          repo: string;
          comment_id: number;
          body: string;
        }) => Promise<{ data: GitHubComment | undefined }>;
      };
    };
  };
  context: {
    repo: {
      owner: string;
      repo: string;
    };
    payload?: {
      pull_request?: {
        number?: number;
      };
    };
    issue?: {
      number?: number;
    };
  };
  core?: ActionLogger;
  markdownPath: string;
  commentKey?: string;
}

export interface UpsertStickyPrCommentResult {
  action: 'skipped' | 'created' | 'updated' | 'warning';
  reason?: string;
  commentId?: number;
  error?: string;
}

export declare function findStickyComment(
  comments: GitHubComment[],
  commentKey?: string
): GitHubComment | undefined;

export declare function upsertStickyPrComment(
  options: UpsertStickyPrCommentOptions
): Promise<UpsertStickyPrCommentResult>;
