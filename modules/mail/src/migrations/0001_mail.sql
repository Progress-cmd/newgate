-- Comptes Stalwart des utilisateurs (D-57, D-58). Stalwart possède agendas, carnets et mots de
-- passe d'application ; NewGate ne garde que le lien utilisateur → compte.
-- Clé primaire (tenant_id, user_id), comme toutes les tables (G13). Le nom du compte vaut
-- <user_id>@<domaine technique> : unique sur toute l'instance, ce que vérifie l'index ci-dessous
-- malgré RLS (un même user_id présenté sous un autre tenant est refusé).
create table accounts (
  tenant_id uuid not null,
  user_id uuid not null,
  account_name text not null check (char_length(account_name) between 3 and 320),
  -- Identifiant JMAP du compte, connu après le premier appel à Stalwart.
  stalwart_account_id text check (char_length(stalwart_account_id) between 1 and 64),
  status text not null default 'active' check (status in ('active', 'disabled')),
  created_at timestamptz not null default now(),
  primary key (tenant_id, user_id)
);
create unique index accounts_account_name on accounts (account_name);

alter table mail.accounts enable row level security;
alter table mail.accounts force row level security;
create policy tenant_isolation on mail.accounts
  using (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  with check (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
