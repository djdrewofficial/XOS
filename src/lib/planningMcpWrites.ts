/** Batch planner writes for MCP (Vibo → Xpress App Group B migration).
    Uses the existing planning_* tables only — no schema changes.
    Pure helpers are unit-tested; DB helpers take a minimal admin client. */

import type { SupabaseClient } from "@supabase/supabase-js";
import { parsePlanningNote } from "@/lib/planningNotes";

export const PHOTOBOOTH_LIBRARY_MODULE = "photobooth";

/** Strip accidental HTML tags from Vibo/export notes without decoding entities. */
export function stripAccidentalHtml(input: string): string {
  return input.replace(/<\/?[a-zA-Z][^>]*>/g, " ").replace(/\s+/g, " ").trim();
}

/** Normalize an answer into the plain-text shape planning_question_answers stores. */
export function normalizePlannerAnswer(value: unknown): string | null {
  if (value == null) return null;
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (Array.isArray(value)) {
    const parts = value.map((v) => String(v).trim()).filter(Boolean);
    return parts.length ? parts.join("|") : null;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed.length ? trimmed : null;
  }
  return null;
}

export function answerIsNonEmpty(answer: string | null | undefined): boolean {
  return Boolean(answer && answer.trim());
}

export type SaveAnswerItem = { question_id: string; answer: unknown };

export type SaveAnswersResult = {
  saved: number;
  skipped: number;
  errors: { question_id: string; error: string }[];
  results: { question_id: string; status: "saved" | "skipped" | "error"; error?: string }[];
};

export function planAnswerWrites(
  items: SaveAnswerItem[],
  existingByQuestionId: Map<string, string | null>,
  knownQuestionIds: Set<string>,
  overwrite: boolean,
): {
  toUpsert: { question_id: string; answer: string }[];
  skipped: string[];
  errors: { question_id: string; error: string }[];
} {
  const toUpsert: { question_id: string; answer: string }[] = [];
  const skipped: string[] = [];
  const errors: { question_id: string; error: string }[] = [];
  const seen = new Set<string>();

  for (const item of items) {
    const questionId = String(item.question_id ?? "").trim();
    if (!/^[0-9a-f-]{36}$/i.test(questionId)) {
      errors.push({ question_id: questionId || "(missing)", error: "question_id must be a uuid." });
      continue;
    }
    if (seen.has(questionId)) {
      errors.push({ question_id: questionId, error: "Duplicate question_id in this batch." });
      continue;
    }
    seen.add(questionId);

    if (!knownQuestionIds.has(questionId)) {
      errors.push({ question_id: questionId, error: "That question is not on this event." });
      continue;
    }

    const normalized = normalizePlannerAnswer(item.answer);
    if (normalized == null) {
      errors.push({ question_id: questionId, error: "Answer is empty after normalization." });
      continue;
    }

    const existing = existingByQuestionId.get(questionId);
    if (!overwrite && answerIsNonEmpty(existing)) {
      skipped.push(questionId);
      continue;
    }
    toUpsert.push({ question_id: questionId, answer: normalized });
  }

  return { toUpsert, skipped, errors };
}

export type AddSongItem = {
  title: string;
  artist?: string | null;
  cover_art_url?: string | null;
  artwork_url?: string | null;
  notes?: string | null;
  comment?: string | null;
  note?: string | null;
  spotify_id?: string | null;
  spotify_uri?: string | null;
  provider?: "spotify" | "apple" | "youtube" | "manual" | null;
  provider_id?: string | null;
  preview_url?: string | null;
  external_url?: string | null;
  album?: string | null;
  duration_ms?: number | null;
  isrc?: string | null;
  is_must_play?: boolean;
  is_do_not_play?: boolean;
  must_play?: boolean;
  do_not_play?: boolean;
};

export function songKey(title: string, artist: string | null | undefined): string {
  return `${title.trim().toLowerCase()}::${(artist ?? "").trim().toLowerCase()}`;
}

