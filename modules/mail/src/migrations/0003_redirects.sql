-- Redirections d'une adresse vers une autre boîte (D-105). La règle n'existe dans Stalwart que pour
-- l'état `active`, une fois la destination confirmée par le code qu'elle a reçu.
create table redirects (
  tenant_id uuid not null,
  id uuid not null,
  user_id uuid not null,
  -- Adresse redirigée : créée dans l'appli ou attribuée par instance.yaml (absente de mail.addresses).
  address text not null check (address = lower(address) and char_length(address) between 3 and 320),
  destination text not null check (char_length(destination) between 3 and 254),
  -- Faux : le message va à la corbeille, jamais nulle part (fait 43).
  keep_copy boolean not null default true,
  state text not null default 'pending' check (state in ('pending', 'active')),
  code_hash text,
  code_expires_at timestamptz,
  attempts smallint not null default 0,
  -- Avis écrit dans la boîte de la personne ; nul : à écrire au passage suivant.
  notified_at timestamptz,
  created_at timestamptz not null default now(),
  primary key (tenant_id, id),
  unique (tenant_id, user_id, address),
  foreign key (tenant_id, user_id) references accounts (tenant_id, user_id),
  check ((state = 'pending') = (code_hash is not null and code_expires_at is not null))
);

alter table mail.redirects enable row level security;
alter table mail.redirects force row level security;
create policy tenant_isolation on mail.redirects
  using (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  with check (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
