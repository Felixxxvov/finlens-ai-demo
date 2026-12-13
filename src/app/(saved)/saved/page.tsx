import type { Metadata } from "next";
import { SavedPage } from "@/components/finlens/saved-page";
import { DemoGate } from "@/components/finlens/demo-gate";
import { localFixtureEnabled } from "@/server/platform/config";
import { demoPageAccess } from "@/server/platform/demo-page";

export const metadata: Metadata = { title: "我的策略 · FinLens AI" };
export const dynamic = "force-dynamic";

export default async function Page() {
  const demo = await demoPageAccess();
  if (demo) return <DemoGate page="saved" {...demo}>{demo.session && <SavedPage fixture />}</DemoGate>;
  const fixture = localFixtureEnabled();
  return <SavedPage fixture={fixture} />;
}
