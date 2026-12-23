import { notFound } from "next/navigation";
import Planner from "@/components/planner/Planner";
import { DEMO_PLANNER_PROPS } from "@/components/planner/demoFixture";
import { isPlannerView, type PlannerView } from "@/components/planner/plannerModel";

export const dynamic = "force-dynamic";

/* Development-only visual QA fixture. Fictional demo couple. Not available in
   production builds. */
export default async function PlannerDemoUiPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string }>;
}) {
  if (process.env.NODE_ENV === "production") notFound();

  const sp = await searchParams;
  const tab = sp.tab;
  const initialView: PlannerView | null = isPlannerView(tab) ? tab : "overview";

  return (
    <div className="min-h-screen bg-[#f6f2ff]">
      <div className="border-b border-amber-200 bg-amber-50 px-4 py-2 text-center text-xs font-semibold text-amber-900">
        Demo UI fixture · fictional data only · not a live event
        {initialView ? ` · ${initialView}` : ""}
      </div>
      <Planner {...DEMO_PLANNER_PROPS} initialView={initialView} />
    </div>
  );
}
