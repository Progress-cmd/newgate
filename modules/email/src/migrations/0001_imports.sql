-- Import d'anciennes boîtes (D-106). Ni objet, ni adresse, ni nom de dossier : une empreinte par message,
-- et l'identifiant du message créé dans Stalwart.
create table imports (
  tenant_id uuid not null,
  id uuid not null,
  user_id uuid not null,
  state text not null default 'running' check (state in ('running', 'done', 'cancelling', 'cancelled')),
  created_at timestamptz not null default now(),
  finished_at timestamptz,
  primary key (tenant_id, id)
);
-- Un seul import ouvert par personne.
create unique index imports_open on imports (tenant_id, user_id)
  where state in ('running', 'cancelling');
create index imports_user on imports (tenant_id, user_id, created_at);

create table import_items (
  tenant_id uuid not null,
  import_id uuid not null,
  -- SHA-256 du message tel qu'il est dans le fichier.
  fingerprint bytea not null check (octet_length(fingerprint) = 32),
  -- `pending` : demandé à Stalwart, réponse pas encore notée. `kept` : import annulé, message déplacé depuis.
  state text not null check (state in ('pending', 'imported', 'existing', 'refused', 'kept')),
  email_id text,
  mailbox_ids text[] not null,
  received_at timestamptz not null,
  size integer not null check (size >= 0),
  tried_at timestamptz not null default now(),
  primary key (tenant_id, import_id, fingerprint),
  foreign key (tenant_id, import_id) references imports (tenant_id, id),
  check ((state in ('imported', 'kept')) = (email_id is not null))
);
create index import_items_fingerprint on import_items (tenant_id, fingerprint);

alter table email.imports enable row level security;
alter table email.imports force row level security;
create policy tenant_isolation on email.imports
  using (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  with check (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

alter table email.import_items enable row level security;
alter table email.import_items force row level security;
create policy tenant_isolation on email.import_items
  using (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  with check (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
