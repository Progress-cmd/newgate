-- Index de la clé étrangère (tenant_id, root_id) : sans lui, chaque suppression de nœud vérifie la
-- clé en parcourant tous les nœuds du tenant, et vider une grosse corbeille devient quadratique.
create index nodes_root on nodes (tenant_id, root_id);
