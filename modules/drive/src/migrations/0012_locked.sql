-- Contenu protégé par un mot de passe posé dans le PDF ou le document Office lui-même (D-115), reconnu pendant
-- l'analyse. Nul : pas encore analysé, ou analysé avant cette migration.
alter table drive.blobs add column locked boolean;

-- Comme le reste du verdict (0007_scan.sql) : écrit par le seul gestionnaire d'analyse.
create function drive.blobs_locked_guard() returns trigger
  language plpgsql
  set search_path = pg_catalog
as $guard$
begin
  if current_user = 'ng_' || tg_table_schema
     and ((tg_op = 'INSERT' and new.locked is not null)
          or (tg_op = 'UPDATE' and new.locked is distinct from old.locked)) then
    raise exception 'seul le gestionnaire d''analyse écrit un verdict' using errcode = '42501';
  end if;
  return new;
end;
$guard$;

create trigger blobs_locked_guard before insert or update on drive.blobs
  for each row execute function drive.blobs_locked_guard();
