import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const names = ["FINLENS_DEMO_ACCESS_CODE", "FINLENS_DEMO_SWEEP_SECRET", "FINLENS_SESSION_SECRET", "DEEPSEEK_API_KEY"];
const patterns = names.flatMap((key) => {
  const value = process.env[key];
  return value && value.length >= 8
    ? [...new Set([value, encodeURIComponent(value), Buffer.from(value).toString("base64"), Buffer.from(value).toString("base64url")])]
      .map((pattern) => ({ key, bytes: Buffer.from(pattern) })) : [];
});
let files = 0;
function scan(root) {
  for (const file of readdirSync(root, { withFileTypes: true })) {
    const path = join(root, file.name);
    if (file.isDirectory()) { scan(path); continue; }
    if (!file.isFile()) continue;
    files++;
    const content = readFileSync(path);
    for (const { key, bytes } of patterns) {
      if (content.includes(bytes)) throw new Error(`Server variable ${key} found in a browser asset`);
    }
  }
}
scan(".next/static");
if (files === 0) throw new Error("No browser assets were scanned");
console.info(`Browser asset scan passed (${files} files; ${new Set(patterns.map(({ key }) => key)).size} configured server values checked)`);
