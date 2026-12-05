import fs from 'node:fs';

export const DEFAULT_STICKY_MARKER = '<!-- agentlens-pr-comment -->';

/**
 * Finds an existing AgentLens sticky PR comment matching specific or default markers.
 */
export function findStickyComment(comments, commentKey = '') {
  const markers = commentKey
    ? [`<!-- agentlens-pr-comment:${commentKey.replace(/[^a-zA-Z0-9._:/-]/g, '-')} -->`]
    : [DEFAULT_STICKY_MARKER];

  return comments.find(
    (comment) =>
      typeof comment?.body === 'string' &&
      markers.some((marker) => comment.body.includes(marker))
  );
}

/**
 * Posts or updates a sticky Pull Request comment containing the AgentLens diff scorecard.
 */
export async function upsertStickyPrComment({
  github,
  context,
  core,
  markdownPath,
  commentKey = '',
}) {
  if (!markdownPath || !fs.existsSync(markdownPath)) {
    core?.info('No AgentLens Markdown summary generated; skipping PR comment.');
    return { action: 'skipped', reason: 'missing-markdown' };
  }

  const issueNumber = context?.payload?.pull_request?.number || context?.issue?.number;
  if (!issueNumber) {
    core?.info('No pull request context detected; skipping PR comment.');
    return { action: 'skipped', reason: 'no-pr-context' };
  }

  const body = fs.readFileSync(markdownPath, 'utf8').trim();
  if (!body) {
    return { action: 'skipped', reason: 'empty-markdown' };
  }

  try {
    const { owner, repo } = context.repo;
    const comments = await github.paginate(github.rest.issues.listComments, {
      owner,
      repo,
      issue_number: issueNumber,
      per_page: 100,
    });

    const existing = findStickyComment(comments, commentKey);
    if (existing) {
      await github.rest.issues.updateComment({
        owner,
        repo,
        comment_id: existing.id,
        body,
      });
      core?.info(`Updated existing sticky AgentLens comment #${existing.id}.`);
      return { action: 'updated', commentId: existing.id };
    }

    const created = await github.rest.issues.createComment({
      owner,
      repo,
      issue_number: issueNumber,
      body,
    });
    core?.info(`Created sticky AgentLens PR comment #${created.data.id}.`);
    return { action: 'created', commentId: created.data.id };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    // Gracefully skip on read-only fork PRs instead of breaking CI builds
    core?.warning(
      `Unable to post/update AgentLens sticky PR comment (check pull-requests: write permission): ${message}`
    );
    return { action: 'warning', error: message };
  }
}
