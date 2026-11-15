create schema if not exists private;
revoke all on schema private from public,anon,authenticated;
create table public.profiles (
 id uuid primary key references auth.users(id) on delete cascade,
 name text not null check(length(trim(name)) between 1 and 120),
 username text not null unique check(username ~ '^[a-z0-9._-]{3,50}$'),
 account_role text not null check(account_role in ('owner','employee')),
 job_title text not null default '' check(length(job_title)<=150),
 color text not null default 'green' check(color in ('green','orange','purple','blue')),
 created_at timestamptz not null default now()
);
create unique index single_owner on public.profiles(account_role) where account_role='owner';
create function private.is_owner() returns boolean language sql stable security definer set search_path='' as $$
 select (select auth.uid()) is not null and exists(select 1 from public.profiles where id=(select auth.uid()) and account_role='owner');
$$;
revoke all on function private.is_owner() from public,anon;
grant usage on schema private to authenticated;
grant execute on function private.is_owner() to authenticated;
create table public.payments (
 id uuid primary key default gen_random_uuid(),
 employee_id uuid not null references public.profiles(id),
 date date not null,
 start_time time,
 end_time time,
 work text not null default '' check(length(work)<=1000),
 type text not null check(type in ('CZK','EUR','GOODS')),
 amount numeric(12,2),
 goods text not null default '' check(length(goods)<=1000),
 created_at timestamptz not null default now(),
 created_by uuid not null default auth.uid() references auth.users(id),
 constraint complete_times check((start_time is null and end_time is null) or (start_time is not null and end_time is not null and start_time<>end_time)),
 constraint one_reward check((type='GOODS' and amount is null and length(trim(goods))>0) or (type in ('CZK','EUR') and amount is not null and amount>0 and amount<=1000000000 and goods=''))
);
create index payments_employee_date_idx on public.payments(employee_id,date desc);
create index payments_date_idx on public.payments(date desc);
alter table public.profiles enable row level security;
alter table public.payments enable row level security;
revoke all on public.profiles,public.payments from anon,authenticated;
grant select on public.profiles to authenticated;
grant select,insert,update,delete on public.payments to authenticated;
grant all on public.profiles,public.payments to service_role;
create policy profiles_read on public.profiles for select to authenticated using(id=(select auth.uid()) or (select private.is_owner()));
create policy payments_read on public.payments for select to authenticated using(employee_id=(select auth.uid()) or (select private.is_owner()));
create policy payments_insert on public.payments for insert to authenticated with check((select private.is_owner()) and created_by=(select auth.uid()) and exists(select 1 from public.profiles p where p.id=employee_id and p.account_role='employee'));
create policy payments_update on public.payments for update to authenticated using((select private.is_owner())) with check((select private.is_owner()) and exists(select 1 from public.profiles p where p.id=employee_id and p.account_role='employee'));
create policy payments_delete on public.payments for delete to authenticated using((select private.is_owner()));
create table public.owner_setup (
 id boolean primary key default true check(id),
 token_hash text not null,
 username text not null,
 used_at timestamptz,
 expires_at timestamptz not null default now()+interval '1 hour'
);
alter table public.owner_setup enable row level security;
revoke all on public.owner_setup from public,anon,authenticated;
grant all on public.owner_setup to service_role;
