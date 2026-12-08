import { withAgentLens } from '@agentlens/next';

export default withAgentLens({
  failOnExpiredConstraints: true,
  emitLlmsTxt: true,
  strictPronounChecks: true,
});
