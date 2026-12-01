/* Account provisioning — create logins, send branded invites, reset passwords.
   Uses the service-role admin client (bypasses RLS) so it must stay SERVER-ONLY:
   never import this into a client component. Invites/resets use Supabase
   `generateLink` to mint the action link, then deliver it through Mailgun so the
   email matches the rest of XOS. */

import { createAdminClient } from "@/lib/supabase/admin";
import { sendBrandedEmail } from "@/lib/mailgun";
import { appUrl } from "@/lib/signing";
import { applyOneTimeLink, ONE_TIME_PLACEHOLDER, RESET_APPROVAL_BODY } from "@/lib/oneTimeLink";
import { toE164 } from "@/lib/phone";
import { processSmsOutbox } from "@/lib/highlevel";
import { syncSubjectLoginPhone } from "@/lib/loginPhoneAdmin";
import { appJoinCodeEmailParts, joinLinkTagValues } from "@/lib/eventAccessServer";
import { placeAppJoinCode, placeJoinLinkTags } from "@/lib/eventAccess";

export type AccountType = "staff" | "client" | "event_guest";

type Admin = ReturnType<typeof createAdminClient>;

const SET_PASSWORD_URL = `${appUrl()}/auth/set-password`;
/* Everyone — staff, clients, and guests — sets their password on the universal
   web page /auth/set-password, which handles both PKCE code and hash-token
   recovery links and works on any device. (It previously deep-linked clients to
   "xpressclient://auth/set-password", which dead-ends on a laptop or a phone
   without the app installed.) CLIENT_APP_REDIRECT can override the client/guest
   target, but ONLY with an http(s) universal link / interstitial — a bare custom
   scheme is ignored so it can't reintroduce the dead end. The recovery target
   must also be in Supabase's Redirect-URL allowlist; the web URL already is
   because staff use it. */
function clientSetPasswordUrl(): string {
  const override = process.env.CLIENT_APP_REDIRECT?.trim();
  if (override && /^https?:\/\//i.test(override)) return override;
  return SET_PASSWORD_URL;
}
const setPasswordUrlFor = (type: AccountType) => (type === "staff" ? SET_PASSWORD_URL : clientSetPasswordUrl());

/** Find an existing auth user id by email (paged scan — fine at our scale). */
async function findAuthUserByEmail(admin: Admin, email: string): Promise<string | null> {
  const target = email.trim().toLowerCase();
  for (let page = 1; page <= 20; page++) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 200 });
    if (error || !data?.users?.length) return null;
    const match = data.users.find((u) => (u.email ?? "").toLowerCase() === target);
    if (match) return match.id;
    if (data.users.length < 200) return null;
  }
  return null;
}

/** Create the auth user if needed; return its id either way. New users are
    created email-confirmed with no password — they set one via the recovery link.
    The phone is applied by resolveLogin once this id exists. */
async function ensureAuthUser(admin: Admin, email: string): Promise<string> {
  const { data, error } = await admin.auth.admin.createUser({ email, email_confirm: true });
  if (data?.user) return data.user.id;
  const existing = await findAuthUserByEmail(admin, email);
  if (existing) return existing;
  throw new Error(error?.message ?? "Could not create or locate the login.");
}

type Subject = { type: AccountType; employeeId?: string; clientId?: string; eventGuestId?: string };

function subjectKey(s: Subject): { col: "employee_id" | "client_id" | "event_guest_id"; id: string | undefined } {
  if (s.type === "staff") return { col: "employee_id", id: s.employeeId };
  if (s.type === "client") return { col: "client_id", id: s.clientId };
  return { col: "event_guest_id", id: s.eventGuestId };
}

/** Resolve the ONE login for this person at their CURRENT email. If they're
    already linked to a login under an older email (the email was edited after
    the first invite), move that login to the new email instead of minting a
    second, unlinked login — an unlinked login signs in to "No access". If the
    new email already belongs to a stray unlinked login, adopt that one. Any
    stale accounts row for this person is removed so the upsert can't collide
    on the one-login-per-person index. */
