"use client";

import { useTranslations } from "next-intl";

/** Drop-in language picker for profile / admin forms (name=preferred_language). */
export default function LanguageSelect({
  defaultValue = "en",
  name = "preferred_language",
  helpKey = "common.languageHelp",
}: {
  defaultValue?: string;
  name?: string;
  /** Translation key for the help text under the select. */
  helpKey?: string;
}) {
  const t = useTranslations();
  const value = defaultValue === "es" ? "es" : "en";
  return (
    <div>
      <label className="label-xs">{t("common.language")}</label>
      <select name={name} defaultValue={value} className="input w-full">
        <option value="en">{t("common.languageEn")}</option>
        <option value="es">{t("common.languageEs")}</option>
      </select>
      <p className="mt-1 text-xs text-zinc-500">{t(helpKey)}</p>
    </div>
  );
}
