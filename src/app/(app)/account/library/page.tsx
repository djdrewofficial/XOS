import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { redirect } from "next/navigation";
import { getMe } from "@/lib/auth";
import { Section, Row, Note } from "@/components/SettingsForm";
import LibraryPairingPanel from "@/components/prep/LibraryPairingPanel";
import LibraryDevicesList from "@/components/prep/LibraryDevicesList";
import AccountNav from "../AccountNav";

export const dynamic = "force-dynamic";

/** Self-service Mac pairing for any linked staff login. Lives under My Account
    (not Settings) so DJs on the field-staff tier, who have no Settings access,
    can pair their own computers. Admins also see and can revoke everyone's. */
export default async function AccountLibraryPage() {
  const supabase = await createClient();
  const me = await getMe(supabase);
  if (!me || me.accountType !== "staff") redirect("/login");
  if (!me.employeeId) {
    return (
      <div className="max-w-[1000px]">
        <AccountNav active="library" />
        <div className="card p-8 text-center text-sm text-zinc-500">
          Your login isn&apos;t linked to a staff profile, so you can&apos;t pair a Mac here.
        </div>
      </div>
    );
  }

  const admin = createAdminClient();
  const isAdmin = me.role === "master_admin" || me.role === "admin";
  let devicesQuery = admin
    .from("dj_library_devices")
    .select(
      "id, label, app_version, last_seen_at, revoked_at, created_at, employee_id, employees(first_name, last_name)",
    )
    .order("created_at", { ascending: false });
  if (!isAdmin) devicesQuery = devicesQuery.eq("employee_id", me.employeeId);
  const { data: devices, error } = await devicesQuery;

  const setupNeeded = Boolean(
    error && /relation|does not exist|schema cache/i.test(error.message),
  );

  return (
    <div className="max-w-3xl">
      <AccountNav active="library" />
      <h2 className="text-lg font-semibold mb-1">Music Library Scanner</h2>
      <p className="text-sm text-zinc-500 mb-6">
        Pair your Mac to index your drives (tags and relative paths only — never audio). Use Prep Mode on an event to match requests and export a Serato crate.
      </p>

      {setupNeeded ? (
        <div className="rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-100">
          One-time setup needed: apply migration <code>00255_dj_library_and_prep.sql</code> before pairing.
        </div>
      ) : (
        <>
          <Section title="Pair a Mac">
            <Note>
              Generate a short code in XOS, enter it in the Library Scanner app. The app stores a device token in the macOS Keychain. Revoke anytime below.
            </Note>
            <Row label="New pairing code">
              <LibraryPairingPanel />
            </Row>
          </Section>

          <Section title={isAdmin ? "All devices" : "My devices"}>
            <LibraryDevicesList
              devices={(devices ?? []).map((d) => ({
                id: d.id as string,
                label: d.label as string,
                appVersion: (d.app_version as string | null) ?? null,
                lastSeenAt: (d.last_seen_at as string | null) ?? null,
                revokedAt: (d.revoked_at as string | null) ?? null,
                createdAt: d.created_at as string,
                ownerName: (() => {
                  const emp = d.employees as unknown as { first_name?: string; last_name?: string } | null;
                  if (!emp) return null;
                  return `${emp.first_name ?? ""} ${emp.last_name ?? ""}`.trim();
                })(),
              }))}
              showOwner={isAdmin}
            />
          </Section>
        </>
      )}
    </div>
  );
}
