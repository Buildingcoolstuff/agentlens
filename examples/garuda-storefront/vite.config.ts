import { defineConfig } from 'vite';
import { agentlens } from '@agentlens/vite';

export default defineConfig({
  plugins: [
    agentlens({
      failOnExpiredConstraints: true,
      emitLlmsTxt: true,
      strictPronounChecks: true,
      auditBuildOutput: true,
      threshold: 70,
    }),
  ],
});
