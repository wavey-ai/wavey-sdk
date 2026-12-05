import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    name: 'server-sdk',
    environment: 'node',
    passWithNoTests: true,
  },
});
