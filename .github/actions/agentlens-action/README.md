# AgentLens GitHub Action

Deterministic 7-pillar Generative Engine Optimization (GEO) & AI crawler readiness audit for Pull Requests and CI/CD pipelines.

## Features

- **Deterministic 7-Pillar Audit**: Computes `S_fetch` (AI bot HTML view), `S_render` (browser view), and `Blindness Gap (ΔS)`.
- **Headless Dual-DOM Diffing (`render: true`)**: Captures client-hydrated DOM via Chromium to pinpoint ghost prices, CSR shells, and Next.js streaming suspense traps.
- **Sticky PR Comparison Comments**: Posts and updates a single collapsible Markdown scorecard comparing PR scores against the base branch (`baseline-url`, `baseline-file`, or automatic base-branch comparison).
- **Blindness Gap Regression Gate**: Fails CI automatically when `Blindness Gap` worsens by more than `max-gap-increase` points (default: `10`).
- **GitHub Step Summary & SARIF Code Scanning**: Populates `GITHUB_STEP_SUMMARY` with ASCII pillar meters and uploads `agentlens.sarif` to the GitHub Security tab.

## Quick Usage

### 1. Audit a Static Build Artifact on Pull Requests

```yaml
name: GEO Readiness Audit

on:
  pull_request:
    branches: [main]

permissions:
  contents: read
  pull-requests: write
  security-events: write

jobs:
  agentlens:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0

      - uses: actions/setup-node@v4
        with:
          node-version: 20

      - name: Build site
        run: npm run build

      - name: Run AgentLens GEO Audit
        uses: Buildingcoolstuff/agentlens/.github/actions/agentlens-action@main
        with:
          file: ./dist/index.html
          threshold: '80'
          render: 'true'
          comment-on-pr: 'true'
          upload-sarif: 'true'
```

### 2. Audit a Preview URL Against Production Baseline

```yaml
      - name: Compare Staging Preview vs Production
        uses: Buildingcoolstuff/agentlens/.github/actions/agentlens-action@main
        with:
          url: ${{ steps.deploy.outputs.preview-url }}
          baseline-url: https://example.com
          threshold: '80'
          max-gap-increase: '10'
          render: 'true'
```

## Inputs

| Input | Default | Description |
| :--- | :---: | :--- |
| `url` | `''` | Live or staging URL to audit |
| `file` | `''` | Local HTML build artifact path to audit |
| `threshold` | `'80'` | Minimum `S_fetch` score required to pass CI |
| `max-gap-increase` | `'10'` | Maximum allowed Blindness Gap increase vs baseline before failing |
| `render` | `'false'` | Enable headless browser Dual-DOM rendering (`--render`) |
| `comment-on-pr` | `'true'` | Post or update a sticky Markdown comparison comment on PRs |
| `upload-sarif` | `'true'` | Upload SARIF v2.1.0 report to GitHub Security Code Scanning |
| `sarif` | `'true'` | Generate `agentlens.sarif` output |
| `baseline-file` | `''` | Path to baseline `agentlens-report.json` |
| `baseline-url` | `''` | Production/base URL to audit as baseline |
| `compare-base` | `'true'` | Auto-compare `file` against `origin/<base_ref>` on PRs |
| `comment-key` | `''` | Optional marker suffix for multi-target PR audits |
| `working-directory` | `'.'` | Directory containing `facts.config.json` |

## Outputs

- `s-fetch`, `s-render`, `blindness-gap`, `status`
- `baseline-s-fetch`, `gap-delta`
- `sarif-file`, `report-file`, `markdown-file`
