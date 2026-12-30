/* Executes the unapplied backfill + audit scripts in an in-process Postgres. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, describe, it } from "node:test";
import { PGlite } from "@electric-sql/pglite";

const backfill = readFileSync("scripts/backfill-photobooth-into-lets-plan.sql", "utf8");
const audit = readFileSync("scripts/audit-photobooth-planner-gaps.sql", "utf8");

const LIB = "5b6dc85b-7678-4351-9721-72d0c95d0665";
const uid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [NEW_TPL, OLD_TPL, HAS_BOOTH, UNSEEDED, PAST, REMOVED, ADDON] = [1, 2, 3, 4, 5, 6, 9].map(uid);

const sectionCols = `title text, icon text, section_type text, intro text, time_label text, client_editable boolean,
  guest_enabled boolean, song_limit int, must_play_limit int, songs_enabled boolean, questions_enabled boolean,
  notes_enabled boolean, time_enabled boolean, is_playlist boolean, ai_picks_enabled boolean,
  section_cover_url text, permissions jsonb, module text, sort_order int`;
const questionCols = `prompt text, help_text text, answer_type text, options jsonb, required boolean, sort_order int, condition_values text[]`;

describe("photobooth backfill + audit SQL", () => {
  let db: PGlite;
  before(async () => {
    db = new PGlite();
    await db.exec(`
      create table events (id uuid primary key, name text, event_date date, archived_at timestamptz, planning_seeded boolean, planning_template_id uuid);
      create table addons (id uuid primary key, name text);
      create table event_addons (event_id uuid, addon_id uuid);
      create table planning_templates (id uuid primary key, name text);
      create table addon_section_templates (addon_id uuid, template_section_id uuid);
      create table planning_template_sections (id uuid primary key, ${sectionCols});
      create table planning_template_questions (id uuid default gen_random_uuid(), template_section_id uuid, ${questionCols});
      create table planning_sections (id uuid primary key default gen_random_uuid(), event_id uuid, template_section_id uuid,
        on_timeline boolean, on_music boolean, deleted_by_host_at timestamptz, ${sectionCols});
      create table planning_questions (id uuid default gen_random_uuid(), section_id uuid, event_id uuid, ${questionCols});
      insert into addons values ('${ADDON}', 'Lux Photo-Booth');
      insert into planning_template_sections (id, title, section_type, module, sort_order) values ('${LIB}', 'Booth', 'info', 'photobooth', 999);
      insert into planning_template_questions (template_section_id, prompt, sort_order) values ('${LIB}', 'Backdrop?', 0);
      insert into addon_section_templates values ('${ADDON}', '${LIB}');
      insert into events (id, name, event_date, planning_seeded) values
        ('${NEW_TPL}', 'new', current_date + 3, true), ('${OLD_TPL}', 'old', current_date + 4, true),
        ('${HAS_BOOTH}', 'has', current_date + 5, true), ('${UNSEEDED}', 'unseeded', current_date + 6, false),
        ('${PAST}', 'past', current_date - 5, true), ('${REMOVED}', 'removed', current_date + 7, true);
      insert into event_addons select id, '${ADDON}' from events;
      insert into planning_sections (event_id, title, section_type, sort_order)
        select e.id, case when s.o = 0 and e.name = 'old' then 'Let''s Get Started!' else s.t end, s.k, s.o
        from events e, (values ('Let''s Plan','headline',0), ('Details','info',1), ('Music','headline',2), ('Vibes','timeline',3)) s(t,k,o)
        where e.planning_seeded;
      insert into planning_sections (event_id, title, section_type, module, sort_order) values ('${HAS_BOOTH}', 'Booth', 'info', 'photobooth', 4);
      insert into planning_sections (event_id, title, section_type, module, sort_order, deleted_by_host_at) values ('${REMOVED}', 'Booth', 'info', 'photobooth', 4, now());
    `);
  });
  after(() => db.close());

  const titles = async (id: string) =>
    (await db.query<{ title: string }>("select title from planning_sections where event_id = $1 order by sort_order", [id])).rows.map((r) => r.title);
  const statuses = async () =>
    Object.fromEntries((await db.query<{ event_name: string; photobooth_status: string }>(audit)).rows.map((r) => [r.event_name, r.photobooth_status]));

  it("fills only the seeded upcoming gaps, and a second run changes nothing", async () => {
    assert.deepEqual(await statuses(), { new: "missing", old: "missing", has: "outside_intro", unseeded: "missing", removed: "removed_by_couple" });

    await db.exec(backfill);
    assert.deepEqual(await titles(NEW_TPL), ["Let's Plan", "Details", "Booth", "Music", "Vibes"]);
    assert.deepEqual(await titles(OLD_TPL), ["Let's Get Started!", "Details", "Booth", "Music", "Vibes"]);
    assert.deepEqual(await titles(HAS_BOOTH), ["Let's Plan", "Details", "Music", "Vibes", "Booth"]);
    assert.deepEqual(await titles(UNSEEDED), []);
    assert.equal((await titles(REMOVED)).filter((t) => t === "Booth").length, 1);
    assert.equal((await titles(PAST)).includes("Booth"), false);
    assert.deepEqual(await statuses(), { has: "outside_intro", unseeded: "missing", removed: "removed_by_couple" });

    const snapshot = async () => (await db.query("select * from planning_sections order by id")).rows;
    const first = await snapshot();
    await db.exec(backfill);
    assert.deepEqual(await snapshot(), first);
    assert.equal((await db.query("select 1 from planning_questions")).rows.length, 2);
  });
});
