import Link from "next/link";
import { getTranslations } from "next-intl/server";

/* Shared header for the My Account area: Profile + Security + Time Off tabs.
   Security stays its own route (/account/security) because the middleware
   redirects there to force 2FA enrollment. */
export default async function AccountNav({
  active,
}: {
  active: "profile" | "security" | "time-off";
}) {
  const t = await getTranslations("account");
  const tab = (href: string, label: string, key: string) => (
    <Link
      href={href}
      className={`px-3 py-1.5 text-sm ${active === key ? "btn-primary" : "btn-ghost"}`}
    >
      {label}
    </Link>
  );
  return (
    <div className="mb-5">
      <h1 className="page-title mb-3">{t("title")}</h1>
      <div className="flex flex-wrap gap-2">
        {tab("/account", t("profile"), "profile")}
        {tab("/account/security", t("security"), "security")}
        {tab("/account/time-off", t("timeOff"), "time-off")}
      </div>
    </div>
  );
}
