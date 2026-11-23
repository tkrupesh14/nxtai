-- Closed beta: emails that get approved testers started (B.7).
--   · welcome: a minute after approval, with three first missions (build a course, finish a lesson, solve a
--     coding problem). It replaces the generic notification email for the approval (that notification is marked
--     emailed, so the digest skips it; it still shows in the app).
--   · reminder 1: two days later, if they haven't been on Krpex for two days and haven't done all three missions.
--   · reminder 2: four days after reminder 1, on the same terms. Then nothing more.
-- Reminders go out only in the email sending hours (admin_settings.email_send_from/to, IST); the welcome any time.
-- Nobody on the do-not-send list, and nobody who turned notification emails off (or the "account" topic).
--
-- They go through Amazon SES like campaigns and are recorded as three automatic campaigns (email_campaigns.kind
-- 'automatic': beta-welcome, beta-reminder-1, beta-reminder-2), so /admin/email shows their opens, clicks, bounces
-- and unsubscribes, plus how many came back to Krpex afterwards. Admins can pause and resume them; the text
-- lives in lib/email/beta-nudge.ts. The app server sends them (lib/email/beta-nudge-job.ts):
-- app_beta_nudges_due → app_beta_nudge_start → SES → app_email_sent → app_beta_nudge_sent.
-- /admin/beta shows each tester's emails, missions and when they were last on Krpex.

-- ── Testers ─────────────────────────────────────────────────────────────────────────────────────────────
alter table private.beta_testers add column if not exists welcome_sent_at timestamptz;
alter table private.beta_testers add column if not exists nudges_sent int not null default 0;
alter table private.beta_testers add column if not exists last_nudge_at timestamptz;

-- Testers approved before this release already had the approval email.
update private.beta_testers set welcome_sent_at = coalesce(decided_at, now())
 where source = 'applied' and status = 'approved' and welcome_sent_at is null;

-- ── Automatic campaigns ─────────────────────────────────────────────────────────────────────────────────
alter table private.email_campaigns add column if not exists kind text not null default 'campaign';
alter table private.email_campaigns drop constraint if exists email_campaigns_kind_check;
alter table private.email_campaigns add constraint email_campaigns_kind_check check (kind in ('campaign', 'automatic'));

insert into private.email_campaigns (slug, name, subject, preview, body, kind, status, started_at, checked_from)
values
  ('beta-welcome', 'Beta welcome (automatic)', 'You''re in: welcome to the Krpex beta', 'Three missions to start',
   'Sent a minute after an admin approves a beta tester.', 'automatic', 'sending', now(), now()),
  ('beta-reminder-1', 'Beta reminder 1 (automatic)', 'Your free Pro is waiting', 'Here''s where you are',
   'Sent two days after the welcome to testers who haven''t been back or done all three missions.', 'automatic', 'sending', now(), now()),
  ('beta-reminder-2', 'Beta reminder 2 (automatic)', 'Quick question', 'What got in the way?',
   'Sent four days after reminder 1, on the same terms. The last one.', 'automatic', 'sending', now(), now())
on conflict (slug) do nothing;

create or replace function private.beta_email_slug(p_step text) returns text
language sql immutable set search_path = '' as $$
  select case p_step when 'welcome' then 'beta-welcome' when 'nudge1' then 'beta-reminder-1' when 'nudge2' then 'beta-reminder-2' end
$$;
revoke all on function private.beta_email_slug(text) from public, anon, authenticated;

-- ── Helpers ─────────────────────────────────────────────────────────────────────────────────────────────
-- Which of the three first missions someone has done.
create or replace function private.beta_missions(p_user uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'course', exists (select 1 from public.courses where user_id = p_user),
    'lesson', exists (select 1 from public.lessons where user_id = p_user and completed_at is not null),
    'problem', exists (select 1 from public.coding_submissions where user_id = p_user and solved))
$$;
revoke all on function private.beta_missions(uuid) from public, anon, authenticated;

-- True inside the email sending hours (IST), or always when no hours are set.
create or replace function private.email_hours_now(p_at timestamptz default now()) returns boolean
language sql stable security definer set search_path = '' as $$
  select case
    when s.email_send_from is null or s.email_send_to is null or s.email_send_to <= s.email_send_from then true
    else extract(hour from p_at at time zone 'Asia/Kolkata') >= s.email_send_from
     and extract(hour from p_at at time zone 'Asia/Kolkata') < s.email_send_to
  end
  from private.admin_settings s where s.id
