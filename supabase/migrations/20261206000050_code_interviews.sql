-- Krpex Code mock interview pilot. The server key is required in addition to the learner's JWT.
create table if not exists private.code_interviews (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  start_request uuid,
  started_at timestamptz not null,
  deadline timestamptz not null,
  ended_at timestamptz,
  deleted_at timestamptz,
  problem text references public.coding_problems (slug) on update cascade,
  language text check (language in ('python', 'javascript')),
  code text not null default '',
  code_version integer not null default 0,
  sample_passed integer check (sample_passed between 0 and 20),
  report_state text not null default 'idle' check (report_state in ('idle', 'pending', 'failed', 'ready')),
  report jsonb,
  report_request uuid,
  report_started timestamptz,
  report_tries integer not null default 0
);
create unique index if not exists code_interviews_active on private.code_interviews (user_id)
  where ended_at is null;
create index if not exists code_interviews_user_time on private.code_interviews (user_id, started_at desc);
create index if not exists code_interviews_time on private.code_interviews (started_at);

create table if not exists private.code_interview_turns (
  interview_id uuid not null references private.code_interviews (id) on delete cascade,
  id uuid not null,
  position integer not null check (position between 1 and 8),
  answer text not null,
  fallback text not null,
  question text,
  created_at timestamptz not null,
  primary key (interview_id, id),
  unique (interview_id, position)
);
alter table private.code_interviews enable row level security;
alter table private.code_interview_turns enable row level security;
revoke all on private.code_interviews, private.code_interview_turns from public, anon, authenticated;

create or replace function private.code_interview_snapshot(p_id uuid)
returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'id', i.id, 'problem', i.problem, 'language', i.language,
    'started_at', i.started_at, 'deadline', i.deadline, 'ended_at', i.ended_at,
    'server_time', clock_timestamp(), 'code', i.code, 'code_version', i.code_version,
    'sample_passed', i.sample_passed, 'report', i.report, 'report_state', i.report_state,
    'report_tries', i.report_tries,
    'turns', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', t.id, 'answer', t.answer, 'question', t.question, 'fallback', t.fallback
      ) order by t.position)
      from private.code_interview_turns t where t.interview_id = i.id
    ), '[]'::jsonb))
  from private.code_interviews i where i.id = p_id
$$;
revoke all on function private.code_interview_snapshot(uuid) from public, anon, authenticated;

