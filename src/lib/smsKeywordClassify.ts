/* Pure SMS consent keyword / phrase classification.
   No I/O. Safe to unit-test. Standalone CTIA keywords vs conversational
   sentences are distinguished deliberately so "Start time is 6 PM" never
   resubscribes and "Cancel my consultation" never opts out. */

/** Carrier / CTIA standalone opt-out commands (exact body only). */
export const STOP_KEYWORDS = [
  "STOP",
  "STOPALL",
  "UNSUBSCRIBE",
  "CANCEL",
  "END",
  "QUIT",
  "OPTOUT",
  "OPT-OUT",
  "OPT OUT",
  "REVOKE",
  "BAJA",
] as const;

/** Deliberate standalone resubscribe commands only. Never YES / Sí / SUBSCRIBE. */
export const START_KEYWORDS = ["START", "UNSTOP"] as const;

export type SmsKeywordClass = "stop" | "start" | "hold" | null;

const STOP_PHRASES_EN = [
  "please stop texting me",
  "please stop texting",
  "stop texting me",
  "stop texting",
  "remove me from your list",
  "remove me from the list",
  "take me off your list",
  "take me off the list",
  "do not text me",
  "don't text me",
  "dont text me",
  "do not send me texts",
  "don't send me texts",
  "stop sending me texts",
  "stop sending texts",
  "unsubscribe me",
  "opt me out",
];

const STOP_PHRASES_ES = [
  "no me manden mas mensajes",
  "no me manden mas textos",
  "no me manden mas sms",
  "no me envien mas mensajes",
  "no me envien mas textos",
  "no quiero recibir mas textos",
  "no quiero recibir mas mensajes",
  "no quiero mas mensajes",
  "no quiero mas textos",
  "dejen de mandarme mensajes",
  "dejen de enviarme mensajes",
  "quita me de la lista",
  "quitame de la lista",
  "sacame de la lista",
];

/** Ambiguous opt-out-like phrasing — hold automated SMS for human review. */
const HOLD_PHRASES = [
  "stop texting so much",
  "too many texts",
  "too many messages",
  "can you stop sending",
  "please text less",
  "fewer texts",
  "menos mensajes",
  "menos textos",
  "demasiados mensajes",
  "demasiados textos",
  "no me escriban tanto",
];

/** Strip diacritics so más/mas and sí/si match the same. */
export function foldSmsText(raw: string): string {
  return raw
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toUpperCase();
}

/** Normalize for phrase matching: folded, lowercased, collapsed whitespace. */
function normalizeForPhrases(raw: string): string {
  return foldSmsText(raw)
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Standalone command form: fold, trim, drop trailing punctuation only. */
function normalizeStandalone(raw: string): string {
  return foldSmsText(raw)
    .trim()
    .replace(/^[\s"'“”‘’]+/, "")
    .replace(/[\s.!?,;:'"“”‘’]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function isExactKeyword(normalized: string, keywords: readonly string[]): boolean {
  const compact = normalized.replace(/\s+/g, "");
  return keywords.some((k) => {
    const key = foldSmsText(k).replace(/\s+/g, " ").trim();
    const keyCompact = key.replace(/\s+/g, "");
    return normalized === key || compact === keyCompact;
  });
}

/**
 * Classify an inbound SMS body for consent purposes.
 * - stop: clear opt-out (standalone CTIA keyword or explicit bilingual phrase)
 * - start: deliberate standalone START / UNSTOP only
 * - hold: ambiguous opt-out-like language — block automation until staff resolve
 * - null: no consent change (conversational YES, "Start time is 6 PM", etc.)
 */
export function classifySmsKeyword(body: string | null | undefined): SmsKeywordClass {
  const raw = (body ?? "").trim();
  if (!raw) return null;

  const standalone = normalizeStandalone(raw);
  if (!standalone) return null;

  // 1) Exact standalone carrier commands (whole body only — never first-word).
  if (isExactKeyword(standalone, STOP_KEYWORDS)) return "stop";
  if (isExactKeyword(standalone, START_KEYWORDS)) return "start";

  const phrase = normalizeForPhrases(raw);
  if (!phrase) return null;

  // 2) Explicit natural-language opt-out phrases (EN + ES).
  for (const p of STOP_PHRASES_EN) {
    if (phrase === p || phrase.startsWith(`${p} `) || phrase.endsWith(` ${p}`) || phrase.includes(` ${p} `)) {
      return "stop";
    }
  }
  for (const p of STOP_PHRASES_ES) {
    if (phrase === p || phrase.startsWith(`${p} `) || phrase.endsWith(` ${p}`) || phrase.includes(` ${p} `)) {
      return "stop";
    }
  }

  // 3) Ambiguous phrasing → human review (do not silently ignore or opt out).
  for (const p of HOLD_PHRASES) {
    if (phrase === p || phrase.includes(p)) return "hold";
  }

  // "stop" / "cancel" / "start" appearing inside a longer sentence is NOT a command.
  return null;
}
