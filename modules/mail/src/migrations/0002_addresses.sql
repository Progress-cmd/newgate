-- Adresses créées par l'utilisateur dans l'appli (D-105). Celles d'instance.yaml n'y sont pas : le
-- déploiement réunit les deux. Une adresse retirée garde sa ligne : elle reste réservée à son ancien
-- titulaire, sinon une autre personne recevrait ses réinitialisations de mot de passe.
create table addresses (
  tenant_id uuid not null,
  id uuid not null,
  user_id uuid not null,
  address text not null
    check (address = lower(address) and char_length(address) between 3 and 320 and address like '%_@_%'),
  -- pending : réservée ici, pas encore posée dans Stalwart (reprise au prochain passage).
  state text not null default 'pending' check (state in ('pending', 'active', 'retired')),
  created_at timestamptz not null default now(),
  primary key (tenant_id, id),
  foreign key (tenant_id, user_id) references accounts (tenant_id, user_id)
);
-- Unique sur toute l'instance, malgré RLS : une adresse n'a qu'un titulaire.
create unique index addresses_address on addresses (address);
create index addresses_user on addresses (tenant_id, user_id);

alter table mail.addresses enable row level security;
alter table mail.addresses force row level security;
create policy tenant_isolation on mail.addresses
  using (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  with check (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
