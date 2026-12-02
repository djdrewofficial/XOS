"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { faApple, faGoogle } from "@fortawesome/free-brands-svg-icons";
import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";
import AuthShell from "@/components/AuthShell";
import PasskeyLogin from "@/components/PasskeyLogin";
import { cancelPasskeyCeremony } from "@/lib/passkeyBrowser";
import { createClient } from "@/lib/supabase/client";
import { safeStaffNext, staffCallbackUrl } from "@/lib/staffSso";
import { syncMyLocaleCookie } from "@/app/(app)/account/localeActions";

type Step = "choices" | "email";

const ERROR_KEYS: Record<string, "errorNotStaff" | "errorSso"> = {
  "not-staff": "errorNotStaff",
  sso: "errorSso",
};

export default function LoginPage() {
  const router = useRouter();
  const t = useTranslations("auth");
  const tCommon = useTranslations("common");
  const [step, setStep] = useState<Step>("choices");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(() => {
    if (typeof window === "undefined") return null;
    const code = new URLSearchParams(window.location.search).get("error");
    return code && ERROR_KEYS[code] ? t(ERROR_KEYS[code]) : null;
  });
  const [loading, setLoading] = useState(false);

  function goChoices() {
    cancelPasskeyCeremony();
    setStep("choices");
    setError(null);
    setLoading(false);
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setError(null);
    cancelPasskeyCeremony();
    const supabase = createClient();
    const { data: signIn, error: signError } = await supabase.auth.signInWithPassword({ email, password });
    if (signError) {
      setError(/invalid login credentials/i.test(signError.message) ? t("invalidCredentials") : signError.message);
      setLoading(false);
      return;
    }
    const { data: aal } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
    const emailMfa = signIn.user?.app_metadata?.email_mfa === true;
    const passkeyMfa = signIn.user?.app_metadata?.passkey_mfa === true;
    const next = safeStaffNext(new URLSearchParams(window.location.search).get("next"));
    const needsSecondFactor =
      (aal?.nextLevel === "aal2" && aal.currentLevel !== "aal2") ||
      ((emailMfa || passkeyMfa) && aal?.currentLevel !== "aal2");
    if (needsSecondFactor) {
      // Cookie sync after 2FA succeeds (session is elevated there).
      router.push(next ? `/2fa?next=${encodeURIComponent(next)}` : "/2fa");
      return;
    }
    await syncMyLocaleCookie().catch(() => null);
    if (next) {
      window.location.assign(next);
      return;
    }
    window.location.assign(await landingFor(signIn.user?.id));
  }

  async function afterPasskey() {
    await syncMyLocaleCookie().catch(() => null);
    const next = safeStaffNext(new URLSearchParams(window.location.search).get("next"));
    if (next) {
      window.location.assign(next);
      return;
    }
    const supabase = createClient();
    const { data } = await supabase.auth.getUser();
    window.location.assign(await landingFor(data.user?.id));
  }

  async function startSso(provider: "google" | "apple") {
    setError(null);
    setLoading(true);
    cancelPasskeyCeremony();
    const next = safeStaffNext(new URLSearchParams(window.location.search).get("next"));
    const redirectTo = staffCallbackUrl(window.location.origin, next);
    if (!redirectTo) {
      setError("This address cannot start Google or Apple sign-in.");
      setLoading(false);
      return;
    }
    const supabase = createClient();
    const { error: oauthError } = await supabase.auth.signInWithOAuth({
      provider,
      options: { redirectTo, skipBrowserRedirect: false },
    });
    if (oauthError) {
      setError(oauthError.message);
      setLoading(false);
    }
  }

  return (
    <AuthShell subtitle={t("brand")}>
      {step === "choices" ? (
        <div className="space-y-3" role="group" aria-label="Sign in">
          <PasskeyLogin choice onSignedIn={afterPasskey} />
          <ChoiceButton label={t("emailOrPhone")} onClick={() => { setError(null); setStep("email"); }} />
          <ChoiceButton label="Google" icon={faGoogle} disabled={loading} onClick={() => void startSso("google")} />
          <ChoiceButton label="Apple" icon={faApple} disabled={loading} onClick={() => void startSso("apple")} />
          {error && <p className="text-sm text-red-600 dark:text-red-400">{error}</p>}
          <p className="text-center text-xs text-zinc-500">{t("staffSignIn")}</p>
        </div>
      ) : (
        <form onSubmit={handleSubmit}>
          <button type="button" onClick={goChoices} className="mb-4 text-sm font-semibold text-brand hover:underline dark:text-brand-lighter">
            {tCommon("back")}
          </button>
          <label className="label-xs" htmlFor="staff-email">{t("emailOrPhone")}</label>
          <input
            id="staff-email"
            type="email"
            required
            autoComplete="username webauthn"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className="input mb-4 w-full"
          />
          <label className="label-xs" htmlFor="staff-password">{t("password")}</label>
          <input
            id="staff-password"
            type="password"
            required
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className="input mb-5 w-full"
          />
          {error && <p className="mb-3 text-sm text-red-600 dark:text-red-400">{error}</p>}
          <button type="submit" disabled={loading} className="btn-primary w-full disabled:opacity-50">
            {loading ? t("signingIn") : t("logOn")}
          </button>
          <Link href="/auth/forgot-password" className="mt-4 block w-full text-center text-xs text-zinc-500 hover:underline">
            {t("forgotPassword")}
          </Link>
        </form>
      )}
    </AuthShell>
  );
}

function ChoiceButton({
  label,
  onClick,
  disabled,
  icon,
}: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  icon?: typeof faGoogle;
}) {
  return (
    <button type="button" onClick={onClick} disabled={disabled} className="btn-ghost flex w-full items-center justify-center gap-2 disabled:opacity-50">
      {icon ? <FontAwesomeIcon icon={icon} className="h-4 w-4" /> : null}
      {label}
    </button>
  );
}

async function landingFor(userId: string | undefined): Promise<string> {
  const supabase = createClient();
  let landing = "/";
  const { data: emp } = userId
    ? await supabase.from("employees").select("permission_tier, landing_page").eq("auth_user_id", userId).maybeSingle()
    : { data: null };
  if (emp?.landing_page) return emp.landing_page;
  const role = emp?.permission_tier || "master_admin";
  const { data: rs } = await supabase.from("role_settings").select("landing_page").eq("role", role).maybeSingle();
  if (rs?.landing_page) return rs.landing_page;
  const { data: cs } = await supabase.from("company_settings").select("landing_page").eq("id", true).maybeSingle();
  landing = cs?.landing_page || "/";
  return landing;
}
