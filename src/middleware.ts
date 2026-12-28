import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import {
  moduleForPath,
  resolveAccessMap,
  accessAtLeast,
  isOwnerEmail,
  TWO_FA_REQUIRED_ROLES,
  ROLES,
  type Access,
  type Role,
} from "@/lib/permissions";
import { fieldStaffMayAccessModule } from "@/lib/employeeHub";
import { isFieldStaffRole } from "@/lib/fieldStaffRole";
import {
  PERM_COOKIE,
  PERM_TTL_SEC,
  permCacheSecret,
  readPermSnap,
  signPermSnap,
  type PermSnap,
} from "@/lib/permSnapshot";
import { decideMfaGate } from "@/lib/mfaGate";
import { MFA_EMAIL_COOKIE, readMfaEmailStepUp, sessionIdFromAccessToken } from "@/lib/mfaStepUpCookie";
import { MFA_PASSKEY_COOKIE, readMfaPasskeyStepUp } from "@/lib/passkeyStepUpCookie";
import { TRUSTED_DEVICE_COOKIE } from "@/lib/trustedDevice";
import { verifyTrustedDeviceCookie } from "@/lib/trustedDeviceVerify";
import {
  TRUSTED_DEVICE_PROOF_COOKIE,
  isPrefetchRequest,
  trustedDeviceProofCookieOptions,
} from "@/lib/trustedDeviceProof";
import {
  IMPERSONATION_COOKIE,
  IMPERSONATION_MARK_COOKIE,
  IMPERSONATION_RECONCILE_PATH,
  needsImpersonationReconcile,
  readImpersonationSnap,
} from "@/lib/impersonation";
import { mobileResetResponseHeaders, sameHostRecoveryRedirect } from "@/lib/passwordResetPath";

/** Supabase Auth "Send SMS" hook. Supabase's servers POST the phone OTP here
    with no staff session and no Cloudflare `x-origin-verify` header (the call
    is not browser traffic, and a direct hit on the Netlify origin never gets
    the header). Exempt this exact path from both the origin lock and the
    login wall. Do not widen it to `/api/auth/*` — those pages stay session-gated.
    The request is authenticated by the Standard Webhooks signature
    (SEND_SMS_HOOK_SECRET) inside the route, not by the shared origin secret. */
function isAuthSendSmsHook(pathname: string) {
  return pathname === "/api/auth/hooks/send-sms";
}

/** Sign-in for another app (/sso/*): remember where to come back to after login/2FA. */
function withNext(url: URL, request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  url.search = pathname.startsWith("/sso/") ? `?next=${encodeURIComponent(pathname + search)}` : "";
  return url;
}

type PendingCookie = { name: string; value: string; options?: Parameters<NextResponse["cookies"]["set"]>[2] };

type Gate =
  | { kind: "external"; accountType: "client" | "event_guest" }
  | { kind: "nostaff" }
  | { kind: "staff"; role: Role; empId: string | null; can: Record<string, Access> | null };

function isRole(value: string): value is Role {
  return ROLES.some(([id]) => id === value);
}

function isAccess(value: string): value is Access {
  return value === "none" || value === "view" || value === "edit";
}

/** A signed snapshot is trusted only when its shape matches what the gate stores. */
function gateFromSnap(snap: PermSnap | null): Gate | null {
  if (!snap || !isRole(snap.role)) return null;
  if (snap.accountType !== "staff") {
    return { kind: "external", accountType: snap.accountType };
  }
  if (snap.role === "master_admin") {
    return { kind: "staff", role: "master_admin", empId: snap.empId, can: null };
  }
  if (!snap.empId) return { kind: "nostaff" };
  if (!snap.can) return null;
  const can: Record<string, Access> = {};
  for (const [key, value] of Object.entries(snap.can)) {
    if (!isAccess(value)) return null;
    can[key] = value;
  }
  return { kind: "staff", role: snap.role, empId: snap.empId, can };
}

