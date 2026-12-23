-- The opening question plus eight follow-ups require nine answer slots.
alter table private.code_interview_turns drop constraint if exists code_interview_turns_position_check;
alter table private.code_interview_turns
  add constraint code_interview_turns_position_check check (position between 1 and 9);

create or replace function public.app_code_interview_final_answer(
  p_key text, p_id uuid, p_request uuid, p_answer text
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  current_session jsonb;
  answer_count integer;
begin
  -- Reuse the owner's lookup, row lock and expiry handling. The lock lasts through this insert.
  current_session := public.app_code_interview(p_key, 'get', p_id);
  if current_session ? 'error' then
    return current_session;
  end if;
  if p_request is null or p_answer is null or char_length(btrim(p_answer)) not between 1 and 2000 then
    return jsonb_build_object('error', 'invalid');
  end if;
  if exists (
    select 1 from private.code_interview_turns where interview_id = p_id and id = p_request
  ) then
    return current_session;
  end if;
  if (current_session->'session'->>'ended_at') is not null then
    return jsonb_build_object('error', 'closed');
  end if;
  select count(*) into answer_count from private.code_interview_turns where interview_id = p_id;
  if answer_count > 8 then
    return jsonb_build_object('error', 'turn_limit');
  end if;
  if answer_count < 8 then
    return jsonb_build_object('error', 'invalid');
  end if;
  if exists (
    select 1 from private.code_interview_turns where interview_id = p_id and question is null
  ) then
    return jsonb_build_object('error', 'turn_pending');
  end if;

  -- An empty question marks a saved answer with no subsequent follow-up. NULL means AI work is pending.
  insert into private.code_interview_turns (interview_id, id, position, answer, fallback, question, created_at)
    values (p_id, p_request, 9, btrim(p_answer), '', '', clock_timestamp());
  return jsonb_build_object('session', private.code_interview_snapshot(p_id));
end
$$;
revoke all on function public.app_code_interview_final_answer(text, uuid, uuid, text) from public, anon;
grant execute on function public.app_code_interview_final_answer(text, uuid, uuid, text) to authenticated;