$$;
revoke all on function private.email_hours_now(timestamptz) from public, anon, authenticated;

-- Whether the person an email went to was on Krpex afterwards (beta testers' page visits).
create or replace function private.email_came_back(p_email text, p_after timestamptz) returns boolean
language sql stable security definer set search_path = '' as $$
  select p_after is not null and exists (
    select 1 from auth.users u join private.page_views v on v.user_id = u.id
     where lower(u.email) = p_email and v.started_at > p_after)
$$;
revoke all on function private.email_came_back(text, timestamptz) from public, anon, authenticated;

-- ── Server: beta emails ─────────────────────────────────────────────────────────────────────────────────
-- Who gets which beta email now. step is 'welcome', 'nudge1' or 'nudge2'.
create or replace function public.app_beta_nudges_due(p_key text, p_limit int default 20) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  result jsonb;
  v_hours boolean := private.email_hours_now(now());
begin
  perform private.require_server_key(p_key);
  if not private.beta_closed() then return '[]'::jsonb; end if;

  insert into public.notification_email_settings (user_id)
  select b.user_id from private.beta_testers b
   where b.source = 'applied' and b.status = 'approved' and b.nudges_sent < 2
  on conflict (user_id) do nothing;

  with base as (
    select b.user_id, b.decided_at, b.welcome_sent_at, b.nudges_sent, b.last_nudge_at,
           lower(u.email::text) as email,
           coalesce(nullif(btrim(b.name), ''), nullif(btrim(p.full_name), ''), '') as name,
           private.beta_missions(b.user_id) as missions,
           (select max(v.started_at) from private.page_views v where v.user_id = b.user_id) as last_seen
      from private.beta_testers b
      join auth.users u on u.id = b.user_id
      join public.notification_email_settings s on s.user_id = b.user_id
      left join public.users p on p.id = b.user_id
     where b.source = 'applied' and b.status = 'approved'
       and u.email is not null and u.email_confirmed_at is not null
       and s.frequency <> 'off' and s.account
       and not exists (select 1 from private.email_suppressions x where x.email = lower(u.email::text))
  ), stepped as (
    select *, case
        when welcome_sent_at is null and decided_at < now() - interval '1 minute' and decided_at > now() - interval '3 days'
          then 'welcome'
        when not v_hours or welcome_sent_at is null or missions = '{"course": true, "lesson": true, "problem": true}'::jsonb then null
        when nudges_sent = 0 and welcome_sent_at < now() - interval '2 days'
             and coalesce(last_seen, '-infinity') < now() - interval '2 days' then 'nudge1'
        when nudges_sent = 1 and last_nudge_at < now() - interval '4 days'
             and coalesce(last_seen, '-infinity') < now() - interval '4 days' then 'nudge2'
      end as step
      from base
  ), due as (
    select st.* from stepped st
      join private.email_campaigns m on m.slug = private.beta_email_slug(st.step) and m.kind = 'automatic' and m.status = 'sending'
     order by st.step = 'welcome' desc, st.decided_at
     limit greatest(1, least(coalesce(p_limit, 20), 100))
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'user_id', d.user_id, 'step', d.step, 'email', d.email, 'name', d.name, 'missions', d.missions,
           'pro_until', (select pl.current_period_end from public.user_plans pl
                          where pl.user_id = d.user_id and pl.plan = 'pro' and pl.status = 'active' and pl.current_period_end > now()))
           order by d.step = 'welcome' desc, d.decided_at), '[]'::jsonb)
    into result from due d;
  return result;
end $$;
revoke all on function public.app_beta_nudges_due(text, int) from public;
grant execute on function public.app_beta_nudges_due(text, int) to anon, authenticated;