export async function middleware(request: NextRequest) {
  // Local-only fixture gallery for event page v2 screenshots. No auth, no
  // production DB — gated by EVENT_PAGE_V2_PREVIEW=1 (never set in prod).
  if (
    process.env.EVENT_PAGE_V2_PREVIEW === "1" &&
    request.nextUrl.pathname.startsWith("/dev/event-v2-preview")
  ) {
    return NextResponse.next();
  }

  // Origin lock: force all human/staff traffic through Cloudflare's WAF. A
  // Cloudflare Transform Rule stamps a secret header on every proxied request;
  // direct hits to the raw *.netlify.app origin lack it and are refused, so an
  // attacker can't reach the app around the firewall. Fails OPEN when the secret
  // isn't set (inert until configured) and skips machine endpoints (webhooks /
  // cron / mobile) that self-authenticate and may be invoked off-Cloudflare.
  const originSecret = process.env.ORIGIN_VERIFY_SECRET;
  if (originSecret) {
    const p = request.nextUrl.pathname;
    const machineEndpoint =
      isAuthSendSmsHook(p) ||
      p.startsWith("/api/vibo/") || p.startsWith("/api/spotify/") ||
      p.startsWith("/api/mailgun/") || p.startsWith("/api/highlevel/") ||
      p.startsWith("/api/paypal/") || p.startsWith("/api/pay/") ||
      p.startsWith("/api/places") || p.startsWith("/api/mobile/") ||
      p.startsWith("/api/music/") || p.startsWith("/api/cron/") ||
      p.startsWith("/api/unsubscribe/") || p.startsWith("/api/fireflies/") ||
      p.startsWith("/api/comms-delivery") || p === "/api/mcp" || p.startsWith("/api/mcp/oauth/") ||
      p.startsWith("/api/library/");
    if (!machineEndpoint && request.headers.get("x-origin-verify") !== originSecret) {
      return new NextResponse("Forbidden", { status: 403 });
    }
  }

  // A rejected app recovery redirect lands on the Site URL root. Send that
  // token to the staff set-password page before the login wall, for a signed-in
  // or signed-out visit. The page still requires the staff MFA step. Nothing
  // else on the query is kept, and the token is not logged.
  const recovery = sameHostRecoveryRedirect(request.nextUrl);
  if (recovery) return NextResponse.redirect(recovery);

  let response = NextResponse.next({ request });
  // Session refreshes write cookies onto whichever response we actually return.
  // Redirects used to drop them, which invalidated the rotated refresh token and
  // left the next click hanging or logged out until a full reload.
  let pendingAuthCookies: PendingCookie[] = [];
  let permSet: { value: string; maxAge: number } | null = null;
  let clearMfaCookie = false;
  let clearPasskeyCookie = false;
  let trustedProofSet: { value: string; maxAge: number } | null = null;
  let clearTrustedProof = false;
  const prefetch = isPrefetchRequest(request.headers);

  const finish = (res: NextResponse) => {
    for (const c of pendingAuthCookies) res.cookies.set(c.name, c.value, c.options);
    if (clearMfaCookie) {
      res.cookies.set(MFA_EMAIL_COOKIE, "", {
        httpOnly: true,
        sameSite: "lax",
        secure: process.env.NODE_ENV === "production",
        path: "/",
        maxAge: 0,
      });
    }
    if (clearPasskeyCookie) {
      res.cookies.set(MFA_PASSKEY_COOKIE, "", {
        httpOnly: true,
        sameSite: "lax",
        secure: process.env.NODE_ENV === "production",
        path: "/",
        maxAge: 0,
      });
    }
    if (clearTrustedProof) {
      res.cookies.set(TRUSTED_DEVICE_PROOF_COOKIE, "", trustedDeviceProofCookieOptions(0));
    } else if (trustedProofSet) {
      res.cookies.set(
        TRUSTED_DEVICE_PROOF_COOKIE,
        trustedProofSet.value,
        trustedDeviceProofCookieOptions(trustedProofSet.maxAge),
      );
    }
    if (permSet) {
      res.cookies.set(PERM_COOKIE, permSet.value, {
        httpOnly: true,
        sameSite: "lax",
        secure: process.env.NODE_ENV === "production",
        path: "/",
        maxAge: permSet.maxAge,
      });
    }
    return res;
  };

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
          response = NextResponse.next({ request });
          pendingAuthCookies = cookiesToSet;
        },
      },
    }
  );

  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user && request.cookies.get(MFA_EMAIL_COOKIE)) clearMfaCookie = true;
  if (!user && request.cookies.get(MFA_PASSKEY_COOKIE)) clearPasskeyCookie = true;

  const { pathname } = request.nextUrl;
  // PUBLIC routes: client signing links + machine endpoints (webhook/cron do
  // their own auth — Mailgun HMAC and the CRON_SECRET bearer token; /api/mobile
  // verifies the XOS Mobile app's Supabase JWT itself). /api/auth/hooks/send-sms
  // is the one Auth path in this list: no session, signature checked in the route.
  // /auth/* stays public so password reset works with no session:
  //   /auth/forgot-password  request a Supabase reset email
  //   /auth/set-password     land from that email and choose a new password
  // (also the staff invite / admin reset landing). /login is public below.
  const isPublic =
    isAuthSendSmsHook(pathname) ||
    pathname.startsWith("/app-privacy") ||
    pathname.startsWith("/app-terms") ||
    pathname.startsWith("/app-data-deletion") ||
    pathname.startsWith("/support") ||
    pathname.startsWith("/privacy") ||
    pathname.startsWith("/terms") ||
    pathname.startsWith("/sign/") ||
    pathname.startsWith("/j/") ||
    // Dev-only planner redesign fixture (page also 404s in production).
    (process.env.NODE_ENV === "development" && pathname === "/portal/plan/demo-ui") ||
    pathname.startsWith("/.well-known/") ||
    pathname.startsWith("/pay/") ||
    pathname.startsWith("/welcome/") ||
    pathname.startsWith("/proposal/") ||
    pathname.startsWith("/offer/") ||
    pathname.startsWith("/p/") ||
    pathname.startsWith("/vibo/") ||
    pathname.startsWith("/start/") ||
    pathname.startsWith("/auth/") ||
    pathname.startsWith("/api/vibo/") ||
    pathname.startsWith("/api/start/") ||
    pathname.startsWith("/api/spotify/") ||
    pathname.startsWith("/api/mailgun/") ||
    pathname.startsWith("/api/fireflies/") ||
    pathname.startsWith("/api/highlevel/") ||
    pathname.startsWith("/api/paypal/") ||
    pathname.startsWith("/api/pay/") ||
    pathname.startsWith("/api/places") ||
    pathname.startsWith("/api/mobile/") ||
    pathname.startsWith("/api/music/") ||
    pathname.startsWith("/api/cron/") ||
    pathname.startsWith("/api/unsubscribe/") ||
    pathname.startsWith("/api/comms-delivery") ||
    pathname === "/api/mcp" ||
    pathname.startsWith("/api/mcp/oauth/") ||
    pathname.startsWith("/api/library/") ||
    pathname === "/api/passkey/authenticate/options" ||
    pathname === "/api/passkey/authenticate/verify";
  // The mobile reset bridge and join-link landing are public for a signed-out
  // visit. These headers keep tokens out of caches, indexes, and the Referer
  // on any later request.
  if (pathname === "/auth/reset" || pathname.startsWith("/j/")) {
    for (const [name, value] of Object.entries(mobileResetResponseHeaders())) {
      response.headers.set(name, value);
    }
  }
  if (isPublic) return finish(response);

  const isLoginPage = pathname.startsWith("/login");
  if (!user && !isLoginPage) {
    const url = request.nextUrl.clone();
    url.pathname = "/login";
    permSet = { value: "", maxAge: 0 };
    return finish(NextResponse.redirect(withNext(url, request)));
  }
  if (user && isLoginPage) {
    const url = request.nextUrl.clone();
    url.pathname = "/";
    return finish(NextResponse.redirect(url));
  }

  // Permission gate: block screens the signed-in user lacks "view" access to.
  // Master Admin bypasses; a user with no (active) employee row is denied
  // (routed to /no-access) unless they match the OWNER_EMAILS break-glass list.
  // /no-access maps to no module, so redirecting there can never loop. The gate
  // fails CLOSED on unexpected errors for protected app routes — login, 2FA,
  // account security, and password recovery stay reachable so the user can retry.
  if (user) {
    try {
      // Assurance level is read from the session JWT (no extra network hop) and
      // overlaps the permission lookup on a cache miss.
      const aalPromise = supabase.auth.mfa
        .getAuthenticatorAssuranceLevel()
        .then((r) => r.data)
        .catch(() => null);

      const secret = permCacheSecret();
      const cached = gateFromSnap(
        await readPermSnap(request.cookies.get(PERM_COOKIE)?.value, secret, user.id),
      );

      let gate: Gate;
      if (cached?.kind === "staff" && cached.empId) {
        // Permission cookie can outlive a deactivation by up to PERM_TTL_SEC —
        // always re-check is_active so an existing session loses staff access.
        const { data: empActive } = await supabase
          .from("employees")
          .select("is_active")
          .eq("id", cached.empId)
          .maybeSingle();
        if (!empActive || empActive.is_active === false) {
          gate = { kind: "nostaff" };
          permSet = { value: "", maxAge: 0 };
        } else {
          gate = cached;
        }
      } else if (cached) {
        gate = cached;
      } else {
        const [{ data: acct }, { data: emp }] = await Promise.all([
          supabase.from("accounts").select("account_type").eq("auth_user_id", user.id).maybeSingle(),
          supabase
            .from("employees")
            .select("id, permission_tier, is_active")
            .eq("auth_user_id", user.id)
            .maybeSingle(),
        ]);

        if (acct && acct.account_type !== "staff") {
          const accountType = acct.account_type === "event_guest" ? "event_guest" : "client";
          gate = { kind: "external", accountType };
          if (secret) {
            permSet = {
              value: await signPermSnap(
                { uid: user.id, exp: Math.floor(Date.now() / 1000) + PERM_TTL_SEC, accountType, role: "employee", empId: null },
                secret,
              ),
              maxAge: PERM_TTL_SEC,
            };
          }
        } else if (emp && emp.is_active !== false && isRole(emp.permission_tier)) {
          const role = emp.permission_tier;
          const empId = emp.id as string;
          let can: Record<string, Access> | null = null;
          if (role !== "master_admin") {
            const [{ data: roleRows }, { data: userRows }] = await Promise.all([
              supabase.from("role_permissions").select("module, access").eq("role", role),
              supabase.from("employee_permissions").select("module, access").eq("employee_id", empId),
            ]);
            can = resolveAccessMap(
              role,
              (roleRows ?? []) as { module: string; access: Access }[],
              (userRows ?? []) as { module: string; access: Access }[],
            );
          }
          gate = { kind: "staff", role, empId, can };
          if (secret) {
            permSet = {
              value: await signPermSnap(
                {
                  uid: user.id,
                  exp: Math.floor(Date.now() / 1000) + PERM_TTL_SEC,
                  accountType: "staff",
                  role,
                  empId,
                  ...(can ? { can } : {}),
                },
                secret,
              ),
              maxAge: PERM_TTL_SEC,
            };
          }
        } else if (isOwnerEmail(user.email)) {
          gate = { kind: "staff", role: "master_admin", empId: null, can: null };
          if (secret) {
            permSet = {
              value: await signPermSnap(
                {
                  uid: user.id,
                  exp: Math.floor(Date.now() / 1000) + PERM_TTL_SEC,
                  accountType: "staff",
                  role: "master_admin",
                  empId: null,
                },
                secret,
              ),
              maxAge: PERM_TTL_SEC,
            };
          }
        } else {
          gate = { kind: "nostaff" };
          if (secret) {
            permSet = {
              value: await signPermSnap(
                {
                  uid: user.id,
                  exp: Math.floor(Date.now() / 1000) + PERM_TTL_SEC,
                  accountType: "staff",
                  role: "employee",
                  empId: null,
                },
                secret,
              ),
              maxAge: PERM_TTL_SEC,
            };
          }
        }
      }

      if (gate.kind === "external") {
        if (!pathname.startsWith("/portal")) {
          const url = request.nextUrl.clone();
          url.pathname = "/portal";
          url.search = "";
          return finish(NextResponse.redirect(url));
        }
        return finish(response);
      }

      if (gate.kind === "nostaff") {
        if (!pathname.startsWith("/no-access")) {
          const url = request.nextUrl.clone();
          url.pathname = "/no-access";
          url.search = "";
          return finish(NextResponse.redirect(url));
        }
        return finish(response);
      }

      // Sign-in gate. Authenticator and text codes are Supabase factors: a
      // verified one makes nextLevel aal2, and the session has to reach aal2.
      // Email codes and passkeys are not Supabase factors. A signed cookie
      // bound to this user is the short proof; a passkey proof is enough on
      // its own. A remembered trusted device (DB-backed cookie) also satisfies
      // the gate so Email / Google / Apple on that browser skips the passkey
      // prompt. Every staff role has to enroll a passkey or a second factor.
      // An assurance-lookup failure still fails open, except an email factor
      // or a passkey already on the user is still required.
      //
      // Office "Log in as" is different: the admin already passed MFA, then we
      // mint a real target session without the target's password/passkey/2FA.
      // A signed impersonation cookie bound to the target satisfies the gate
      // for this browser only — it does not write trusted devices or passkey
      // proofs for the employee, and does not weaken normal staff sign-in.
      //
      // If the short snap is gone/expired but the longer mark remains (or an
      // open audit row will be found in Node), do NOT run the employee MFA
      // gate — restore the admin via the reconcile route instead.
      const stepUpSecret = permCacheSecret();
      const snapCookie = request.cookies.get(IMPERSONATION_COOKIE)?.value;
      const markCookie = request.cookies.get(IMPERSONATION_MARK_COOKIE)?.value;
      const impersonating = Boolean(await readImpersonationSnap(snapCookie, stepUpSecret, user.id));
      const staleLoginAs = !impersonating
        ? await needsImpersonationReconcile(snapCookie, markCookie, stepUpSecret, user.id)
        : false;
      if (staleLoginAs && pathname !== IMPERSONATION_RECONCILE_PATH) {
        const url = request.nextUrl.clone();
        url.pathname = IMPERSONATION_RECONCILE_PATH;
        url.search = "";
        return finish(NextResponse.redirect(url));
      }
      if (staleLoginAs && pathname === IMPERSONATION_RECONCILE_PATH) {
        // Let the Node route restore; skip employee MFA/enroll entirely.
        return finish(response);
      }
      let decision: ReturnType<typeof decideMfaGate> = "allow";
      if (!impersonating) {
        const aal = await aalPromise;
        const emailEnrolled = user.app_metadata?.email_mfa === true;
        const passkeyEnrolled = user.app_metadata?.passkey_mfa === true;
        const {
          data: { session },
        } = await supabase.auth.getSession();
        const sessionId = sessionIdFromAccessToken(session?.access_token);
        const emailStepUp = emailEnrolled
          ? await readMfaEmailStepUp(request.cookies.get(MFA_EMAIL_COOKIE)?.value, stepUpSecret, user.id, sessionId)
          : false;
        const passkeyStepUp = await readMfaPasskeyStepUp(
          request.cookies.get(MFA_PASSKEY_COOKIE)?.value,
          stepUpSecret,
          user.id,
          sessionId,
        );
        // Only hit the trusted-device table when short proofs did not already allow.
        // A short-lived signed proof cookie skips the select; touch RPC at most
        // every 15 minutes and never on prefetch. aal2 / enroll / challenge
        // decisions stay identical.
        let trustedDevice = false;
        if (!passkeyStepUp && !(emailEnrolled && emailStepUp) && aal?.currentLevel !== "aal2") {
          const verified = await verifyTrustedDeviceCookie(
            request.cookies.get(TRUSTED_DEVICE_COOKIE)?.value,
            user.id,
            stepUpSecret,
            {
              proofCookie: request.cookies.get(TRUSTED_DEVICE_PROOF_COOKIE)?.value,
              skipTouch: prefetch,
            },
          );
          trustedDevice = verified.trusted;
          if (verified.clearProof) clearTrustedProof = true;
          if (verified.proofValue && verified.proofMaxAge) {
            trustedProofSet = { value: verified.proofValue, maxAge: verified.proofMaxAge };
          }
        }
        decision = decideMfaGate({
          aalKnown: Boolean(aal),
          currentLevel: aal?.currentLevel,
          nextLevel: aal?.nextLevel,
          emailEnrolled,
          emailStepUp,
          passkeyEnrolled,
          passkeyStepUp,
          trustedDevice,
          roleRequiresMfa: TWO_FA_REQUIRED_ROLES.has(gate.role),
        });
      }
      // Passkey register/step-up routes enforce their own session checks.
      // Redirecting them would turn the ceremony into an HTML login page.
      const passkeyApi = pathname.startsWith("/api/passkey/");
      if (decision === "challenge" && !pathname.startsWith("/2fa") && !passkeyApi) {
        const url = request.nextUrl.clone();
        url.pathname = "/2fa";
        return finish(NextResponse.redirect(withNext(url, request)));
      }
      if (decision === "enroll" && !pathname.startsWith("/account/security") && !passkeyApi) {
        const url = request.nextUrl.clone();
        url.pathname = "/account/security";
        url.search = "";
        return finish(NextResponse.redirect(url));
      }

      // Field staff never create events — TopBar hides Add Event; block the route too.
      if (
        isFieldStaffRole(gate.role) &&
        (pathname === "/events/new" || pathname.startsWith("/events/new/"))
      ) {
        const url = request.nextUrl.clone();
        url.pathname = "/no-access";
        url.search = "";
        return finish(NextResponse.redirect(url));
      }

      const moduleKey = moduleForPath(pathname);
      if (moduleKey && gate.role !== "master_admin") {
        const can = gate.can ?? {};
        // Field staff: hub menu hides office directory tools; block those routes
        // even when the employee role still grants view (e.g. venues). Optional
        // modules (inbox, equipment) still work when granted.
        const allowed = isFieldStaffRole(gate.role)
          ? fieldStaffMayAccessModule(moduleKey, can)
          : accessAtLeast(can[moduleKey] ?? "none", "view");
        if (!allowed) {
          const url = request.nextUrl.clone();
          url.pathname = "/no-access";
          url.search = "";
          return finish(NextResponse.redirect(url));
        }
      }
    } catch (err) {
      console.error("permission gate error (failing closed):", err);
      // Keep sign-in / recovery / MFA enrollment reachable so a transient
      // lookup failure is retryable instead of a lockout.
      const recovery =
        pathname.startsWith("/login") ||
        pathname.startsWith("/2fa") ||
        pathname.startsWith("/account/security") ||
        pathname.startsWith("/auth/") ||
        pathname.startsWith("/api/passkey/") ||
        pathname.startsWith("/api/auth/");
      if (!recovery) {
        const url = request.nextUrl.clone();
        url.pathname = "/login";
        url.search = "";
        url.searchParams.set("error", "session");
        permSet = { value: "", maxAge: 0 };
        return finish(NextResponse.redirect(withNext(url, request)));
      }
    }
  }

  return finish(response);
}

export const config = {
  // Skip /.well-known entirely (AASA, Digital Asset Links, OAuth discovery):
  // Google/Apple crawl these with no session and no Cloudflare origin header.
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|\\.well-known/|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)",
  ],
};
