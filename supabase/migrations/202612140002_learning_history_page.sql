begin;

-- A stable cursor keeps older sessions reachable as new sessions finish.
create or replace function public.learning_session_history_page(
  p_user uuid, p_limit integer, p_before_at timestamptz default null, p_before_id uuid default null
) returns jsonb
language sql stable security invoker set search_path=public,pg_catalog as $$
  select coalesce(jsonb_agg(to_jsonb(r) order by r.updated_at desc,r.id desc),'[]'::jsonb)
  from (
    select s.id,p.material_name,s.status,s.updated_at
    from learning_sessions s
    join learning_session_packs p on p.id=s.pack_id and p.user_id=p_user
    where s.user_id=p_user and s.status in ('completed','abandoned')
      and (p_before_at is null or (s.updated_at,s.id)<(p_before_at,p_before_id))
    order by s.updated_at desc,s.id desc
    limit greatest(1,least(coalesce(p_limit,30),30))+1
  ) r;
$$;
revoke all on function public.learning_session_history_page(uuid,integer,timestamptz,uuid) from public,anon,authenticated;
grant execute on function public.learning_session_history_page(uuid,integer,timestamptz,uuid) to service_role;

commit;
