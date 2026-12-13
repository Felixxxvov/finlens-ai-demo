import { writeFileSync } from "node:fs";

const { NETLIFY, DEPLOY_ID, CONTEXT } = process.env;
if (NETLIFY !== "true" || !/^[a-zA-Z0-9_-]{1,80}$/.test(DEPLOY_ID ?? "") || !CONTEXT) {
  throw new Error("Netlify deploy metadata is unavailable");
}
const config = { id: DEPLOY_ID, production: CONTEXT === "production" };
writeFileSync(new URL("../netlify/deployment.mjs", import.meta.url),
  `export const netlifyDeployment = Object.freeze(${JSON.stringify(config)});\n`);
