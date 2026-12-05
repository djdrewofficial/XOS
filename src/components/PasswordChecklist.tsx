import { useTranslations } from "next-intl";
import { PASSWORD_MIN_LENGTH, PASSWORD_RULES } from "@/lib/passwordPolicy";

const RULE_KEYS = {
  length: "ruleLength",
  lower: "ruleLower",
  upper: "ruleUpper",
  digit: "ruleDigit",
  symbol: "ruleSymbol",
} as const;

/** Live requirement checklist — mirrors the Supabase Auth password policy. */
export default function PasswordChecklist({ password }: { password: string }) {
  const t = useTranslations("password");
  return (
    <ul className="mb-4 space-y-1">
      {PASSWORD_RULES.map((rule) => {
        const met = rule.test(password);
        return (
          <li
            key={rule.key}
            className={`flex items-center gap-2 text-xs ${
              met ? "text-green-600 dark:text-green-400" : "text-zinc-500 dark:text-zinc-400"
            }`}
          >
            <span aria-hidden className="w-3 text-center">
              {met ? "✓" : "○"}
            </span>
            {rule.key in RULE_KEYS ? t(RULE_KEYS[rule.key as keyof typeof RULE_KEYS], { min: PASSWORD_MIN_LENGTH }) : rule.label}
          </li>
        );
      })}
    </ul>
  );
}