export function extractSpotifyId(input: {
  spotify_id?: string | null;
  spotify_uri?: string | null;
  provider_id?: string | null;
}): string | null {
  const raw = (input.spotify_id || input.provider_id || input.spotify_uri || "").trim();
  if (!raw) return null;
  const uri = raw.match(/spotify:track:([A-Za-z0-9]+)/i);
  if (uri) return uri[1];
  const url = raw.match(/open\.spotify\.com\/track\/([A-Za-z0-9]+)/i);
  if (url) return url[1];
  if (/^[A-Za-z0-9]{10,}$/.test(raw)) return raw;
  return null;
}

export type PlannedSongRow = {
  title: string;
  artist: string | null;
  note: string | null;
  artwork_url: string | null;
  preview_url: string | null;
  external_url: string | null;
  album: string | null;
  duration_ms: number | null;
  isrc: string | null;
  provider: "spotify" | "apple" | "youtube" | "manual";
  provider_id: string | null;
  must_play: boolean;
  do_not_play: boolean;
  sort_order: number;
  matched_spotify: boolean;
};

export function planSongWrites(
  songs: AddSongItem[],
  existingKeys: Set<string>,
  startSortOrder: number,
): {
  toInsert: PlannedSongRow[];
  skipped: { title: string; artist: string | null; reason: string }[];
  errors: { index: number; title?: string; error: string }[];
} {
  const toInsert: PlannedSongRow[] = [];
  const skipped: { title: string; artist: string | null; reason: string }[] = [];
  const errors: { index: number; title?: string; error: string }[] = [];
  const batchKeys = new Set<string>();
  let nextOrder = startSortOrder;

  songs.forEach((raw, index) => {
    const title = String(raw.title ?? "").trim();
    if (!title) {
      errors.push({ index, error: "Song title is required." });
      return;
    }
    const artist = raw.artist == null ? null : String(raw.artist).trim() || null;
    const key = songKey(title, artist);
    if (existingKeys.has(key) || batchKeys.has(key)) {
      skipped.push({ title, artist, reason: "Duplicate title+artist already in this section." });
      return;
    }
    batchKeys.add(key);

    const spotifyId = extractSpotifyId(raw);
    const providerRaw = raw.provider;
    const provider: PlannedSongRow["provider"] =
      providerRaw === "spotify" || providerRaw === "apple" || providerRaw === "youtube" || providerRaw === "manual"
        ? providerRaw
        : spotifyId
          ? "spotify"
          : "manual";

    const noteRaw = raw.note ?? raw.notes ?? raw.comment ?? null;
    const note = noteRaw == null ? null : String(noteRaw).trim() || null;
    const artwork = (raw.cover_art_url ?? raw.artwork_url ?? null);
    const artworkUrl = artwork == null ? null : String(artwork).trim() || null;

    toInsert.push({
      title,
      artist,
      note,
      artwork_url: artworkUrl,
      preview_url: raw.preview_url == null ? null : String(raw.preview_url).trim() || null,
      external_url: raw.external_url == null ? null : String(raw.external_url).trim() || null,
      album: raw.album == null ? null : String(raw.album).trim() || null,
      duration_ms: typeof raw.duration_ms === "number" && Number.isFinite(raw.duration_ms) ? raw.duration_ms : null,
      isrc: raw.isrc == null ? null : String(raw.isrc).trim() || null,
      provider,
      provider_id: spotifyId ?? (raw.provider_id == null ? null : String(raw.provider_id).trim() || null),
      must_play: raw.is_must_play === true || raw.must_play === true,
      do_not_play: raw.is_do_not_play === true || raw.do_not_play === true,
      sort_order: nextOrder++,
      matched_spotify: false,
    });
  });

  return { toInsert, skipped, errors };
}

