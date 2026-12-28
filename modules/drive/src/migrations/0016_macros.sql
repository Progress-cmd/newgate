-- Contenu qui porte des macros (D-125), reconnu pendant l'analyse : un signalement, pas un verdict. Nul : pas encore
-- analysé, analysé avant cette migration, ou refusé sans que des macros aient été vues.
alter table drive.blobs add column macros boolean;

-- Comme le reste du verdict (0007_scan.sql) : écrit par le seul gestionnaire d'analyse.
create function drive.blobs_macros_guard() returns trigger
  language plpgsql
  set search_path = pg_catalog
as $guard$
begin
  if current_user = 'ng_' || tg_table_schema
     and ((tg_op = 'INSERT' and new.macros is not null)
          or (tg_op = 'UPDATE' and new.macros is distinct from old.macros)) then
    raise exception 'seul le gestionnaire d''analyse écrit un verdict' using errcode = '42501';
  end if;
  return new;
end;
$guard$;

create trigger blobs_macros_guard before insert or update on drive.blobs
  for each row execute function drive.blobs_macros_guard();
