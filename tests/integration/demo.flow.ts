import { expect, test, type Page } from "@playwright/test";
import { createHmac, randomUUID } from "node:crypto";
import { businessRoutes } from "../../src/contracts/api";
import { demoDataNotice } from "../../src/contracts/demo-label";

const origin = `http://127.0.0.1:${process.env.FINLENS_T09_LIVE === "1" ? 3106 : 3105}`;
const phrase = "帮我筛选经营改善、估值合理、走势相对稳定的汽车行业公司。";
const version = { "X-FinLens-Contract": "v1" };
const parameters = {
  revenue_yoy: ["gte", "0"], profit_yoy: ["gte", "-150"], pe_ttm: ["lte", "20"],
  volatility_20d: ["lte", "2"], max_drawdown_60d: ["lte", "10"],
} as const;

function demoTestResponse(page: Page, path: string, action?: string) {
  return page.waitForResponse((response) => new URL(response.url()).pathname === path &&
    (!action || response.request().postDataJSON()?.action === action));
}

async function editDemoRules(page: Page) {
  const rows = page.locator("fieldset");
  const add = page.getByRole("button", { name: "添加条件" });
  const confirm = page.getByRole("button", { name: "确认策略", exact: true });
  const execute = page.getByRole("button", { name: "执行筛选", exact: true });
  const fields = new Map<string, number>();
  for (let i = 0; i < await rows.count(); i++) fields.set(await rows.nth(i).getByRole("combobox").first().inputValue(), i + 1);
  for (const [metric, [op, threshold]] of Object.entries(parameters)) {
    let row = fields.get(metric);
    if (!row) {
      await add.click();
      row = await rows.count();
      await rows.nth(row - 1).getByRole("combobox").first().selectOption(metric);
      fields.set(metric, row);
    }
    await page.getByLabel(`条件 ${row} 比较符`).selectOption(op);
    await page.getByLabel(`条件 ${row} 阈值`).fill(threshold);
  }
  const pe = page.getByLabel(`条件 ${fields.get("pe_ttm")} 阈值`);
  await add.click();
  const conflict = await rows.count();
  await rows.nth(conflict - 1).getByRole("combobox").first().selectOption("pe_ttm");
  await page.getByLabel(`条件 ${conflict} 比较符`).selectOption("gte");
  const invalid = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/strategy" &&
    response.request().postDataJSON()?.strategy.conditions.some((row: { metricId: string; threshold: string }) =>
      row.metricId === "pe_ttm" && row.threshold === "21"));
  await page.getByLabel(`条件 ${conflict} 阈值`).fill("21");
  expect(businessRoutes.strategy.validate.parse(await (await invalid).json())).toMatchObject({ status: "ok", data: { valid: false } });
  await expect(confirm).toBeDisabled();
  await page.getByRole("button", { name: `删除条件 ${conflict}` }).click();
  await expect(execute).toBeDisabled();
  await expect(confirm).toBeEnabled();
  return { pe, confirm, execute };
}

async function enter(page: Page) {
  const catalog = demoTestResponse(page, "/api/catalog");
  await page.goto("/workbench");
  await expect(page.getByRole("heading", { name: "评审访问" })).toBeVisible();
  await page.getByLabel("评审访问码").fill(process.env.FINLENS_DEMO_ACCESS_CODE!);
  await page.getByRole("button", { name: "进入演示" }).click();
  expect(businessRoutes.catalog.response.parse(await (await catalog).json())).toMatchObject({
    status: "ok", data: { universes: [{ ref: { id: "auto-synthetic-demo" }, dataLabel: "fixture" }] },
  });
  await expect(page.getByText(demoDataNotice, { exact: false }).first()).toBeVisible();
  await expect.poll(async () => (await page.context().cookies()).some(({ name, httpOnly }) => name === "finlens_demo" && httpOnly)).toBe(true);
}

