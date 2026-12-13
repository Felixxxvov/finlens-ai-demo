import { randomBytes } from "node:crypto";
import { defineConfig } from "@playwright/test";

const live = process.env.FINLENS_T09_LIVE === "1";
const port = live ? 3106 : 3105;
const origin = `http://127.0.0.1:${port}`;
const code = process.env.FINLENS_DEMO_ACCESS_CODE ??= randomBytes(32).toString("base64url");

export default defineConfig({
  testMatch: "demo.flow.ts",
  outputDir: `../../test-results/demo-${port}`,
  workers: 1,
  timeout: 120_000,
  expect: { timeout: 15_000 },
  use: { baseURL: origin, channel: process.env.FINLENS_UI_BROWSER || "chrome" },
  webServer: {
    cwd: "../..", command: `npm run start -- --hostname 127.0.0.1 --port ${port}`, url: origin + "/workbench",
    timeout: 45_000,
    env: {
      FINLENS_MODE: "demo", FINLENS_ORIGIN: origin, FINLENS_DEMO_LOOPBACK: "1", FINLENS_UI_FIXTURE: "0",
      FINLENS_DEMO_EXPIRES_AT: new Date(Date.now() + 20 * 60_000).toISOString(), FINLENS_DEMO_ACCESS_CODE: code,
      FINLENS_SESSION_SECRET: "local-demo-browser-test-session-secret-v1",
      FINLENS_DEMO_SWEEP_SECRET: "local-demo-browser-test-sweep-secret-v1",
      ...(live ? {} : { DEEPSEEK_API_KEY: "" }),
    },
  },
});
