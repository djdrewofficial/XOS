-- Prod-seeded Villa Toscana planning template that 00087 attaches a section to.
insert into planning_templates (id, name) values ('c223bbfa-d7b3-4f25-b7b7-5ced36ec7557', 'Villa Toscana (replay fixture)')
on conflict (id) do nothing;