export async function savePlannerAnswers(
  admin: SupabaseClient,
  eventId: string,
  answers: SaveAnswerItem[],
  opts: { overwrite?: boolean } = {},
): Promise<SaveAnswersResult> {
  const overwrite = opts.overwrite === true;
  if (!answers.length) {
    return { saved: 0, skipped: 0, errors: [], results: [] };
  }

  const questionIds = [...new Set(answers.map((a) => String(a.question_id ?? "").trim()).filter(Boolean))];
  const [{ data: questions, error: qErr }, { data: existing, error: aErr }] = await Promise.all([
    admin.from("planning_questions").select("id").eq("event_id", eventId).in("id", questionIds),
    admin.from("planning_question_answers").select("question_id, answer").eq("event_id", eventId).in("question_id", questionIds),
  ]);
  if (qErr) throw new Error(qErr.message);
  if (aErr) throw new Error(aErr.message);

  const known = new Set((questions ?? []).map((q) => q.id as string));
  const existingMap = new Map<string, string | null>();
  for (const row of existing ?? []) {
    existingMap.set(row.question_id as string, (row.answer as string | null) ?? null);
  }

  const planned = planAnswerWrites(answers, existingMap, known, overwrite);
  const now = new Date().toISOString();
  const results: SaveAnswersResult["results"] = [];

  for (const id of planned.skipped) {
    results.push({ question_id: id, status: "skipped" });
  }
  for (const err of planned.errors) {
    results.push({ question_id: err.question_id, status: "error", error: err.error });
  }

  let saved = 0;
  for (const row of planned.toUpsert) {
    const { error } = await admin.from("planning_question_answers").upsert(
      {
        question_id: row.question_id,
        event_id: eventId,
        answer: row.answer,
        updated_at: now,
      },
      { onConflict: "question_id" },
    );
    if (error) {
      results.push({ question_id: row.question_id, status: "error", error: error.message });
      planned.errors.push({ question_id: row.question_id, error: error.message });
      continue;
    }
    saved += 1;
    results.push({ question_id: row.question_id, status: "saved" });
  }

  return {
    saved,
    skipped: planned.skipped.length,
    errors: planned.errors,
    results,
  };
}

export type AddSongsResult = {
  added: number;
  skipped: number;
  matched_spotify: number;
  errors: { index: number; title?: string; error: string }[];
  songs: { id: string; title: string; artist: string | null; sort_order: number; provider: string; provider_id: string | null; matched_spotify: boolean }[];
  skipped_songs: { title: string; artist: string | null; reason: string }[];
};

export async function addPlannerSongs(
  admin: SupabaseClient,
  eventId: string,
  sectionId: string,
  songs: AddSongItem[],
  opts: { match_spotify?: boolean } = {},
): Promise<AddSongsResult> {
  const { data: section, error: secErr } = await admin
    .from("planning_sections")
    .select("id, songs_enabled, deleted_by_host_at")
    .eq("id", sectionId)
    .eq("event_id", eventId)
    .maybeSingle();
  if (secErr) throw new Error(secErr.message);
  if (!section || section.deleted_by_host_at) throw new Error("That section is not on this event.");
  if (!section.songs_enabled) throw new Error("Songs are not enabled on that section.");

  const { data: existingSongs, error: songErr } = await admin
    .from("planning_songs")
    .select("id, title, artist, sort_order")
    .eq("event_id", eventId)
    .eq("section_id", sectionId)
    .is("hidden_at", null)
    .order("sort_order", { ascending: false });
  if (songErr) throw new Error(songErr.message);

  const existingKeys = new Set(
    (existingSongs ?? []).map((s) => songKey(String(s.title ?? ""), (s.artist as string | null) ?? null)),
  );
  const startOrder = ((existingSongs?.[0]?.sort_order as number | undefined) ?? -1) + 1;
  const planned = planSongWrites(songs, existingKeys, startOrder);

  if (opts.match_spotify === true) {
    const { searchMusic } = await import("@/lib/music");
    for (const row of planned.toInsert) {
      if (row.provider === "spotify" && row.provider_id) continue;
      try {
        const q = [row.title, row.artist].filter(Boolean).join(" ");
        const result = await searchMusic(q, { providers: ["spotify"], limit: 1 });
        const hit = result.results[0];
        if (!hit) continue;
        row.provider = "spotify";
        row.provider_id = hit.providerId;
        row.artwork_url = row.artwork_url || hit.artworkUrl || null;
        row.preview_url = row.preview_url || hit.previewUrl || null;
        row.external_url = row.external_url || hit.externalUrl || null;
        row.album = row.album || hit.album || null;
        row.duration_ms = row.duration_ms ?? hit.durationMs ?? null;
        row.isrc = row.isrc || hit.isrc || null;
        row.matched_spotify = true;
      } catch {
        // Best-effort: leave as manual / provided fields.
      }
    }
  }

  const inserted: AddSongsResult["songs"] = [];
  const errors = [...planned.errors];

  for (const [i, row] of planned.toInsert.entries()) {
    const { data: created, error } = await admin
      .from("planning_songs")
      .insert({
        section_id: sectionId,
        event_id: eventId,
        provider: row.provider,
        provider_id: row.provider_id,
        isrc: row.isrc,
        title: row.title,
        artist: row.artist,
        album: row.album,
        artwork_url: row.artwork_url,
        duration_ms: row.duration_ms,
        preview_url: row.preview_url,
        external_url: row.external_url,
        note: row.note,
        must_play: row.must_play,
        do_not_play: row.do_not_play,
        sort_order: row.sort_order,
      })
      .select("id")
      .single();
    if (error) {
      errors.push({ index: i, title: row.title, error: error.message });
      continue;
    }
    inserted.push({
      id: created.id as string,
      title: row.title,
      artist: row.artist,
      sort_order: row.sort_order,
      provider: row.provider,
      provider_id: row.provider_id,
      matched_spotify: row.matched_spotify,
    });
  }

  return {
    added: inserted.length,
    skipped: planned.skipped.length,
    matched_spotify: inserted.filter((s) => s.matched_spotify).length,
    errors,
    songs: inserted,
    skipped_songs: planned.skipped,
  };
}