test("HTTP denies missing, invalid, cross-origin and cross-mode access", async ({ request }) => {
  expect((await request.get("/api/catalog", { headers: version })).status()).toBe(401);
  const admit = (headers: Record<string, string>) => request.post("/api/session", { headers: { ...version, Origin: origin, ...headers }, data: {} });
  expect((await admit({})).status()).toBe(403);
  expect((await admit({ "X-FinLens-Demo-Code": "invalid" })).status()).toBe(403);
  expect((await admit({ Origin: "https://other.invalid", "X-FinLens-Demo-Code": process.env.FINLENS_DEMO_ACCESS_CODE! })).status()).toBe(403);
  expect((await request.post("/api/internal/demo-sweep", { data: {} })).status()).toBe(403);
  const stamp = String(Date.now());
  const signedSweep = createHmac("sha256", "local-demo-browser-test-sweep-secret-v1")
    .update(`finlens-demo-sweep-v1:loopback:${stamp}:a`).digest("hex");
  const sweep = await request.post("/api/internal/demo-sweep", { headers: {
    "X-FinLens-Sweep-Time": stamp, "X-FinLens-Sweep-Shard": "a", "X-FinLens-Sweep-Signature": signedSweep,
  } });
  expect(sweep.status()).toBe(200);
  const access = await admit({ "X-FinLens-Demo-Code": process.env.FINLENS_DEMO_ACCESS_CODE! });
  expect(access.status()).toBe(200);
  expect(access.headers()["set-cookie"]).toMatch(/^finlens_demo=.*HttpOnly/);
  expect((await request.post("/api/intent", { headers: { ...version, Origin: origin }, data: {} })).status()).toBe(403);
  const { csrfToken } = (await access.json()).data;
  for (let i = 0; i <= 24; i++) {
    const capped = await request.post("/api/intent", { headers: { ...version, Origin: origin,
      "X-CSRF-Token": csrfToken }, data: {} });
    expect(capped.status()).toBe(i === 24 ? 429 : 400);
  }
  expect((await request.get("/api/snapshots", { headers: version,
    params: { universeId: "auto-development", universeVersion: "pool-v1" } })).status()).toBe(404);
  const catalog = await request.get("/api/catalog", { headers: version });
  expect(await catalog.json()).toMatchObject({ data: { universes: [{ dataLabel: "fixture",
    members: [1, 2, 3, 4, 5].map((i) => ({ code: `99990${i}.SH`, name: expect.stringContaining("（虚构）") })) }] } });
});