async function resolveLogin(
  admin: Admin,
  s: Subject,
  email: string,
): Promise<{ userId: string; phoneNotice?: string }> {
  const { col, id } = subjectKey(s);
  let userId: string | null = null;

  if (id) {
    const { data: linked } = await admin.from("accounts").select("auth_user_id").eq(col, id).maybeSingle();
    const linkedId = (linked?.auth_user_id as string | undefined) ?? null;
    if (linkedId) {
      const { data: u } = await admin.auth.admin.getUserById(linkedId);
      if ((u?.user?.email ?? "").toLowerCase() === email) {
        userId = linkedId;
      } else if (u?.user) {
        const { error } = await admin.auth.admin.updateUserById(linkedId, { email, email_confirm: true });
        if (!error) userId = linkedId;
      }
    }
  }

  if (!userId) {
    const taken = await findAuthUserByEmail(admin, email);
    if (taken) {
      const { data: other } = await admin.from("accounts").select(col).eq("auth_user_id", taken).maybeSingle();
      const otherSubject = (other as Record<string, string | null> | null)?.[col] ?? null;
      if (other && otherSubject !== id) throw new Error(`${email} is already used by another XOS login.`);
      userId = taken;
    } else {
      userId = await ensureAuthUser(admin, email);
    }
  }

  if (id) await admin.from("accounts").delete().eq(col, id).neq("auth_user_id", userId);

  /* Copy the person record's phone onto the login. event_guests have no phone
     column, so those logins stay email-only. An empty staff/client phone is
     not cleared here — only an edit that removes a real number does that. */
  const phoneNotice = s.type === "event_guest" ? undefined : await syncSubjectLoginPhone(admin, s, userId);
  return { userId, phoneNotice };
}

/** Text a set-password link to staff. Queued through sms_log so the TCPA
    opt-out gate and HighLevel delivery apply like every other text. */
async function textLoginLink(admin: Admin, phone: string | null | undefined, body: string): Promise<boolean> {
  const to = toE164(phone ?? "");
  if (!to) return false;
  const { error } = await admin.from("sms_log").insert({ to_number: to, body, status: "queued" });
  if (error) return false;
  await processSmsOutbox(admin);
  return true;
}

/** A recovery link that lands on /auth/set-password (used for both invite and reset). */
async function recoveryActionLink(admin: Admin, email: string, redirectTo: string = SET_PASSWORD_URL): Promise<string> {
  const { data, error } = await admin.auth.admin.generateLink({
    type: "recovery",
    email,
    options: { redirectTo },
  });
  const link = data?.properties?.action_link;
  if (error || !link) throw new Error(error?.message ?? "Could not generate the link.");
  return link;
}

function button(href: string, label: string): string {
  return `<div style="text-align:center;margin:26px 0;">
    <a href="${href}" style="display:inline-block;background:#4b328e;background:linear-gradient(110deg,#4b328e,#8b6fd6);color:#fff;text-decoration:none;font-weight:700;font-size:15px;padding:13px 30px;border-radius:10px;">${label}</a>
  </div>`;
}

type AppLinks = { ios?: string | null; android?: string | null; web?: string | null };

/** App-store buttons appended to client invites so they can download and log in. */
function appLinksHtml(links: AppLinks | null): string {
  if (!links) return "";
  const rows = [
    links.ios ? button(links.ios, "Download for iPhone") : "",
    links.android ? button(links.android, "Download for Android") : "",
    links.web && !links.ios && !links.android ? button(links.web, "Open the planner") : "",
  ].filter(Boolean);
  if (!rows.length) return "";
  return `<p style="font-size:13px;color:#4a4a52;line-height:1.6;margin:18px 0 4px;font-weight:600;">Get the Xpress app to plan your event:</p>${rows.join("")}`;
}

function inviteHtml(greeting: string, link: string, type: AccountType, appLinks: AppLinks | null = null): string {
  const what =
    type === "staff"
      ? "Your Xpress Entertainment team account is ready."
      : "Your event planning account is ready.";
  return `<p style="font-size:15px;color:#1d1d22;margin:0 0 10px;">${greeting}</p>
    <p style="font-size:14px;color:#4a4a52;line-height:1.6;margin:0 0 6px;">${what} Click below to set your password and sign in.</p>
    ${button(link, "Set My Password")}
    ${appLinksHtml(appLinks)}
    <p style="font-size:12px;color:#8a8a94;line-height:1.6;margin:8px 0 0;">This link expires in 24 hours. If you didn't expect this, you can ignore this email.</p>`;
}

