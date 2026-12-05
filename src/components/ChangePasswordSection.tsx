import { getTranslations } from "next-intl/server";
import ChangePasswordForm from "@/components/ChangePasswordForm";

/** Signed-in password change. Shared by My Account and My Account → Security. */
export default async function ChangePasswordSection() {
  const t = await getTranslations("password");
  return (
    <div id="change-password" className="card scroll-mt-24 p-6">
      <h2 className="card-title mb-1">{t("title")}</h2>
      <p className="mb-4 text-sm text-zinc-600 dark:text-zinc-400">{t("intro")}</p>
      <ChangePasswordForm />
    </div>
  );
}