-- Records the email about to go out (in the step's automatic campaign) and returns {id, token} for tracking,
-- or null when there is nothing to send: the campaign is paused, it already went out, or 3 tries failed (the
-- step is then counted as done so it stops coming up).
create or replace function public.app_beta_nudge_start(p_key text, p_user uuid, p_step text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  m private.email_campaigns;
  v_email text;
  v_id bigint;
  v_token text;
begin
  perform private.require_server_key(p_key);
  if private.beta_email_slug(p_step) is null then raise exception 'bad step' using errcode = '22023'; end if;
  select * into m from private.email_campaigns where slug = private.beta_email_slug(p_step) and kind = 'automatic' and status = 'sending';
  if not found then return null; end if;
  select lower(email::text) into v_email from auth.users where id = p_user;
  if v_email is null then return null; end if;
  insert into private.email_sends as s (campaign_id, email, status, claimed_at, attempts)
  values (m.id, v_email, 'sending', now(), 1)
  on conflict (campaign_id, email) do update set status = 'sending', claimed_at = now(), attempts = s.attempts + 1, error = null
   where s.status in ('queued', 'failed', 'sending') and s.attempts < 3
  returning s.id, s.token into v_id, v_token;
  if v_id is null then
    perform public.app_beta_nudge_sent(p_key, p_user, p_step);
    return null;
  end if;
  return jsonb_build_object('id', v_id, 'token', v_token);
end $$;

-- The email for p_step went out.
create or replace function public.app_beta_nudge_sent(p_key text, p_user uuid, p_step text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform private.require_server_key(p_key);
  if p_step = 'welcome' then
    update private.beta_testers set welcome_sent_at = now() where user_id = p_user and welcome_sent_at is null;
    update public.notifications set emailed_at = now()
     where user_id = p_user and kind = 'beta_approved' and emailed_at is null;
  elsif p_step in ('nudge1', 'nudge2') then
    update private.beta_testers set nudges_sent = case p_step when 'nudge1' then 1 else 2 end, last_nudge_at = now()
     where user_id = p_user and nudges_sent < case p_step when 'nudge1' then 1 else 2 end;
  else
    raise exception 'bad step' using errcode = '22023';
  end if;
end $$;

revoke all on function public.app_beta_nudge_start(text, uuid, text) from public;
grant execute on function public.app_beta_nudge_start(text, uuid, text) to anon, authenticated;
revoke all on function public.app_beta_nudge_sent(text, uuid, text) from public;
grant execute on function public.app_beta_nudge_sent(text, uuid, text) to anon, authenticated;

-- ── Campaigns: leave automatic ones out of claiming, starting and stopping ──────────────────────────────
-- As in migration 048, plus: only kind 'campaign' (automatic ones are sent by their own job and never "finish").
create or replace function public.app_email_claim(p_key text, p_limit int default 20)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  m record;
  v_room int;
  v_out jsonb := '[]';
begin
  perform private.require_server_key(p_key);
  for m in select id from private.email_campaigns where status = 'sending' and kind = 'campaign' loop
    perform private.email_check_health(m.id);
    if not exists (select 1 from private.email_sends where campaign_id = m.id and status in ('queued', 'sending')) then
      update private.email_campaigns set status = 'done', finished_at = now(), updated_at = now() where id = m.id and status = 'sending';
    end if;
  end loop;
  update private.email_sends s set status = 'skipped', error = 'On the do-not-send list'
   where s.status = 'queued' and exists (select 1 from private.email_suppressions x where x.email = s.email)
     and exists (select 1 from private.email_campaigns c where c.id = s.campaign_id and c.kind = 'campaign');
  v_room := least(greatest(coalesce(p_limit, 20), 0), 100,
                  greatest(private.email_allowed_now(now()) - private.email_sent_today()
                           - (select count(*)::int from private.email_sends where status = 'sending' and claimed_at > now() - interval '15 minutes'), 0));
  if v_room = 0 then return v_out; end if;
  with picked as (
    select s.id from private.email_sends s join private.email_campaigns c on c.id = s.campaign_id
     where c.status = 'sending' and c.kind = 'campaign'
       and (s.status = 'queued' or (s.status = 'sending' and s.claimed_at < now() - interval '15 minutes'))
     order by s.id limit v_room for update of s skip locked
  ), claimed as (
    update private.email_sends s set status = 'sending', claimed_at = now(), attempts = s.attempts + 1
      from picked where s.id = picked.id
    returning s.*
  )
  select coalesce(jsonb_agg(jsonb_build_object('id', k.id, 'token', k.token, 'email', k.email, 'name', ct.name,
           'campaign', jsonb_build_object('id', c.id, 'slug', c.slug, 'subject', c.subject, 'preview', c.preview, 'body', c.body, 'from_name', c.from_name))
           order by k.id), '[]')
    into v_out
    from claimed k join private.email_campaigns c on c.id = k.campaign_id left join private.email_contacts ct on ct.id = k.contact_id;
  return v_out;
end $$;

-- As in migration 047; automatic campaigns can only be paused and resumed.
create or replace function public.admin_email_campaign_set(p_id uuid, p_action text)
returns text language plpgsql security definer set search_path = '' as $$
declare
  m private.email_campaigns;
  n int;
begin
  perform private.require_admin();
  select * into m from private.email_campaigns where id = p_id for update;
  if not found then return 'bad_state'; end if;
  if m.kind = 'automatic' and p_action not in ('pause', 'resume') then return 'bad_state'; end if;
  if p_action = 'start' then
    if m.status <> 'draft' then return 'bad_state'; end if;
    if btrim(m.subject) = '' or btrim(m.body) = '' then return 'incomplete'; end if;
    insert into private.email_sends (campaign_id, contact_id, email)
    select m.id, c.id, c.email from private.email_contacts c
     where (m.tags = '{}' or c.tags && m.tags)
       and not exists (select 1 from private.email_suppressions x where x.email = c.email)
    on conflict (campaign_id, email) do nothing;
    get diagnostics n = row_count;
    if n = 0 then return 'empty'; end if;
    update private.email_campaigns set status = 'sending', started_at = now(), checked_from = now(), updated_at = now() where id = p_id;
  elsif p_action = 'pause' then
    if m.status <> 'sending' then return 'bad_state'; end if;
    update private.email_campaigns set status = 'paused', paused_reason = 'Paused by an admin.', updated_at = now() where id = p_id;
  elsif p_action = 'resume' then
    if m.status <> 'paused' then return 'bad_state'; end if;
    update private.email_campaigns set status = 'sending', paused_reason = null, checked_from = now(), updated_at = now() where id = p_id;
  elsif p_action = 'stop' then
    if m.status not in ('sending', 'paused') then return 'bad_state'; end if;
    update private.email_sends set status = 'skipped', error = 'Campaign stopped' where campaign_id = p_id and status = 'queued';
    update private.email_campaigns set status = 'done', finished_at = now(), updated_at = now() where id = p_id;
  else
    raise exception 'bad action' using errcode = '22023';
  end if;
  insert into private.admin_log (admin, action, detail)
  values (auth.uid(), 'email:' || p_action, jsonb_build_object('campaign', m.slug) || case when p_action = 'start' then jsonb_build_object('recipients', n) else '{}' end);
  return 'ok';
end $$;

-- ── Admin: results ──────────────────────────────────────────────────────────────────────────────────────
-- As in migration 047, plus came_back: on Krpex after the email (beta testers' page visits).
create or replace function private.email_campaign_stats(p_campaign uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'recipients', count(*),
    'queued', count(*) filter (where s.status in ('queued', 'sending')),
    'sent', count(*) filter (where s.status in ('sent', 'bounced', 'complained')),
    'delivered', count(*) filter (where s.delivered_at is not null),
    'bounced', count(*) filter (where s.status = 'bounced'),
    'complained', count(*) filter (where s.status = 'complained'),
    'failed', count(*) filter (where s.status = 'failed'),
    'skipped', count(*) filter (where s.status = 'skipped'),
    'opened', count(*) filter (where s.opened_at is not null),
    'clicked', count(*) filter (where s.clicked_at is not null),
    'unsubscribed', count(*) filter (where s.unsubscribed_at is not null),
    'signed_up', count(*) filter (where exists (
        select 1 from auth.users u where lower(u.email) = s.email and u.created_at >= s.sent_at)),
    'applied', count(*) filter (where exists (
        select 1 from private.beta_testers b join auth.users u on u.id = b.user_id
         where lower(u.email) = s.email and b.source = 'applied' and b.created_at >= s.sent_at)),
    'came_back', count(*) filter (where private.email_came_back(s.email, s.sent_at)))
  from private.email_sends s where s.campaign_id = p_campaign;
$$;
revoke all on function private.email_campaign_stats(uuid) from public, anon, authenticated;

-- As in migration 047, plus each campaign's kind.
create or replace function public.admin_email_overview()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.require_admin();
  return jsonb_build_object(
    'contacts', (select count(*) from private.email_contacts),
    'sendable', (select count(*) from private.email_contacts c where not exists (select 1 from private.email_suppressions x where x.email = c.email)),
    'suppressed', (select jsonb_object_agg(reason, n) from (select reason, count(*) as n from private.email_suppressions group by reason) x),
    'tags', coalesce((select jsonb_agg(jsonb_build_object('tag', t, 'contacts', n) order by n desc, t)
                        from (select t, count(*) as n from private.email_contacts, unnest(tags) t group by t) x), '[]'::jsonb),
    'imports', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'source', source, 'consent_note', consent_note, 'file_name', file_name,
                          'tags', tags, 'counts', counts, 'created_at', created_at) order by created_at desc)
                        from (select * from private.email_imports order by created_at desc limit 10) x), '[]'::jsonb),
    'today', jsonb_build_object('sent', private.email_sent_today(), 'cap', private.email_daily_cap()),
    'campaigns', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'slug', slug, 'name', name, 'subject', subject, 'status', status,
                          'kind', kind, 'paused_reason', paused_reason, 'created_at', created_at, 'started_at', started_at, 'finished_at', finished_at,
                          'stats', private.email_campaign_stats(id)) order by kind = 'automatic', created_at desc)
                        from private.email_campaigns), '[]'::jsonb));
