/**
 * Audio / video extensions the scanner indexes. Lowercase, no leading dot.
 * Includes Serato-playable video (mp4/m4v/mov); tag reads use the existing timeout.
 */
export const AUDIO_EXTENSIONS = [
  "flac",
  "ogg",
  "wav",
  "mp2",
  "mp3",
  "m4a",
  "mp4",
  "m4v",
  "mov",
  "opus",
  "aiff",
  "aif",
  "aac",
  "ape",
  "wv",
  "wma",
  "dsf",
  "dsdiff",
] as const;

export type AudioExtension = (typeof AUDIO_EXTENSIONS)[number];

const EXT_SET = new Set<string>(AUDIO_EXTENSIONS);

export function isAudioFileName(name: string): boolean {
  if (!name || name.startsWith("._")) return false; // AppleDouble
  if (name.startsWith(".")) return false;
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return false;
  const ext = name.slice(dot + 1).toLowerCase();
  return EXT_SET.has(ext);
}

export function audioExtensionOf(name: string): AudioExtension | null {
  if (!isAudioFileName(name)) return null;
  const ext = name.slice(name.lastIndexOf(".") + 1).toLowerCase();
  return ext as AudioExtension;
}
