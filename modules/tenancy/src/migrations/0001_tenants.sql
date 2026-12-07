-- Tenants (docs/02-architecture.md §2). La clé du tenant est aussi sa clé d'isolation RLS.
create table tenants (
  tenant_id uuid primary key,
  kind text not null check (kind in ('personal', 'organization')),
  name text not null check (char_length(name) between 1 and 200),
  plan_id text not null,
  entitlement_overrides jsonb not null default '{}'::jsonb,
  keycloak_org_id text unique,
  created_at timestamptz not null default now()
);

alter table tenancy.tenants enable row level security;
alter table tenancy.tenants force row level security;
create policy tenant_isolation on tenancy.tenants
  using (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  with check (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
