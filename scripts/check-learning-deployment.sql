-- Read-only. Returns only deployment flags and aggregate queue counters.
-- Function signatures alone cannot tell whether an older function was replaced.
with deployed as (
  select
    pg_get_functiondef(to_regprocedure('public.workflow_claim()')) as claim,
    to_regprocedure('public.learning_session_history_page(uuid,integer,timestamptz,uuid)') as history,
    to_regprocedure('public.preparation_statuses(uuid,uuid)') as statuses,
    pg_get_functiondef(to_regprocedure('public.preparation_create(uuid,uuid,uuid,text,text,text,text,jsonb,text[])')) as prep
), queue as (
  select count(*) filter (where status='queued' and run_after < now() - interval '5 minutes') as waiting_over_5m,
         count(*) filter (where status='running' and lease_expires_at <= now()) as expired_leases,
         count(*) filter (where status='running' and lease_expires_at > now()) as live_leases,
         max(created_at) filter (where kind='preparation' and status='succeeded') as last_successful_preparation_created_at
  from public.background_jobs
)
select coalesce(claim like '%active.user_id=candidate.user_id%', false) as worker_recovery,
       history is not null as learning_history_page, statuses is not null as preparation_statuses,
       coalesce(position('where id=p_id' in prep)>0 and
                position('where id=p_id' in prep)<position('request_key=p_key' in prep), false) as preparation_idempotency,
       queue.*
from deployed cross join queue;
