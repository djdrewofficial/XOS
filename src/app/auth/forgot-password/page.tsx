"use client";

import { useState } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import AuthShell from "@/components/AuthShell";
import { requestPasswordReset } from "./actions";

export default function ForgotPasswordPage() {
  const t = useTranslations("auth");
  const tCommon = useTranslations("common");
  const [email, setEmail] = useState("");
  const [loading, setLoading] = useState(false);
  const [sent, setSent] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    await requestPasswordReset(email);
    setLoading(false);
    setSent(true);
  }

  return (
    <AuthShell subtitle={t("brand")}>
      <form onSubmit={handleSubmit}>
        <h1 className="mb-2 text-center text-sm font-semibold text-zinc-800 dark:text-zinc-100">{t("resetTitle")}</h1>
        <p className="mb-5 text-center text-xs leading-relaxed text-zinc-500">{t("resetIntro")}</p>
        <label className="label-xs">{t("emailOrPhone")}</label>
        <input
          type="email"
          required
          autoComplete="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          disabled={sent}
          className="input mb-5 w-full disabled:opacity-60"
        />
        {sent ? (
          <p className="mb-2 rounded-lg bg-emerald-500/10 px-3 py-2 text-sm text-emerald-700 dark:text-emerald-300">
            {t("resetSent")}
          </p>
        ) : (
          <button type="submit" disabled={loading} className="btn-primary w-full disabled:opacity-50">
            {loading ? tCommon("sending") : t("sendReset")}
          </button>
        )}
        <Link href="/login" className="mt-4 block w-full text-center text-xs text-zinc-500 hover:underline">
          {t("backToSignIn")}
        </Link>
      </form>
    </AuthShell>
  );
}