export async function updatePlannerSectionFields(
  admin: SupabaseClient,
  eventId: string,
  sectionId: string,
  input: {
    client_notes?: string | null;
    staff_notes?: string | null;
    time_label?: string | null;
    module?: string | null;
    title?: string | null;
    [key: string]: unknown;
  },
): Promise<Record<string, unknown>> {
  const { data: existing, error: findErr } = await admin
    .from("planning_sections")
    .select("id")
    .eq("id", sectionId)
    .eq("event_id", eventId)
    .maybeSingle();
  if (findErr) throw new Error(findErr.message);
  if (!existing) throw new Error("That section is not on this event.");

  const patch: Record<string, unknown> = {};
  const out: Record<string, unknown> = {};

  if ("client_notes" in input) {
    const raw = input.client_notes == null ? "" : stripAccidentalHtml(String(input.client_notes));
    const parsed = parsePlanningNote(raw);
    if (!parsed.ok) throw new Error(parsed.error);
    patch.client_notes = parsed.value;
    out.client_notes = parsed.value;
  }
  if ("time_label" in input) {
    const label = input.time_label == null ? null : String(input.time_label).trim() || null;
    patch.time_label = label;
    if (label) patch.time_enabled = true;
    out.time_label = label;
  }
  if ("module" in input) {
    const mod = input.module == null ? null : String(input.module).trim() || null;
    patch.module = mod;
    out.module = mod;
  }
  if ("title" in input && input.title != null) {
    const title = String(input.title).trim();
    if (!title) throw new Error("A section needs a title.");
    patch.title = title;
    out.title = title;
  }

  // Pass through known settings keys already supported by updateEventSection.
  for (const key of [
    "icon", "intro", "section_type", "guest_enabled", "song_limit", "must_play_limit",
    "songs_enabled", "questions_enabled", "notes_enabled", "time_enabled",
    "is_playlist", "on_timeline", "on_music",
  ] as const) {
    if (key in input && !(key in patch)) patch[key] = input[key];
  }

  if (Object.keys(patch).length) {
    const { error } = await admin.from("planning_sections").update(patch).eq("id", sectionId).eq("event_id", eventId);
    if (error) throw new Error(error.message);
  }

  if ("staff_notes" in input) {
    const raw = input.staff_notes == null ? "" : stripAccidentalHtml(String(input.staff_notes));
    const parsed = parsePlanningNote(raw);
    if (!parsed.ok) throw new Error(parsed.error);
    const { error } = await admin.from("planning_section_staff_notes").upsert(
      { section_id: sectionId, event_id: eventId, body: parsed.value, updated_at: new Date().toISOString() },
      { onConflict: "section_id" },
    );
    if (error) throw new Error(error.message);
    out.staff_notes = parsed.value;
  }

  if (!Object.keys(out).length && !Object.keys(patch).length) {
    throw new Error("No section settings were provided.");
  }
  return { ok: true, ...out, ...patch };
}

