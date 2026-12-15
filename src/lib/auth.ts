/* Server-side identity + permissions. The one place that turns the signed-in
   Supabase user into { role, effective access per module, landing page }, and
   the guard helpers pages/actions use. Server-only (imports the server client). */

import { cache } from "react";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { isFieldStaffRole } from "@/lib/fieldStaffRole";
import {
  resolveAccessMap,
  accessAtLeast,
  defaultAccess,
  isOwnerEmail,
  DENY_ALL_ACCESS,
  DEFAULT_LANDING,
  type Access,
  type Role,
} from "@/lib/permissions";

type Client = SupabaseClient;

export type AccountType = "staff" | "client" | "event_guest";

export type Me = {
  userId: string;
  /** Which kind of user this is. Non-staff (client/event_guest) live in the
      planning portal and have no admin-screen access. */
  accountType: AccountType;
  employeeId: string | null;
  /** Staff permission tier (only meaningful when accountType === "staff"). */
  role: Role;
  /** Effective access per module key (master_admin = all "edit"). */
  can: Record<string, Access>;
  /** Where this person should land after login. */
  landing: string;
  /** Field staff (employee / marketing tier, or a staff row with no tier): sees
      ONLY events they are assigned to (event_staff) and no money except their
      own wage. Mirrors the database's xos_is_field_staff() (migration 00217);
      office tiers (master_admin / admin / salesperson) are false. */
  fieldStaff: boolean;
};

export { OFFICE_ROLES, isFieldStaffRole } from "@/lib/fieldStaffRole";

const NO_ACCESS: Record<string, Access> = {};

/** Load the current user with their resolved account type, role, permission map
    and landing. Client/Event-Guest accounts route to the portal with no admin
    access. Deny-by-default: a signed-in user with no employee row gets NO access
    (routed to /no-access) — the only exception is an OWNER_EMAILS break-glass
    match, which bootstraps master_admin so the owner can never be locked out.
    Returns null if not signed in. */
export const getMe = cache(async function getMe(supabase?: Client): Promise<Me | null> {
  const sb = supabase ?? (await createClient());
  const {
    data: { user },
  } = await sb.auth.getUser();
  if (!user) return null;
  return resolveMe(sb, user);
});

/** getMe for a mobile (Bearer-token) request. The anon client carries the JWT in
    its Authorization header — so its RLS reads are user-scoped like a web session
    — but auth.getUser() needs the token passed explicitly (there's no stored
    session). Returns the same Me the web would resolve, or null if the token is
    invalid. Lets mobile routes reuse the exact web RBAC (see requireMobileStaffModule). */
export async function getMobileMe(supabase: Client, token: string): Promise<Me | null> {
  const { data, error } = await supabase.auth.getUser(token);
  if (error || !data?.user) return null;
  return resolveMe(supabase, data.user);
}

/** Resolve a signed-in user's account type, role, permission map and landing.
    Shared by getMe (web/cookie) and getMobileMe (mobile/Bearer) so both honor the
    identical RBAC. `user` is the already-authenticated auth user. */