test("production browser confirms, runs, explains, compares, saves and restores the five metrics", async ({ page }) => {
  const live = process.env.FINLENS_T09_LIVE === "1";
  await enter(page);
  const parse = demoTestResponse(page, "/api/intent", "parse");
  await page.getByLabel("选股意图").fill(phrase);
  await page.getByRole("button", { name: "解析意图", exact: true }).click();
  const parsed = await parse;
  const initial = businessRoutes.intent.response.parse(await parsed.json());
  const modelIds = [initial.requestId];
  if (live) {
    if (initial.status !== "ok") throw new Error(`DeepSeek parse ${parsed.status()} ${initial.error.code} request ${initial.requestId}`);
    expect(initial.data).toMatchObject({ origin: "live_model", originalText: phrase, clarification: expect.any(Object) });
    let proposal = initial.data;
    for (let turn = 0; proposal.clarification && turn < 4; turn++) {
      const question = proposal.clarification;
      const option = question.options.find(({ id }) => id === "all-candidates") ?? question.options[0];
      const clarified = demoTestResponse(page, "/api/intent", "clarify");
      await page.getByRole("button", { name: option.label, exact: true }).click();
      const answer = await clarified;
      const data = businessRoutes.intent.response.parse(await answer.json());
      if (data.status !== "ok") throw new Error(`DeepSeek clarify ${answer.status()} ${data.error.code} request ${data.requestId}`);
      expect(data.data).toMatchObject({ origin: "live_model", draft: expect.any(Object) });
      modelIds.push(data.requestId);
      proposal = data.data;
    }
    expect(proposal.clarification).toBeNull();
    await page.getByRole("button", { name: "接受提议", exact: true }).click();
  } else {
    expect(initial).toMatchObject({ status: "error", error: { code: "LLM_AUTH" } });
    await expect(page.getByText(/尚未配置，可手动编辑条件/).first()).toBeVisible();
    await page.getByRole("button", { name: "手动编辑" }).click();
  }

  const { pe, confirm, execute } = await editDemoRules(page);
  const receipt = demoTestResponse(page, "/api/strategy", "confirm");
  await confirm.click();
  const confirmation = businessRoutes.strategy.confirm.parse(await (await receipt).json());
  expect(confirmation.status).toBe("ok");
  await expect(execute).toBeEnabled();
  const screen = demoTestResponse(page, "/api/runs", "screen");
  await execute.click();
  const screenResponse = await screen;
  const result = businessRoutes.runs.screen.parse(await screenResponse.json());
  if (result.status !== "ok") throw new Error(`Screen ${result.error.code} request ${result.requestId}`);
  expect(result.data).toMatchObject({ dataLabel: "fixture", counts: { included: 1, excluded: 2, pending: 2 },
    saveProjection: { dataLabel: "fixture" } });
  expect(result.data.strategy.conditions).toHaveLength(5);
  const original = screenResponse.request();
  const headers = await original.allHeaders();
  const replay = await page.request.post("/api/runs", {
    headers: { ...version, Origin: origin, "Content-Type": "application/json", "Idempotency-Key": headers["idempotency-key"],
      "X-CSRF-Token": headers["x-csrf-token"] }, data: original.postData()!,
  });
  expect(businessRoutes.runs.screen.parse(await replay.json())).toMatchObject({ status: "ok", data: { runId: result.data.runId } });

  const path = `/api/runs/${result.data.runId}/evidence/999901.SH`;
  const evidence = demoTestResponse(page, path);
  await page.getByRole("button", { name: "查看证据 云弦汽车（虚构）" }).click();
  expect((await evidence).status()).toBe(200);
  const drawer = page.getByRole("dialog", { name: "云弦汽车（虚构）" });
  await expect(drawer.getByText(demoDataNotice, { exact: true })).toBeVisible();
  const raw = page.waitForResponse((response) => response.url().includes(path + "?evidenceId="));
  await drawer.getByRole("button", { name: "查看原始字段" }).first().click();
  const detail = businessRoutes.evidence.response.parse(await (await raw).json());
  expect(detail).toMatchObject({ data: { evidence: [{ inputs: expect.arrayContaining([
    expect.objectContaining({ source: { provider: "fixture", locator: expect.stringContaining(demoDataNotice) } }),
  ]) }] } });
  await page.keyboard.press("Escape");

  await pe.fill("25");
  await expect(execute).toBeDisabled();
  await confirm.click();
  const difference = demoTestResponse(page, "/api/runs", "diff");
  await page.getByRole("button", { name: "同快照对比" }).click();
  const diff = businessRoutes.runs.diff.parse(await (await difference).json());
  expect(diff).toMatchObject({ status: "ok", data: { baseRunId: result.data.runId, snapshot: result.data.snapshot,
    beforeThreshold: "20", afterThreshold: "25", after: { dataLabel: "fixture", counts: { included: 2, excluded: 1, pending: 2 } } } });
  await page.getByRole("button", { name: "保存本次运行" }).click();
  await page.getByLabel("策略名称").fill("合成汽车演示回归");
  await page.getByRole("button", { name: "保存策略", exact: true }).click();
  await expect(page.getByText(/已保存「合成汽车演示回归」/)).toBeVisible();
  await page.getByRole("link", { name: "我的策略", exact: true }).click();
  await expect(page.getByText("历史标的证据")).toBeVisible();
  await expect(page.getByRole("button", { name: /合成汽车演示回归/ })).toContainText(demoDataNotice);
  await page.reload();
  await page.getByRole("link", { name: "继续编辑" }).click();
  await expect(page.getByText("已保存规则 · 5 条条件")).toBeVisible();
  await expect(execute).toBeDisabled();
  expect(await page.evaluate(() => Object.keys(localStorage).filter((key) => key.startsWith("finlens")))).toHaveLength(0);
  expect((await page.request.get(`/api/runs/${randomUUID()}/evidence/999901.SH`, { headers: version })).status()).toBe(404);
  console.info(JSON.stringify({ live, modelIds, confirm: confirmation.requestId, run: result.requestId,
    replay: (await replay.json()).requestId, evidence: detail.requestId, diff: diff.requestId, snapshot: result.data.snapshot.id }));
});
