-- <package_name> merge tag: show packages.client_facing_name when set and
-- non-empty; otherwise packages.name. Same rule as add-on list tags
-- (coalesce(nullif(client_facing_name, ''), name)) so internal rename suffixes
-- like "(Before Dec 2026)" never reach clients in email/SMS/contracts.
-- Patches the LIVE render_merge_tags in place (pg_get_functiondef + replace)
-- instead of re-declaring it: prod's definition has drifted ahead of the last
-- full recreate in the repo.

do $mig$
declare
  d text;
  -- Unique in the live function (only used for <package_name>).
  old_expr text := $o$replace(out_text, '<package_name>', xos_html_escape(p.name))$o$;
  new_expr text := $n$replace(out_text, '<package_name>', xos_html_escape(coalesce(nullif(p.client_facing_name, ''), p.name)))$n$;
begin
  d := pg_get_functiondef('public.render_merge_tags(uuid,text)'::regprocedure);
  if position('nullif(p.client_facing_name' in d) > 0 then
    return; -- already applied
  end if;
  if position(old_expr in d) = 0 then
    raise exception 'render_merge_tags: <package_name> expression not found — not patched';
  end if;
  execute replace(d, old_expr, new_expr);
end
$mig$;
