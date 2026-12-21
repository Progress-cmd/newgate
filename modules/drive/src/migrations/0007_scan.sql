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
