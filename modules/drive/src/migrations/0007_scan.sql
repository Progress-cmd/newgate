-- Analyse antivirus des contenus (D-89, D-90) : statut, origine, déposant, génération d'analyse.
-- Un contenu existant passe `pending` par la valeur par défaut : jamais sain sans analyse. Les droits par colonne
-- du rôle d'analyse `ngw_drive` ne se donnent pas ici (le contrôle des migrations refuse tout `grant`) : l'outil de
-- migration les pose après les migrations, d'après la liste blanche de @newgate/platform (scan-grants).

alter table drive.blobs
  add column scan_status text not null default 'pending',
  add column scan_reason text,
  add column scan_signature text,
  add column scanned_at timestamptz,
  -- Version de clamd et des signatures qui ont rendu le verdict.
  add column scan_engine text,
  -- Entrée dans la file d'analyse : le rattrapage et l'alerte « en attente depuis plus de 10 min » la lisent.
  -- Nul pour un contenu d'avant la migration, que le rattrapage reprendra.
  add column scan_queued_at timestamptz,
  -- Type reconnu d'après les premiers octets (liste fermée de D-94), nul sinon.
  add column media_type text,
  add column media_pixels bigint,
  add column origin text not null default 'upload',
  -- Libération : propriété du contenu, pas du fichier (une nouvelle version repart de zéro).
  add column released_at timestamptz,
  add column released_by uuid,
  -- Déposant du contenu ; nul avant la migration (le propriétaire du fichier en tient lieu, D-90).
  add column created_by uuid,
  -- Génération d'analyse demandée, et génération du verdict écrit (un verdict périmé n'écrase jamais un rescan).
  add column scan_seq bigint not null default 1,
  add column scanned_seq bigint;

alter table drive.blobs
  add constraint blobs_scan_status_check
    check (scan_status in ('pending', 'clean', 'infected', 'unscannable')),
  add constraint blobs_scan_reason_check
    check (scan_reason in ('encrypted', 'bomb', 'limits', 'too_large')),
  add constraint blobs_origin_check check (origin in ('upload', 'editor', 'template')),
  -- Liste fermée de D-94 : jamais SVG, HEIC ni rien d'autre.
  add constraint blobs_media_type_check
    check (media_type in ('image/jpeg', 'image/png', 'image/gif', 'image/webp', 'image/avif',
                          'application/pdf')),
  -- Seul un contenu sain a un type de média : jamais d'aperçu pour un autre statut (défense en profondeur de D-94).
  add constraint blobs_media_clean_check check (media_type is null or scan_status = 'clean'),
  -- Des dimensions n'existent que pour une image.
  add constraint blobs_media_pixels_check
    check (media_pixels is null or (media_pixels > 0 and coalesce(media_type like 'image/%', false))),
  -- Un contenu infecté nomme sa signature.
  add constraint blobs_infected_signature_check
    check (scan_status <> 'infected' or scan_signature is not null),
  add constraint blobs_scan_signature_check check (char_length(scan_signature) <= 128),
  -- Une raison si et seulement si le contenu est inanalysable.
  add constraint blobs_scan_reason_presence
    check ((scan_status = 'unscannable') = (scan_reason is not null)),
  -- Une signature : pour un contenu infecté, ou une raison heuristique (pas `too_large`, non envoyé à clamd).
  add constraint blobs_scan_signature_presence
    check (scan_signature is null or scan_status = 'infected'
           or (scan_status = 'unscannable' and scan_reason in ('encrypted', 'bomb', 'limits'))),
  -- Libération : seulement hors `clean` et `pending`, date et auteur ensemble.
  add constraint blobs_released_check
    check ((released_at is null) = (released_by is null)
           and (released_at is null or scan_status in ('infected', 'unscannable')));

create index blobs_scan_queue on drive.blobs (tenant_id, scan_status, scan_queued_at);

-- Défense en profondeur de « seul le gestionnaire d'analyse écrit un verdict » (D-89, D-90) : même si le code de
-- `ng_drive` (rôle de l'API) se trompait, la base refuse. Les autres rôles (propriétaire, migrations) ne sont pas
-- restreints. SECURITY INVOKER (défaut), search_path fixé ; les noms de rôles viennent du schéma du déclencheur.
create function drive.blobs_scan_guard() returns trigger
  language plpgsql
  set search_path = pg_catalog
as $guard$
begin
  if current_user = 'ng_' || tg_table_schema then
    if tg_op = 'INSERT' then
      -- Un contenu naît en attente, sans verdict ni libération.
      if new.scan_status <> 'pending' or new.scan_reason is not null or new.scan_signature is not null
         or new.scanned_at is not null or new.scanned_seq is not null or new.scan_engine is not null
         or new.media_type is not null or new.media_pixels is not null
         or new.released_at is not null or new.released_by is not null then
        raise exception 'seul le gestionnaire d''analyse écrit un verdict' using errcode = '42501';
      end if;
    elsif new.scan_status is distinct from old.scan_status
       or new.scan_reason is distinct from old.scan_reason
       or new.scan_signature is distinct from old.scan_signature
       or new.scanned_at is distinct from old.scanned_at
       or new.scanned_seq is distinct from old.scanned_seq
       or new.scan_engine is distinct from old.scan_engine
       or new.media_type is distinct from old.media_type
       or new.media_pixels is distinct from old.media_pixels
       -- Entrées de scanAccess : l'origine décide de l'édition d'un contenu en attente, le déposant de ce qu'il voit.
       or new.origin is distinct from old.origin
       or new.created_by is distinct from old.created_by then
      raise exception 'seul le gestionnaire d''analyse écrit un verdict' using errcode = '42501';
    end if;
  elsif current_user = 'ngw_' || tg_table_schema then
    -- Le gestionnaire efface une libération quand le verdict change ; il n'en pose jamais.
    if tg_op = 'INSERT'
       or (new.released_at is not null and new.released_at is distinct from old.released_at)
       or (new.released_by is not null and new.released_by is distinct from old.released_by) then
      raise exception 'le gestionnaire d''analyse ne pose pas de libération' using errcode = '42501';
    end if;
  end if;
  return new;
end;
$guard$;

create trigger blobs_scan_guard before insert or update on drive.blobs
  for each row execute function drive.blobs_scan_guard();
