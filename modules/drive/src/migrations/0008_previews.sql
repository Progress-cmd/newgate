-- Tickets d'aperçu (D-94) et compteurs d'usage par jour. Seulement des ajouts : une instance est en service.
-- Les tickets en cours restent valables, comme tickets de téléchargement (valeur par défaut).
alter table drive.download_tickets
  add column purpose text not null default 'download'
    constraint download_tickets_purpose_check check (purpose in ('download', 'preview'));

-- Indicateur d'usage : tickets émis par jour UTC. Une consultation = une émission, quel que soit le nombre de
-- requêtes par plage. Des nombres par tenant seulement : ni utilisateur, ni fichier.
create table daily_stats (
  tenant_id uuid not null,
  day date not null,
  downloads bigint not null default 0 check (downloads >= 0),
  previews_image bigint not null default 0 check (previews_image >= 0),
  previews_pdf bigint not null default 0 check (previews_pdf >= 0),
  primary key (tenant_id, day)
);

alter table drive.daily_stats enable row level security;
alter table drive.daily_stats force row level security;
create policy tenant_isolation on drive.daily_stats
  using (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  with check (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
