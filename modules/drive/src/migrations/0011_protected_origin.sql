-- Archive chiffrée faite par NewGate à partir de contenus sains (D-114) : l'antivirus ne peut pas la lire, et la
-- personne qui l'a créée la télécharge sans avoir à la libérer. La liste s'élargit, aucune ligne ne change.
alter table drive.blobs
  drop constraint blobs_origin_check,
  add constraint blobs_origin_check check (origin in ('upload', 'editor', 'template', 'protected'));
