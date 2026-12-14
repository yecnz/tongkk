begin;
create or replace function public.preparation_statuses(p_user uuid,p_course uuid) returns jsonb
language sql stable security definer set search_path=public as $$
 select coalesce(jsonb_agg(to_jsonb(s)),'[]'::jsonb) from (
   select material_id,
     count(*) filter(where current_source and status='queued') as queued,
     count(*) filter(where current_source and status='ready') as ready,
     count(*) filter(where current_source and status='failed') as failed,
     count(*) filter(where current_source and status='applied') as applied,
     count(*) filter(where not current_source) as outdated
   from (
     select r.material_id,a.status,
       r.source_hash=encode(sha256(convert_to(m.markdown,'UTF8')),'hex') as current_source
     from preparation_requests r join preparation_artifacts a on a.request_id=r.id and a.user_id=p_user
     join materials m on m.course_id=r.course_id and m.id=r.material_id and m.user_id=p_user
     where r.user_id=p_user and r.course_id=p_course and a.status<>'discarded'
   ) artifacts
   group by material_id
 ) s;
$$;
revoke all on function public.preparation_statuses(uuid,uuid) from public,anon,authenticated;
grant execute on function public.preparation_statuses(uuid,uuid) to service_role;
commit;