-- Reads and transitions share the ownership check. Provider work runs outside row locks, using
-- request IDs and short leases to recover when a process stops between reservation and completion.
create or replace function public.app_code_interview(
  p_key text, p_action text, p_id uuid default null, p_data jsonb default '{}'::jsonb
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  learner uuid := auth.uid();
  attempt private.code_interviews%rowtype;
  moment timestamptz;
  day_start timestamptz;
  request_id uuid;
  chosen_problem text;
  seen boolean;
  turn_count integer;
  next_question text;
  sample_count integer;
begin
  perform private.require_server_key(p_key);
  if learner is null or not exists (
    select 1 from private.beta_testers b where b.user_id = learner and b.status = 'approved'
  ) then
    return jsonb_build_object('error', 'access');
  end if;

  if p_action = 'list' then
    moment := clock_timestamp();
    day_start := date_trunc('day', moment at time zone 'Asia/Kolkata') at time zone 'Asia/Kolkata';
    return jsonb_build_object(
      'used_today', exists (select 1 from private.code_interviews where user_id = learner and started_at >= day_start),
      'items', coalesce((
        select jsonb_agg(jsonb_build_object(
          'id', i.id, 'problem', i.problem, 'language', i.language, 'started_at', i.started_at,
          'active', i.ended_at is null and i.deadline > moment, 'report_state', i.report_state
        ) order by i.started_at desc)
        from private.code_interviews i where i.user_id = learner and i.deleted_at is null
      ), '[]'::jsonb)
    );
  end if;

  if p_action = 'start' then
    if coalesce(p_data->>'language', '') not in ('python', 'javascript')
      or coalesce(p_data->>'difficulty', '') not in ('easy', 'medium') then
      return jsonb_build_object('error', 'invalid');
    end if;
    -- One short global lock makes both the individual and the pilot-wide allowances atomic.
    perform pg_advisory_xact_lock(50050);
    request_id := (p_data->>'request')::uuid;
    if request_id is not null then
      select id into p_id from private.code_interviews where user_id = learner and start_request = request_id;
      if found then
        return jsonb_build_object('id', p_id);
      end if;
    end if;
    select * into attempt from private.code_interviews where user_id = learner and ended_at is null for update;
    moment := clock_timestamp();
    day_start := date_trunc('day', moment at time zone 'Asia/Kolkata') at time zone 'Asia/Kolkata';
    if attempt.deadline > moment then
      return jsonb_build_object('id', attempt.id);
    end if;
    if exists (select 1 from private.code_interviews where user_id = learner and started_at >= day_start) then
      return jsonb_build_object('error', 'daily_limit');
    end if;
    if (select count(*) from private.code_interviews where started_at >= day_start) >= 10 then
      return jsonb_build_object('error', 'pilot_limit');
    end if;

    select p.slug, (
      exists (select 1 from public.coding_submissions s where s.user_id = learner and s.problem = p.slug)
      or exists (select 1 from public.coding_reveals r where r.user_id = learner and r.problem = p.slug)
      or exists (select 1 from private.code_interviews i where i.user_id = learner and i.problem = p.slug)
    ) into chosen_problem, seen
    from public.coding_problems p
    where p.active and p.difficulty = p_data->>'difficulty'
      and p.slug in ('move-zeros', 'greatest-common-divisor', 'sort-by-length', 'valid-sudoku-row',
                     'merge-sorted-lists', 'best-time-to-buy', 'pairs-with-difference', 'climbing-stairs')
    order by 2, (
      select max(i.started_at) from private.code_interviews i where i.user_id = learner and i.problem = p.slug
    ) nulls first, random()
    limit 1;
    if chosen_problem is null then
      return jsonb_build_object('error', 'unavailable');
    end if;
    if seen and coalesce(p_data->>'repeat', 'false') <> 'true' then
      return jsonb_build_object('error', 'repeat');
    end if;
    update private.code_interviews set ended_at = deadline where id = attempt.id;
    insert into private.code_interviews (user_id, problem, language, start_request, started_at, deadline)
    values (learner, chosen_problem, p_data->>'language', request_id, moment, moment + interval '30 minutes')
    returning id into p_id;
    return jsonb_build_object('id', p_id);
  end if;

  select * into attempt from private.code_interviews where id = p_id and user_id = learner for update;
  if not found or (attempt.deleted_at is not null and p_action <> 'delete') then
    return jsonb_build_object('error', 'missing');
  end if;
  moment := clock_timestamp();
  if attempt.ended_at is null and attempt.deadline <= moment then
    update private.code_interviews set ended_at = deadline where id = p_id returning * into attempt;
  end if;
  update private.code_interview_turns set question = fallback
    where interview_id = p_id and question is null
      and (attempt.ended_at is not null or created_at <= moment - interval '25 seconds');
  if attempt.report_state = 'pending' and attempt.report_started <= moment - interval '40 seconds' then
    update private.code_interviews set report_state = 'failed' where id = p_id returning * into attempt;
  end if;

  if p_action = 'delete' then
    if attempt.ended_at is null then
      return jsonb_build_object('error', 'active');
    end if;
    delete from private.code_interview_turns where interview_id = p_id;
    update private.code_interviews
      set deleted_at = coalesce(deleted_at, moment), problem = null, language = null, code = '',
        start_request = null, sample_passed = null, report = null, report_state = 'idle',
        report_request = null, report_started = null
      where id = p_id;
    return jsonb_build_object('deleted', true);
  end if;

  if p_action in ('save', 'turn') then
    if p_action = 'turn' and exists (
      select 1 from private.code_interview_turns where interview_id = p_id and id = (p_data->>'request')::uuid
    ) then
      return jsonb_build_object('session', private.code_interview_snapshot(p_id));
    end if;
    if attempt.ended_at is not null then
      return jsonb_build_object('error', 'closed');
    end if;
    if p_action = 'save' then
      sample_count := (p_data->>'passed')::integer;
      if p_data->>'code' is null or char_length(p_data->>'code') > 8000
        or sample_count not between 0 and 20 then
        return jsonb_build_object('error', 'invalid');
      end if;
      if attempt.code = p_data->>'code' and attempt.sample_passed is not distinct from sample_count then
        return jsonb_build_object('version', attempt.code_version);
      end if;
      if attempt.code_version is distinct from (p_data->>'version')::integer then
        return jsonb_build_object('error', 'conflict');
      end if;
      update private.code_interviews set code = p_data->>'code', sample_passed = sample_count, code_version = code_version + 1
        where id = p_id returning * into attempt;
      return jsonb_build_object('version', attempt.code_version);
    end if;

    request_id := (p_data->>'request')::uuid;
    if request_id is null or p_data->>'answer' is null or char_length(btrim(p_data->>'answer')) not between 1 and 2000 then
      return jsonb_build_object('error', 'invalid');
    end if;
    if exists (select 1 from private.code_interview_turns where interview_id = p_id and question is null) then
      return jsonb_build_object('error', 'turn_pending');
    end if;
    select count(*) into turn_count from private.code_interview_turns where interview_id = p_id;
    if turn_count >= 8 then
      return jsonb_build_object('error', 'turn_limit');
    end if;
    next_question := (array[
      'What assumptions are you making about the inputs and the required output?',
      'How would you approach the problem, and why?',
      'What other approach did you consider, and what is the trade-off?',
      'Can you walk through what your code does on a small input?',
      'Which edge case would you test first, and what output would you expect?',
      'What are the time and space costs of your approach?',
      'If an example failed, how would you narrow down the cause?',
      'What would you change if you had another five minutes?'
    ])[turn_count + 1];
    insert into private.code_interview_turns (interview_id, id, position, answer, fallback, created_at)
      values (p_id, request_id, turn_count + 1, btrim(p_data->>'answer'), next_question, moment);
    return jsonb_build_object('generate', true, 'session', private.code_interview_snapshot(p_id));
  end if;

  if p_action = 'reply' then
    update private.code_interview_turns set question = coalesce(nullif(left(p_data->>'question', 350), ''), fallback)
      where interview_id = p_id and id = (p_data->>'request')::uuid and question is null;
  elsif p_action = 'finish' then
    if attempt.ended_at is null then
      -- A manual finish requires the draft the learner actually reviewed. Expiry uses the last saved draft.
      if p_data->>'version' is null then
        return jsonb_build_object('error', 'active');
      end if;
      if attempt.code_version is distinct from (p_data->>'version')::integer then
        return jsonb_build_object('error', 'conflict');
      end if;
      update private.code_interviews set ended_at = moment where id = p_id;
      update private.code_interview_turns set question = fallback where interview_id = p_id and question is null;
    end if;
    request_id := (p_data->>'request')::uuid;
    if request_id is not null and attempt.report_request is distinct from request_id and (
      attempt.report_state = 'idle' or (
        attempt.report_state = 'failed' and attempt.report_tries < 2 and p_data->>'retry' = 'true'
      )
    ) then
      update private.code_interviews set report_state = 'pending', report_request = request_id,
        report_started = moment, report_tries = report_tries + 1 where id = p_id;
      return jsonb_build_object('generate', true, 'session', private.code_interview_snapshot(p_id));
    end if;
  elsif p_action = 'report' then
    update private.code_interviews
      set report = nullif(p_data->'report', 'null'::jsonb),
        report_state = case when jsonb_typeof(p_data->'report') = 'object' then 'ready' else 'failed' end
      where id = p_id and report_request = (p_data->>'request')::uuid and report_state = 'pending';
  elsif p_action <> 'get' then
    return jsonb_build_object('error', 'invalid');
  end if;

  return jsonb_build_object('session', private.code_interview_snapshot(p_id));
end
$$;
revoke all on function public.app_code_interview(text, text, uuid, jsonb) from public, anon;
grant execute on function public.app_code_interview(text, text, uuid, jsonb) to authenticated;
