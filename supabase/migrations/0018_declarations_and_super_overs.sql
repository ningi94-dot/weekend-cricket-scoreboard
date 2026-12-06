-- Let's Play Cricket: first-innings declarations and repeatable Super Overs.
-- Super Over innings remain in the scorecard but are excluded from aggregate stats.

alter table public.matches
  add column if not exists regulation_second_innings_max_legal_balls smallint,
  add column if not exists tie_break_status text not null default 'none',
  add column if not exists result_method text;

alter table public.innings
  add column if not exists innings_kind text not null default 'regulation',
  add column if not exists super_over_round smallint,
  add column if not exists max_legal_balls smallint,
  add column if not exists is_declared boolean not null default false;

alter table public.innings
  drop constraint if exists innings_match_id_batting_team_side_key,
  drop constraint if exists innings_innings_number_check;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'matches_regulation_second_innings_max_balls_check') then
    alter table public.matches add constraint matches_regulation_second_innings_max_balls_check
      check (regulation_second_innings_max_legal_balls is null or regulation_second_innings_max_legal_balls between 6 and 600);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'matches_tie_break_status_check') then
    alter table public.matches add constraint matches_tie_break_status_check
      check (tie_break_status in ('none', 'awaiting_decision', 'super_over'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'matches_result_method_check') then
    alter table public.matches add constraint matches_result_method_check
      check (result_method is null or result_method in ('regulation', 'tie', 'super_over'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'innings_innings_number_check') then
    alter table public.innings add constraint innings_innings_number_check
      check (innings_number between 1 and 100);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'innings_kind_check') then
    alter table public.innings add constraint innings_kind_check
      check (innings_kind in ('regulation', 'super_over'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'innings_super_over_round_check') then
    alter table public.innings add constraint innings_super_over_round_check
      check ((innings_kind = 'regulation' and super_over_round is null) or (innings_kind = 'super_over' and super_over_round > 0));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'innings_max_legal_balls_check') then
    alter table public.innings add constraint innings_max_legal_balls_check
      check (max_legal_balls is null or max_legal_balls between 1 and 600);
  end if;
end $$;

create index if not exists innings_match_kind_round_idx
  on public.innings (match_id, innings_kind, super_over_round, innings_number);

create or replace function public.declare_first_innings(
  p_match_id uuid,
  p_second_innings_max_legal_balls smallint
)
returns void
language plpgsql
set search_path = public
as $$
begin
  update public.matches
  set regulation_second_innings_max_legal_balls = p_second_innings_max_legal_balls,
      updated_at = now()
  where id = p_match_id and status = 'live';
  if not found then raise exception 'Match is not live'; end if;

  update public.innings
  set status = 'completed', is_declared = true, completed_at = now(),
      pending_action = null, pending_dismissed_player_id = null,
      pending_previous_bowler_id = null, pending_completed_over = null
  where match_id = p_match_id and innings_number = 1
    and innings_kind = 'regulation' and status = 'in_progress';
  if not found then raise exception 'First innings is not available to declare'; end if;
end;
$$;

create or replace function public.reopen_declared_first_innings(p_match_id uuid)
returns void
language plpgsql
set search_path = public
as $$
begin
  if exists (select 1 from public.innings where match_id = p_match_id and innings_number > 1) then
    raise exception 'The innings cannot be reopened after the chase has started';
  end if;

  update public.innings
  set status = 'in_progress', is_declared = false, completed_at = null
  where match_id = p_match_id and innings_number = 1
    and innings_kind = 'regulation' and status = 'completed' and is_declared = true;
  if not found then raise exception 'No declared innings is available to reopen'; end if;

  update public.matches
  set regulation_second_innings_max_legal_balls = null, updated_at = now()
  where id = p_match_id and status = 'live';
  if not found then raise exception 'Match is not live'; end if;
end;
$$;

revoke all on function public.declare_first_innings(uuid, smallint) from public;
revoke all on function public.reopen_declared_first_innings(uuid) from public;
grant execute on function public.declare_first_innings(uuid, smallint) to service_role;
grant execute on function public.reopen_declared_first_innings(uuid) to service_role;
