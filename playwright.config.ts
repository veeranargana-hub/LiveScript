import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests',
  use: {
    baseURL: 'http://127.0.0.1:3100',
    launchOptions: {
      executablePath: process.env.LIVESCRIPT_CHROMIUM || undefined,
      args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream']
    }
  },
  webServer: {
    command: process.env.LIVESCRIPT_BIN || './livescript',
    url: 'http://127.0.0.1:3100/healthz',
    env: { LIVESCRIPT_ADDR: "127.0.0.1:3100", LIVESCRIPT_OWNER_PASSWORD: 'local-e2e-only', LIVESCRIPT_ORIGIN: 'http://127.0.0.1:3100' },
    reuseExistingServer: false
  }
});
