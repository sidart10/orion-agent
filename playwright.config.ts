import { defineConfig, devices } from "@playwright/test";

/**
 * Playwright configuration for Orion Agent
 *
 * Projects:
 * - api: HTTP request tests in tests/api (no browser)
 * - chromium, firefox, webkit: browser tests in tests/e2e (Next.js UI)
 *
 * @see https://playwright.dev/docs/test-configuration
 */
export default defineConfig({
  testDir: "./tests",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  workers: process.env.CI ? 1 : undefined,

  // Timeouts following TEA standards
  timeout: 60 * 1000, // Test timeout: 60s
  expect: {
    timeout: 15 * 1000, // Assertion timeout: 15s
  },

  use: {
    baseURL: process.env.BASE_URL || "http://localhost:3000",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    video: "retain-on-failure",
    actionTimeout: 15 * 1000, // Action timeout: 15s
    navigationTimeout: 30 * 1000, // Navigation timeout: 30s
  },

  reporter: [
    ["html", { outputFolder: "playwright-report" }],
    ["junit", { outputFile: "playwright-report/junit.xml" }],
    ["list"],
  ],

  outputDir: "test-results",

  projects: [
    // API Tests - HTTP requests only, no browser
    {
      name: "api",
      testDir: "./tests/api",
      use: {
        // No browser needed for API tests
      },
    },

    // E2E Tests - Browser-based UI testing
    {
      name: "chromium",
      testDir: "./tests/e2e",
      use: { ...devices["Desktop Chrome"] },
    },
    {
      name: "firefox",
      testDir: "./tests/e2e",
      use: { ...devices["Desktop Firefox"] },
    },
    {
      name: "webkit",
      testDir: "./tests/e2e",
      use: { ...devices["Desktop Safari"] },
    },
  ],

  // Development servers
  webServer: process.env.PLAYWRIGHT_STATIC_EXPORT
      ? [
          {
            command: "node scripts/serve-static-export.mjs out 3000",
            url: "http://127.0.0.1:3000",
            reuseExistingServer: !process.env.CI,
            timeout: 60_000,
          },
        ]
      : process.env.PLAYWRIGHT_E2E_ONLY
      ? [
          {
            command: "npm run dev",
            url: "http://localhost:3000",
            reuseExistingServer: !process.env.CI,
            timeout: 180 * 1000,
          },
        ]
    : [
        {
          command: "npm run dev",
          url: "http://localhost:3000",
          reuseExistingServer: !process.env.CI,
          timeout: 180 * 1000,
        },
      ],
});
