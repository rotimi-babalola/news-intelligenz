import "dotenv/config";
import { defineConfig, devices } from "@playwright/test";

const PORT = 3100;
const BASE_URL = `http://127.0.0.1:${PORT}`;

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? "github" : "list",
  use: {
    baseURL: BASE_URL,
    trace: "on-first-retry",
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
    },
  ],
  webServer: {
    command: `pnpm exec next start -H 127.0.0.1 -p ${PORT}`,
    url: `${BASE_URL}/`,
    reuseExistingServer: false,
    timeout: 60_000,
    env: {
      // Point at an unreachable local port and clear model keys so browser tests
      // never touch a live database or spend external API tokens.
      DATABASE_URL: "postgresql://news:local-news-only@127.0.0.1:55432/news",
      ASK_FIXTURES: "1",
      OPENAI_API_KEY: "",
      EMBEDDING_API_KEY: "",
      EMBEDDING_API_FORMAT: "",
      EMBEDDING_BASE_URL: "",
      EXPLAIN_API_KEY: "",
      EXPLAIN_BASE_URL: "",
      BUNDESTAG_API_KEY: "",
    },
  },
});
