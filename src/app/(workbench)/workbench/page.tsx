import type { Metadata } from "next";
import { IdSchema } from "@/contracts/dto";
import { WorkbenchPage } from "@/components/finlens/workbench-page";
import { DemoGate } from "@/components/finlens/demo-gate";
import { localFixtureEnabled } from "@/server/platform/config";
import { demoPageAccess } from "@/server/platform/demo-page";

export const metadata: Metadata = { title: "策略工作台 · FinLens AI" };

export default async function Page({ searchParams }: { searchParams: Promise<{ saved?: string | string[] }> }) {
  const id = IdSchema.safeParse((await searchParams).saved);
  const demo = await demoPageAccess();
  if (demo) return <DemoGate page="workbench" {...demo}>
    {demo.session && <WorkbenchPage key={id.data ?? "new"} savedId={id.data} fixture />}
  </DemoGate>;
  const fixture = localFixtureEnabled();
  return <WorkbenchPage key={id.data ?? "new"} savedId={id.data} fixture={fixture} />;
}
