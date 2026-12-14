-- Keep user concurrency limits from blocking unrelated queued work.
begin;
create or replace function public.workflow_claim() returns jsonb
language plpgsql security invoker set search_path=public,pg_catalog as $$
declare j background_jobs;s learning_sessions;o learning_session_operations;
begin
 -- Exhausted leases become visible failures rather than running forever.
 update background_jobs set status='failed',error_code='WORKER_EXPIRED' where status='running' and lease_expires_at<=now() and attempts>=max_attempts;
 for j in select candidate.* from background_jobs candidate
 where ((candidate.status='queued' and candidate.run_after<=now()) or
        (candidate.status='running' and candidate.lease_expires_at<=now() and candidate.attempts<candidate.max_attempts))
   and (select count(*) from background_jobs active where active.user_id=candidate.user_id
        and active.status='running' and active.lease_expires_at>now() and active.id<>candidate.id)<2
 order by candidate.run_after,candidate.created_at,candidate.id for update of candidate skip locked
 loop
 if not pg_try_advisory_xact_lock(hashtextextended(j.user_id::text,0)) then continue; end if;
 -- Recheck under the per-user lock: concurrent workers cannot exceed the limit.
 if (select count(*) from background_jobs where user_id=j.user_id and status='running' and lease_expires_at>now() and id<>j.id)>=2 then continue; end if;
 if j.kind='session' then
 select * into o from learning_session_operations where id=j.target_id and user_id=j.user_id for update;
 if not found or o.status<>'running' or o.attempt_no<>j.generation then update background_jobs set status='succeeded' where id=j.id; continue; end if;
 select * into s from learning_sessions where id=j.session_id and user_id=j.user_id for update;
 if s.status in ('completed','abandoned') or (j.attempts>0 and s.calls>=(select concept_count+2 from learning_session_packs where id=s.pack_id)) then
 update background_jobs set status='cancelled' where id=j.id; continue; end if;
 if j.attempts>0 then update learning_sessions set calls=calls+1 where id=s.id; end if;
 update learning_session_operations set lease_token=gen_random_uuid(),lease_expires_at=now()+interval '300 seconds' where id=o.id;
 elsif j.kind='review' then
 if not exists(select 1 from review_attempts where id=j.target_id and user_id=j.user_id and status='pending') then update background_jobs set status='succeeded' where id=j.id; continue; end if;
 update review_attempts set lease_expires_at=now()+interval '300 seconds' where id=j.target_id;
 elsif j.kind='revision' then
 if not exists(select 1 from explanation_evaluations where id=j.target_id and user_id=j.user_id and status='pending') then update background_jobs set status='succeeded' where id=j.id; continue; end if;
 update explanation_evaluations set lease_expires_at=now()+interval '300 seconds' where id=j.target_id;
 end if;
 update background_jobs set status='running',attempts=attempts+1,lease_token=gen_random_uuid(),lease_expires_at=now()+interval '300 seconds' where id=j.id returning * into j;
 return to_jsonb(j);
 end loop;
 return null;
end; $$;
commit;
