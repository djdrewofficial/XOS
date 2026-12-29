/* Pure SMS consent keyword / phrase classification.
   No I/O. Safe to unit-test. Standalone CTIA keywords vs conversational
   sentences are distinguished deliberately so "Start time is 6 PM" never
   resubscribes and "Cancel my consultation" never opts out.

   Apostrophes (straight + curly) are stripped so "Don't" / "Don’t" match
   "dont". Negated opt-out language ("Don't stop texting me") never opts out —
   it holds for human review when intent is uncertain. */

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

/** Politeness tokens allowed after a standalone STOP (e.g. "Stop please"). */
const STOP_TRAILING_POLITE = new Set(["PLEASE", "THANKS", "THANKYOU", "THANK", "YOU"]);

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
  "dont text me",
  "do not send me texts",
  "dont send me texts",
  "stop sending me texts",
  "stop sending texts",
  "unsubscribe me",
  "opt me out",
  "stop please",
];

/** Whole-message-only phrases (substring would false-positive, e.g. "please stop by"). */
const STOP_PHRASES_EXACT = ["please stop", "stop now", "stop all texts"];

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
  "text me less",
  "text less",
  "fewer texts",
  "menos mensajes",
  "menos textos",
  "demasiados mensajes",
  "demasiados textos",
  "no me escriban tanto",
];

/** Negation wrappers that reverse an otherwise-clear STOP phrase. */
const NEGATED_STOP_PATTERNS = [
  "dont stop texting",
  "do not stop texting",
  "dont stop sending",
  "do not stop sending",
  "never stop texting",
  "keep texting me",
  "dont stop",
  "do not stop",
];

/** Strip diacritics so más/mas and sí/si match the same. */
export function foldSmsText(raw: string): string {
  return raw
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toUpperCase();
}

/**
 * Normalize for phrase matching:
 * - fold accents, lowercase
 * - map curly quotes/apostrophes to ASCII then strip them (don't → dont)
 * - other punctuation → spaces
 * - collapse whitespace
 */
export function normalizeForPhrases(raw: string): string {
  return foldSmsText(raw)
    .toLowerCase()
    .replace(/[\u2018\u2019\u201A\u201B\u2032\u2035]/g, "'")
    .replace(/'/g, "")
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

/** "STOP PLEASE" / "STOP THANKS" — STOP plus optional trailing politeness only. */
function isStopWithPoliteness(standalone: string): boolean {
  const parts = standalone.split(/\s+/).filter(Boolean);
  if (parts.length < 2) return false;
  if (parts[0] !== "STOP" && parts[0] !== "STOPALL") return false;
  return parts.slice(1).every((p) => STOP_TRAILING_POLITE.has(p));
}

/** True when phrase contains p as a whole token sequence (not a mid-word hit). */
function containsPhrase(haystack: string, needle: string): boolean {
  if (!needle) return false;
  if (haystack === needle) return true;
  return (
    haystack.startsWith(`${needle} `) ||
    haystack.endsWith(` ${needle}`) ||
    haystack.includes(` ${needle} `)
  );
}

/**
 * Classify an inbound SMS body for consent purposes.
 * - stop: clear opt-out (standalone CTIA keyword or explicit bilingual phrase)
 * - start: deliberate standalone START / UNSTOP only
 * - hold: ambiguous / negated opt-out-like language — block automation until staff resolve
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
  if (isStopWithPoliteness(standalone)) return "stop";

  const phrase = normalizeForPhrases(raw);
  if (!phrase) return null;

  // 2) Negated opt-out language → hold (never silently opt out or ignore).
  for (const neg of NEGATED_STOP_PATTERNS) {
    if (containsPhrase(phrase, neg)) return "hold";
  }

  // 3) Explicit natural-language opt-out phrases (EN + ES).
  if (STOP_PHRASES_EXACT.includes(phrase)) return "stop";
  for (const p of STOP_PHRASES_EN) {
    if (containsPhrase(phrase, p)) return "stop";
  }
  for (const p of STOP_PHRASES_ES) {
    if (containsPhrase(phrase, p)) return "stop";
  }

  // 4) Ambiguous phrasing → human review (do not silently ignore or opt out).
  for (const p of HOLD_PHRASES) {
    if (containsPhrase(phrase, p)) return "hold";
  }

  // "stop" / "cancel" / "start" appearing inside a longer sentence is NOT a command.
  // Safeguards: "Start time is 6 PM", "Stop by at 5", "Cancel my consultation" → null.
  return null;
}
