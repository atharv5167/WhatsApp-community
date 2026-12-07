create extension if not exists pgcrypto;

create table if not exists public.posts (
  id uuid primary key default gen_random_uuid(),
  category text not null check (category in ('hackathon', 'devmeet', 'open-source', 'resource')),
  title text not null,
  topic text not null default '',
  description text not null default '',
  organizer text not null default '',
  technology text not null default '',
  event_date_text text not null default '',
  mode text not null default '',
  location text not null default '',
  eligibility text not null default '',
  source_url text not null,
  registration_url text not null,
  image_url text not null default '',
  caption text not null,
  provider text not null default '',
  expires_at timestamptz null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (category, source_url)
);

create index if not exists posts_category_expiry_idx on public.posts (category, expires_at);
create index if not exists posts_created_at_idx on public.posts (created_at desc);

alter table public.posts enable row level security;

insert into storage.buckets (id, name, public)
values ('community-images', 'community-images', true)
on conflict (id) do update set public = true;
