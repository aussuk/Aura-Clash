create table if not exists public.game_rooms (
  code text primary key check (code ~ '^[A-Z0-9]{6}$'),
  host_token_hash text not null,
  guest_token_hash text,
  mods jsonb not null,
  uploaded_mods jsonb not null,
  state jsonb not null,
  revision bigint not null default 0 check (revision >= 0),
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);

create index if not exists game_rooms_expires_at_idx
  on public.game_rooms (expires_at);

alter table public.game_rooms enable row level security;

revoke all on table public.game_rooms from anon, authenticated;
grant all on table public.game_rooms to service_role;
