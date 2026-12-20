import { requireModule } from "@/lib/auth";
import AppMigrationSender from "@/components/AppMigrationSender";
import { APP_MIGRATION_MAX_BATCH } from "@/lib/appMigrationLogic";

export const dynamic = "force-dynamic";

export default async function AppMigrationPage() {
  await requireModule("settings", "edit", { mode: "redirect" });

  return (
    <div className="mx-auto max-w-6xl space-y-4">
      <div>
        <h1 className="page-title">App Migration Sender</h1>
        <p className="mt-1 max-w-3xl text-sm text-zinc-500">
          Move upcoming booked clients from Vibo to the Xpress DJs App in controlled date batches. Uses your existing
          App Migration email and SMS templates (join links, branded shell, and outbox logging included). Max{" "}
          {APP_MIGRATION_MAX_BATCH} events per send.
        </p>
      </div>
      <AppMigrationSender />
    </div>
  );
}