end $$;

-- As in migration 047, plus the campaign's kind, a 'came_back' filter and column, and the tester's name for
-- beta emails (they have no contact row).
create or replace function public.admin_email_campaign(p_id uuid, p_filter text default 'all', p_limit int default 50, p_offset int default 0)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  m private.email_campaigns;
  v_filter text := coalesce(p_filter, 'all');
begin
  perform private.require_admin();
  select * into m from private.email_campaigns where id = p_id;
  if not found then return null; end if;
  return (with base as (
      select s.*,
             coalesce(c.name, (select b.name from private.beta_testers b join auth.users u on u.id = b.user_id
                                where lower(u.email) = s.email limit 1)) as name,
             exists (select 1 from auth.users u where lower(u.email) = s.email and u.created_at >= s.sent_at) as signed_up,
             exists (select 1 from private.beta_testers b join auth.users u on u.id = b.user_id
                      where lower(u.email) = s.email and b.source = 'applied' and b.created_at >= s.sent_at) as applied,
             private.email_came_back(s.email, s.sent_at) as came_back
        from private.email_sends s left join private.email_contacts c on c.id = s.contact_id
       where s.campaign_id = p_id
    ), picked as (
      select * from base where case v_filter
        when 'queued' then status in ('queued', 'sending')
        when 'sent' then status in ('sent', 'bounced', 'complained')
        when 'opened' then opened_at is not null
        when 'not_opened' then status = 'sent' and opened_at is null
        when 'clicked' then clicked_at is not null
        when 'bounced' then status = 'bounced'
        when 'complained' then status = 'complained'
        when 'unsubscribed' then unsubscribed_at is not null
        when 'failed' then status in ('failed', 'skipped')
        when 'signed_up' then signed_up
        when 'applied' then applied
        when 'came_back' then came_back
        else true end
    )
    select jsonb_build_object(
      'campaign', jsonb_build_object('id', m.id, 'slug', m.slug, 'name', m.name, 'subject', m.subject, 'preview', m.preview, 'body', m.body,
                    'from_name', m.from_name, 'tags', m.tags, 'status', m.status, 'kind', m.kind, 'paused_reason', m.paused_reason,
                    'created_at', m.created_at, 'started_at', m.started_at, 'finished_at', m.finished_at),
      'audience', case when m.status = 'draft' then (
          select count(*) from private.email_contacts c
           where (m.tags = '{}' or c.tags && m.tags)
             and not exists (select 1 from private.email_suppressions x where x.email = c.email)) end,
      'stats', private.email_campaign_stats(p_id),
      'health', private.email_health(p_id),
      'today', jsonb_build_object('sent', private.email_sent_today(), 'cap', private.email_daily_cap()),
      'total', (select count(*) from picked),
      'rows', coalesce((select jsonb_agg(jsonb_build_object('email', email, 'name', name, 'status', status, 'sent_at', sent_at,
                  'delivered_at', delivered_at, 'opened_at', opened_at, 'opens', opens, 'clicked_at', clicked_at, 'clicks', clicks,
                  'unsubscribed_at', unsubscribed_at, 'error', error, 'signed_up', signed_up, 'applied', applied, 'came_back', came_back) order by id)
        from (select * from picked order by id
               limit least(greatest(coalesce(p_limit, 50), 1), 200) offset least(greatest(coalesce(p_offset, 0), 0), 100000)) x), '[]'::jsonb)));
