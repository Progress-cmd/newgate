-- Signature de chaque adresse (D-107) : fragment HTML déjà trié par core.
create table signatures (
  tenant_id uuid not null,
  user_id uuid not null,
  -- Adresse en minuscules.
  address text not null check (length(address) between 3 and 320),
  html text not null check (length(html) between 1 and 50000),
  updated_at timestamptz not null default now(),
  primary key (tenant_id, user_id, address)
);

alter table email.signatures enable row level security;
alter table email.signatures force row level security;
create policy tenant_isolation on email.signatures
  using (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  with check (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
