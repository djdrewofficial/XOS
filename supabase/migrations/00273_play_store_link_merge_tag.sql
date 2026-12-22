-- Google Play store link merge tag (Android counterpart to <app_store_link>).
-- Filled at send time in TypeScript (mailgun fillJoinLinks / HighLevel SMS path).
-- Listing it in merge_tags keeps render_merge_tags from stripping the tag first
-- (supported_merge_tags unions active merge_tags rows).
--
-- Do not apply this file from the app. Drew reviews it and applies it.

insert into public.merge_tags (tag_key, label, group_name, description, is_active, source_type, is_builtin, sort_order)
values (
  'play_store_link',
  'Play Store link',
  'Account',
  'Google Play link for the Xpress DJs App. Filled when the email or text is sent. Never iPhone / App Store (use <app_store_link> for that).',
  true,
  'builtin',
  true,
  6
)
on conflict (tag_key) do update
  set label = excluded.label,
      group_name = excluded.group_name,
      description = excluded.description,
      is_builtin = true,
      source_type = 'builtin',
      is_active = true;
