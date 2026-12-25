-- Seconde lecture des contenus déclarés sains, et refus d'enregistrement noté sur le verrou (D-122).
-- Seulement des ajouts : une instance est en service.

-- Vrai : sain, et relu jusqu'au bout par NewGate. Faux pour un contenu analysé avant cette migration.
alter table drive.blobs add column read_through boolean not null default false;
alter table drive.blobs add constraint blobs_read_through_check
  check (not read_through or scan_status = 'clean');

-- Comme le reste du verdict (0007_scan.sql) : écrit par le seul gestionnaire d'analyse.
create function drive.blobs_read_through_guard() returns trigger
  language plpgsql
  set search_path = pg_catalog
as $guard$
begin
  if current_user = 'ng_' || tg_table_schema
     and ((tg_op = 'INSERT' and new.read_through)
          or (tg_op = 'UPDATE' and new.read_through is distinct from old.read_through)) then
    raise exception 'seul le gestionnaire d''analyse écrit un verdict' using errcode = '42501';
  end if;
  -- Un worker d'avant cette colonne (retour arrière) change le statut sans la connaître.
  if new.scan_status <> 'clean' then
    new.read_through := false;
  end if;
  return new;
end;
$guard$;

create trigger blobs_read_through_guard before insert or update on drive.blobs
  for each row execute function drive.blobs_read_through_guard();

-- Le dernier enregistrement sous ce verrou a été refusé : l'éditeur garde un texte qui n'est nulle part ailleurs (O6).
alter table drive.edit_locks add column refused boolean not null default false;