async function resolveMe(sb: Client, user: { id: string; email?: string }): Promise<Me> {
  // accounts + employees by auth id in parallel. Prefer accounts.employee_id when
  // it points at a different row (same order the web used to resolve sequentially).
  const [{ data: account }, { data: empByAuth }] = await Promise.all([
    sb.from("accounts").select("account_type, employee_id").eq("auth_user_id", user.id).maybeSingle(),
    sb
      .from("employees")
      .select("id, permission_tier, landing_page, is_active")
      .eq("auth_user_id", user.id)
      .maybeSingle(),
  ]);

  // External users (client / event guest) → portal, no admin screens.
  if (account && account.account_type !== "staff") {
    return {
      userId: user.id,
      accountType: account.account_type as AccountType,
      employeeId: null,
      role: "employee",
      can: NO_ACCESS,
      landing: "/portal",
      fieldStaff: false,
    };
  }

  let emp = empByAuth;
  if (account?.employee_id && account.employee_id !== empByAuth?.id) {
    const { data: empById } = await sb
      .from("employees")
      .select("id, permission_tier, landing_page, is_active")
      .eq("id", account.employee_id)
      .maybeSingle();
    emp = empById;
  }

  // Deactivated employees keep their row (payroll history) but lose staff access
  // on every request — including an already-open session.
  if (emp && emp.is_active === false) {
    emp = null;
  }

  // No employee row → this user has no staff identity. DENY by default. The one
  // exception is a configured owner email (OWNER_EMAILS), which break-glass
  // bootstraps master_admin so the owner can't be locked out of their own app.
  if (!emp) {
    if (isOwnerEmail(user.email)) {
      return {
        userId: user.id,
        accountType: "staff",
        employeeId: null,
        role: "master_admin",
        can: resolveAccessMap("master_admin", [], []),
        landing: DEFAULT_LANDING.master_admin,
        fieldStaff: false,
      };
    }
    return {
      userId: user.id,
      accountType: "staff",
      employeeId: null,
      role: "employee",
      can: DENY_ALL_ACCESS,
      landing: "/no-access",
      fieldStaff: false,
    };
  }

  const role = emp.permission_tier as Role;
  const employeeId = emp.id as string;

  if (role === "master_admin") {
    return {
      userId: user.id,
      accountType: "staff",
      employeeId,
      role,
      can: resolveAccessMap(role, [], []),
      landing: emp?.landing_page || DEFAULT_LANDING.master_admin,
      fieldStaff: false,
    };
  }

  // Permissions + role landing default in parallel (user landing short-circuits).
  const [{ data: roleRows }, { data: userRows }, landing] = await Promise.all([
    sb.from("role_permissions").select("module, access").eq("role", role),
    employeeId
      ? sb.from("employee_permissions").select("module, access").eq("employee_id", employeeId)
      : Promise.resolve({ data: [] as { module: string; access: Access }[] }),
    resolveLanding(sb, role, emp?.landing_page ?? null),
  ]);

  const can = resolveAccessMap(
    role,
    (roleRows ?? []) as { module: string; access: Access }[],
    (userRows ?? []) as { module: string; access: Access }[],
  );

  return { userId: user.id, accountType: "staff", employeeId, role, can, landing, fieldStaff: isFieldStaffRole(role) };
}

/** Per-user override → role default → hardcoded fallback. */
async function resolveLanding(
  sb: Client,
  role: Role,
  userLanding: string | null,
): Promise<string> {
  if (userLanding) return userLanding;
  const { data } = await sb
    .from("role_settings")
    .select("landing_page")
    .eq("role", role)
    .maybeSingle();
  return data?.landing_page || DEFAULT_LANDING[role] || "/";
}

/** Effective access for a single module for the current user. */
export async function moduleAccess(moduleKey: string, supabase?: Client): Promise<Access> {
  const me = await getMe(supabase);
  if (!me) return "none";
  return me.can[moduleKey] ?? defaultAccess(me.role, moduleKey);
}

/** Guard a server action so only the master admin (owner) can run it. Throws
    otherwise. Use for privilege-sensitive actions (editing permission tiers,
    the permission grid, etc.) that RBAC modules don't adequately protect. */
export async function requireMaster(supabase?: Client): Promise<void> {
  const me = await getMe(supabase);
  if (!me || me.accountType !== "staff" || me.role !== "master_admin") {
    throw new Error("Not authorized.");
  }
}

/** Guard a page or server action: redirect (pages) / throw (actions) unless the
    current user has at least `need` access to `moduleKey`. */
export async function requireModule(
  moduleKey: string,
  need: Access = "view",
  opts: { mode?: "redirect" | "throw"; supabase?: Client } = {},
): Promise<void> {
  const me = await getMe(opts.supabase);
  const have = me?.can[moduleKey] ?? "none";
  if (me && accessAtLeast(have, need)) return;
  if (opts.mode === "throw") throw new Error("Not authorized.");
  redirect(me ? me.landing : "/login");
}
