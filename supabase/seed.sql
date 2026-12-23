-- Local test database only (never run this on production).
-- Server key the app uses for server-only functions in the signed-in browser tests: SERVER_RPC_KEY=e2e-server-key
insert into private.server_keys (name, key_hash)
values ('app', encode(sha256(convert_to('e2e-server-key', 'UTF8')), 'hex'))
on conflict do nothing;

-- The closed beta (migration 041) stays open in the local test database, so the signed-in tests' fresh account can learn.
update private.admin_settings set beta_closed = false;

-- Only the isolated browser test accounts for the pilot receive explicit beta approval.
create or replace function private.approve_interview_e2e_user() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.email like 'interview-e2e-%@example.com' then
    insert into private.beta_testers (user_id, source, status, decided_at)
      values (new.id, 'existing', 'approved', now()) on conflict do nothing;
  end if;
  return new;
end
$$;
revoke all on function private.approve_interview_e2e_user() from public, anon, authenticated;
drop trigger if exists approve_interview_e2e_user on auth.users;
create trigger approve_interview_e2e_user after insert on auth.users
  for each row execute function private.approve_interview_e2e_user();