export async function deletePlannerSection(
  admin: SupabaseClient,
  eventId: string,
  sectionId: string,
): Promise<{ ok: true; deleted_id: string; title: string | null }> {
  const { data: sec, error: findErr } = await admin
    .from("planning_sections")
    .select("id, title")
    .eq("id", sectionId)
    .eq("event_id", eventId)
    .maybeSingle();
  if (findErr) throw new Error(findErr.message);
  if (!sec) throw new Error("That section is not on this event.");

  const { error } = await admin.from("planning_sections").delete().eq("id", sectionId).eq("event_id", eventId);
  if (error) throw new Error(error.message);
  return { ok: true, deleted_id: sectionId, title: (sec.title as string | null) ?? null };
}

/** Attach a library planner section (e.g. Photo-booth module) without billing. */
export async function attachLibraryPlannerSection(
  admin: SupabaseClient,
  eventId: string,
  opts: {
    template_section_id?: string | null;
    module?: string | null;
    after_sort_order?: number | null;
  },
): Promise<{ ok: true; section_id: string; template_section_id: string; title: string | null; module: string | null; already_present?: boolean }> {
  let templateSectionId = opts.template_section_id?.trim() || null;
  const moduleName = opts.module?.trim() || null;

  if (!templateSectionId && moduleName) {
    const { data: libraryTemplates, error: libErr } = await admin
      .from("planning_templates")
      .select("id")
      .eq("is_library", true);
    if (libErr) throw new Error(libErr.message);
    const libraryIds = (libraryTemplates ?? []).map((t) => t.id as string);
    if (!libraryIds.length) throw new Error(`No library section found for module "${moduleName}".`);
    const { data: lib, error } = await admin
      .from("planning_template_sections")
      .select("id, title, module")
      .eq("module", moduleName)
      .in("template_id", libraryIds)
      .order("sort_order")
      .limit(1)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!lib) throw new Error(`No library section found for module "${moduleName}".`);
    templateSectionId = lib.id as string;
  }

  if (!templateSectionId) {
    throw new Error("Provide template_section_id or module (e.g. photobooth).");
  }

  const { data: ts, error: tsErr } = await admin
    .from("planning_template_sections")
    .select("id, title, module")
    .eq("id", templateSectionId)
    .maybeSingle();
  if (tsErr) throw new Error(tsErr.message);
  if (!ts) throw new Error("Library / template section not found.");

  const { data: existing } = await admin
    .from("planning_sections")
    .select("id, title, module")
    .eq("event_id", eventId)
    .eq("template_section_id", templateSectionId)
    .maybeSingle();
  if (existing) {
    return {
      ok: true,
      section_id: existing.id as string,
      template_section_id: templateSectionId,
      title: (existing.title as string | null) ?? (ts.title as string | null),
      module: (existing.module as string | null) ?? (ts.module as string | null),
      already_present: true,
    };
  }

  // Also dedupe by module for photobooth when template_section_id differs.
  if (ts.module) {
    const { data: byModule } = await admin
      .from("planning_sections")
      .select("id, title, module, template_section_id")
      .eq("event_id", eventId)
      .eq("module", ts.module)
      .limit(1)
      .maybeSingle();
    if (byModule) {
      return {
        ok: true,
        section_id: byModule.id as string,
        template_section_id: (byModule.template_section_id as string | null) ?? templateSectionId,
        title: (byModule.title as string | null) ?? (ts.title as string | null),
        module: (byModule.module as string | null) ?? (ts.module as string | null),
        already_present: true,
      };
    }
  }

  let after = opts.after_sort_order;
  if (after == null) {
    const { data: last } = await admin
      .from("planning_sections")
      .select("sort_order")
      .eq("event_id", eventId)
      .order("sort_order", { ascending: false })
      .limit(1)
      .maybeSingle();
    after = ((last?.sort_order as number | undefined) ?? -1);
  }

  const { addLibrarySectionToEvent } = await import("@/lib/planning");
  const sectionId = await addLibrarySectionToEvent(eventId, templateSectionId, after);
  if (!sectionId) throw new Error("Could not attach library section.");
  void admin;

  return {
    ok: true,
    section_id: sectionId,
    template_section_id: templateSectionId,
    title: (ts.title as string | null) ?? null,
    module: (ts.module as string | null) ?? null,
  };
}