end $$;

-- As in migration 046, plus for approved testers: last time on Krpex, the three missions and the beta emails
-- (welcome_sent_at / nudges_sent, and the tracked sends with opens and clicks).
create or replace function public.admin_beta_list(p_status text default 'waiting', p_search text default '', p_limit int default 50, p_offset int default 0)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  s text := '%' || replace(replace(replace(lower(btrim(coalesce(p_search, ''))), '\', '\\'), '%', '\%'), '_', '\_') || '%';
  v_status text := case when p_status in ('waiting', 'approved', 'declined', 'existing', 'all') then p_status else 'waiting' end;
begin
  perform private.require_admin();
  return (with base as (
      select b.*, u.email::text as email, u.last_sign_in_at, a.email::text as decided_by_email, public.current_plan(b.user_id) as plan
        from private.beta_testers b
        join auth.users u on u.id = b.user_id
        left join auth.users a on a.id = b.decided_by
       where (v_status = 'all' or (v_status = 'existing' and b.source = 'existing') or (b.source = 'applied' and b.status = v_status))
         and (s = '%%' or lower(coalesce(u.email, '')) like s or lower(coalesce(b.name, '')) like s or lower(coalesce(b.goal, '')) like s
              or coalesce(b.ref, '') like s or coalesce(b.whatsapp, '') like s)
    )
    select jsonb_build_object(
      'closed', private.beta_closed(),
      'counts', (select jsonb_build_object(
          'waiting', count(*) filter (where source = 'applied' and status = 'waiting'),
          'approved', count(*) filter (where source = 'applied' and status = 'approved'),
          'declined', count(*) filter (where source = 'applied' and status = 'declined'),
          'existing', count(*) filter (where source = 'existing')) from private.beta_testers),
      'sources', coalesce((select jsonb_agg(jsonb_build_object(
          'ref', ref, 'applied', applied, 'waiting', waiting, 'approved', approved, 'active_7d', active_7d) order by applied desc, ref nulls last)
        from (select b.ref, count(*) as applied,
                     count(*) filter (where b.status = 'waiting') as waiting,
                     count(*) filter (where b.status = 'approved') as approved,
                     count(*) filter (where b.status = 'approved' and exists (
                       select 1 from private.page_views v where v.user_id = b.user_id and v.started_at > now() - interval '7 days')) as active_7d
                from private.beta_testers b where b.source = 'applied' group by b.ref) x), '[]'::jsonb),
      'total', (select count(*) from base),
      'rows', coalesce((select jsonb_agg(jsonb_build_object(
          'user_id', user_id, 'email', email, 'source', source, 'status', status, 'name', name, 'role', role, 'goal', goal,
          'device', device, 'heard_from', heard_from, 'ref', ref, 'whatsapp', whatsapp, 'consent_at', consent_at, 'note', note, 'pro_days', pro_days,
          'created_at', created_at, 'decided_at', decided_at, 'decided_by', decided_by_email,
          'last_sign_in_at', last_sign_in_at, 'plan', plan,
          'last_seen', (select max(v.started_at) from private.page_views v where v.user_id = x.user_id),
          'missions', case when source = 'applied' and status = 'approved' then private.beta_missions(user_id) end,
          'welcome_sent_at', welcome_sent_at, 'nudges_sent', nudges_sent, 'last_nudge_at', last_nudge_at,
          'emails', case when source = 'applied' and status = 'approved' then coalesce((
              select jsonb_agg(jsonb_build_object('slug', c.slug, 'status', e.status, 'sent_at', e.sent_at,
                                                  'opened_at', e.opened_at, 'clicked_at', e.clicked_at) order by e.id)
                from private.email_sends e join private.email_campaigns c on c.id = e.campaign_id
               where c.kind = 'automatic' and e.email = lower(x.email)), '[]'::jsonb) end) order by created_at desc)
        from (select * from base order by created_at desc
               limit least(greatest(coalesce(p_limit, 50), 1), 100) offset least(greatest(coalesce(p_offset, 0), 0), 100000)) x), '[]'::jsonb)));
end $$;