function resetHtml(link: string): string {
  return applyOneTimeLink(RESET_APPROVAL_BODY, link, "set-password");
}

/* Code (OTP) reset — used by the mobile app so the whole reset stays in-app:
   the couple types this code into the app instead of following a deep link. */
function resetCodeHtml(code: string): string {
  return `<p style="font-size:15px;color:#1d1d22;margin:0 0 10px;">Password reset</p>
    <p style="font-size:14px;color:#4a4a52;line-height:1.6;margin:0 0 14px;">Enter this code in the Xpress Entertainment app to reset your password:</p>
    <div style="text-align:center;margin:6px 0 20px;">
      <span style="display:inline-block;font-size:34px;letter-spacing:12px;font-weight:800;color:#4b328e;background:#f4f1fb;border:1px solid #e4ddf7;border-radius:12px;padding:16px 22px 16px 34px;">${code}</span>
    </div>
    <p style="font-size:12px;color:#8a8a94;line-height:1.6;margin:8px 0 0;">This code expires in about an hour. If you didn't request this, you can safely ignore this email.</p>`;
}

/** Create/ensure a login for someone, link it in `accounts`, and email the invite. */
export async function sendAccountInvite(args: {
  type: AccountType;
  email: string | null | undefined;
  name?: string | null;
  employeeId?: string;
  clientId?: string;
  eventGuestId?: string;
  /** Staff only: also text the set-password link to this number. */
  phone?: string | null;
  /** Extra HTML after the invite body. loggedAppendHtml is what email_log stores. */
  appendHtml?: string;
  loggedAppendHtml?: string;
}): Promise<{ ok: boolean; error?: string; message?: string; notice?: string }> {
  const { impersonationBlockResult } = await import("@/lib/impersonationServer");
  const blocked = await impersonationBlockResult();
  if (blocked) return blocked;
  const email = (args.email ?? "").trim().toLowerCase();
  if (!email) return { ok: false, error: "No email on file — add one first." };

  const admin = createAdminClient();
  try {
    const { userId, phoneNotice } = await resolveLogin(admin, args, email);
    const withNotice = <T extends { ok: boolean; notice?: string }>(result: T): T =>
      result.ok && phoneNotice && !result.notice ? { ...result, notice: phoneNotice } : result;

    const row: Record<string, unknown> = {
      auth_user_id: userId,
      account_type: args.type,
      email,
      updated_at: new Date().toISOString(),
    };
    if (args.type === "staff") row.employee_id = args.employeeId;
    if (args.type === "client") row.client_id = args.clientId;
    if (args.type === "event_guest") row.event_guest_id = args.eventGuestId;

    const { error: accErr } = await admin.from("accounts").upsert(row, { onConflict: "auth_user_id" });
    if (accErr) return { ok: false, error: accErr.message };

    // keep the legacy employees.auth_user_id link in sync
    if (args.type === "staff" && args.employeeId) {
      await admin.from("employees").update({ auth_user_id: userId }).eq("id", args.employeeId);
    }

    const link = await recoveryActionLink(admin, email, setPasswordUrlFor(args.type));
    const greeting = args.name ? `Hi ${args.name},` : "Hello,";

    // clients get app-download links alongside their login
    let appLinks: AppLinks | null = null;
    if (args.type === "client") {
      const { data: js } = await admin
        .from("journey_settings")
        .select("vibo_ios_url, vibo_android_url, vibo_web_url")
        .eq("id", true)
        .maybeSingle();
      if (js) appLinks = { ios: js.vibo_ios_url, android: js.vibo_android_url, web: js.vibo_web_url };
    }

    const contentHtml = inviteHtml(greeting, link, args.type, appLinks) + (args.appendHtml ?? "");
    const mail = await sendBrandedEmail({
      to: email,
      subject: args.type === "staff" ? "Your XOS account is ready" : "Your Xpress account is ready",
      contentHtml,
      loggedBodyHtml: args.loggedAppendHtml
        ? inviteHtml(greeting, link, args.type, appLinks) + args.loggedAppendHtml
        : undefined,
    });
    if (args.type !== "staff") return withNotice(mail);

    // Same link as the email (a new recovery link would void the emailed one).
    const texted = await textLoginLink(
      admin,
      args.phone,
      `${args.name ? `Hi ${args.name}, your` : "Your"} Xpress Entertainment XOS account is ready. Set your password and sign in here: ${link}`,
    );
    if (!mail.ok && !texted) return mail;
    const sentTo = [mail.ok ? email : null, texted ? "text" : null].filter(Boolean).join(" + ");
    return withNotice({
      ok: true,
      message: `Invitation sent (${sentTo}).${mail.ok ? "" : ` Email failed: ${mail.error ?? "unknown error"}`}${
        texted ? "" : " No valid mobile number on file, so no text was sent."
      }`,
    });
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/** "Invite to XOS" onboarding for a client tied to an event. Ensures a login,
    links the account, then emails the editable Client Invite template
    (company_settings.invite_template_id) rendered for the event, injecting a
    per-recipient set/reset-password link into <set_password_button> /
    <set_password_link>. One recovery link covers both cases — a brand-new login
    sets a password, an existing one resets it. Falls back to the built-in invite
    email if no template is configured. */
export async function inviteClientToXos(args: {
  clientId: string;
  eventId: string;
  email: string | null | undefined;
  name?: string | null;
  approved?: { to: string; body: string } | null;
}): Promise<{ ok: boolean; error?: string; notice?: string }> {
  const email = (args.email ?? "").trim().toLowerCase();
  if (!email) return { ok: false, error: "No email on file — add one first." };
  const admin = createAdminClient();
  try {
    const { userId, phoneNotice } = await resolveLogin(admin, { type: "client", clientId: args.clientId }, email);
    await admin.from("accounts").upsert(
      { auth_user_id: userId, account_type: "client", client_id: args.clientId, email, updated_at: new Date().toISOString() },
      { onConflict: "auth_user_id" },
    );

    const link = await recoveryActionLink(admin, email, setPasswordUrlFor("client"));

    const { data: cs } = await admin.from("company_settings").select("invite_template_id").eq("id", true).maybeSingle();
    const templateId = (cs?.invite_template_id as string | null | undefined) ?? null;
    const { data: tpl } = templateId
      ? await admin.from("email_templates").select("subject, body_html").eq("id", templateId).eq("is_active", true).maybeSingle()
      : { data: null };

    const joinCode = await appJoinCodeEmailParts(args.eventId);
    const links = await joinLinkTagValues(args.eventId);
    const hostLine = links?.host
      ? `<p>Open your event in the app: <a href="${links.host}">${links.host}</a></p>`
      : "";

    // No template configured/active → fall back to the built-in invite email.
    if (!tpl) {
      const sent = await sendAccountInvite({
        type: "client",
        email,
        name: args.name,
        clientId: args.clientId,
        appendHtml: `${joinCode?.delivered ?? ""}${hostLine}`,
        loggedAppendHtml: `${joinCode?.logged ?? ""}${hostLine}`,
      });
      return sent.ok && phoneNotice && !sent.notice ? { ...sent, notice: phoneNotice } : sent;
    }

    const render = async (text: string): Promise<string> => {
      const { data } = await admin.rpc("render_merge_tags", { p_event_id: args.eventId, p_template: text });
      return (data as string | null) ?? text;
    };
    const subject = await render((tpl.subject as string) || "Set your password");
    let body = await render((tpl.body_html as string) ?? "");
    // The set-password tags are per-recipient and can't come from render_merge_tags
    // (they need a freshly minted recovery link), so inject them here.
    body = body.split("<set_password_button>").join(button(link, "Set My Password")).split("<set_password_link>").join(link);
    if (links) body = placeJoinLinkTags(body, links);
    const loggedBody = joinCode ? placeAppJoinCode(body, joinCode.logged) : links ? body : undefined;
    if (joinCode) body = placeAppJoinCode(body, joinCode.delivered);

    if (args.approved) {
      if (email !== args.approved.to) throw new Error("The recipient changed. Nothing was sent.");
      const frozen = body.split(link).join(ONE_TIME_PLACEHOLDER["set-password"]);
      if (frozen !== args.approved.body) throw new Error("The invite body changed. Nothing was sent.");
    }
    const mailed = await sendBrandedEmail({ to: email, subject, contentHtml: body, loggedBodyHtml: loggedBody, supabase: admin });
    return mailed.ok && phoneNotice ? { ...mailed, notice: phoneNotice } : mailed;
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/** Email a password-reset link to an existing login. */
export async function sendPasswordReset(
  email: string | null | undefined,
  /** The person this reset is for — keeps their linked login on their current email. */
  subject?: Subject,
  approved?: { to: string; body: string } | null,
): Promise<{ ok: boolean; error?: string; notice?: string }> {
  const { impersonationBlockResult } = await import("@/lib/impersonationServer");
  const blocked = await impersonationBlockResult();
  if (blocked) return blocked;
  const addr = (email ?? "").trim().toLowerCase();
  if (!addr) return { ok: false, error: "No email on file." };
  const admin = createAdminClient();
  try {
    let userId: string | null;
    let phoneNotice: string | undefined;
    if (subject) {
      const resolved = await resolveLogin(admin, subject, addr);
      userId = resolved.userId;
      phoneNotice = resolved.phoneNotice;
    } else {
      userId = await findAuthUserByEmail(admin, addr);
      phoneNotice = undefined;
    }
    if (!userId) return { ok: false, error: "No XOS login exists for that email yet — send an invite first." };
    if (subject) {
      // resolveLogin may have moved them onto a different login; re-link it.
      const { col, id } = subjectKey(subject);
      await admin.from("accounts").upsert(
        { auth_user_id: userId, account_type: subject.type, [col]: id, email: addr, updated_at: new Date().toISOString() },
        { onConflict: "auth_user_id" },
      );
      if (subject.type === "staff" && id) await admin.from("employees").update({ auth_user_id: userId }).eq("id", id);
    }
    const { data: acct } = await admin.from("accounts").select("account_type").eq("auth_user_id", userId).maybeSingle();
    const link = await recoveryActionLink(admin, addr, setPasswordUrlFor((acct?.account_type as AccountType) ?? "staff"));
    const contentHtml = resetHtml(link);
    if (approved) {
      if (addr !== approved.to) throw new Error("The recipient changed. Nothing was sent.");
      if (contentHtml.split(link).join(ONE_TIME_PLACEHOLDER["set-password"]) !== approved.body) {
        throw new Error("The reset body changed. Nothing was sent.");
      }
    }
    const mailed = await sendBrandedEmail({
      to: addr,
      subject: "Reset your XOS password",
      contentHtml,
    });
    return mailed.ok && phoneNotice ? { ...mailed, notice: phoneNotice } : mailed;
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/** Email a 6-digit password-reset CODE (not a link) to an existing login. The
    app verifies it with Supabase (verifyOtp type "recovery") and sets the new
    password in-app. `generateLink` returns the OTP alongside the link — we send
    only the code, branded via Mailgun. */
export async function sendPasswordResetCode(
  email: string | null | undefined,
): Promise<{ ok: boolean; error?: string }> {
  const addr = (email ?? "").trim().toLowerCase();
  if (!addr) return { ok: false, error: "No email on file." };
  const admin = createAdminClient();
  try {
    const userId = await findAuthUserByEmail(admin, addr);
    if (!userId) return { ok: false, error: "No XOS login exists for that email yet — send an invite first." };
    const { data, error } = await admin.auth.admin.generateLink({ type: "recovery", email: addr });
    const code = data?.properties?.email_otp;
    if (error || !code) throw new Error(error?.message ?? "Could not generate a reset code.");
    return await sendBrandedEmail({
      to: addr,
      subject: "Your XOS password reset code",
      contentHtml: resetCodeHtml(code),
    });
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}
