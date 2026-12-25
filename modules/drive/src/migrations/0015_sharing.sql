-- Partage entre membres (1.8, D-122). Qui a accès est tenu par authz ; ici, seulement qui a mis un élément à la corbeille,
-- quand ce n'est pas son propriétaire. Seulement un ajout : une instance est en service.
alter table drive.nodes add column trashed_by uuid;
