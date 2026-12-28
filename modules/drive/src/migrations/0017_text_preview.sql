-- Aperçu des fichiers texte (D-127) : un type de plus dans la liste fermée, et son compteur.
alter table drive.blobs drop constraint blobs_media_type_check;
alter table drive.blobs add constraint blobs_media_type_check
  check (media_type in ('image/jpeg', 'image/png', 'image/gif', 'image/webp', 'image/avif',
                        'application/pdf', 'text/plain'));

alter table drive.daily_stats
  add column previews_text bigint not null default 0 check (previews_text >= 0);
