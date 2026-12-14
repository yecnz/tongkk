begin;
create or replace function public.preparation_create(p_user uuid,p_id uuid,p_course uuid,p_material text,p_hash text,p_key text,p_snapshot text,p_config jsonb,p_kinds text[]) returns jsonb
language plpgsql security invoker set search_path=public,pg_catalog as $$
declare r preparation_requests;a preparation_artifacts;k text;m materials;
begin
 perform pg_advisory_xact_lock(hashtextextended(p_user::text,1));
 -- An explicit request id cannot be repurposed, even if its new content already
 -- has a canonical request. Check that contract before content deduplication.
 select * into r from preparation_requests where id=p_id;
 if found then
   if r.user_id<>p_user or r.request_key<>p_key then raise exception 'LS_CONFLICT'; end if;
   return preparation_read(p_user,r.id);
 end if;
 select * into r from preparation_requests where user_id=p_user and request_key=p_key;
 if found then return preparation_read(p_user,r.id); end if;
 select * into m from materials where course_id=p_course and id=p_material and user_id=p_user for share;
 if not found then raise exception 'LS_NOT_FOUND'; end if;
 if encode(sha256(convert_to(m.markdown,'UTF8')),'hex')<>p_hash then raise exception 'LS_SOURCE_CHANGED'; end if;
 if cardinality(p_kinds)<1 or cardinality(p_kinds)>3 then raise exception 'LS_CONFLICT'; end if;
 if (select count(*) from preparation_artifacts where user_id=p_user and created_at>now()-interval '1 day')+cardinality(p_kinds)>30 then raise exception 'LS_BUSY'; end if;
 insert into preparation_requests values(p_id,p_user,p_course,p_material,p_hash,p_key,p_snapshot,p_config,now()) returning * into r;
 foreach k in array p_kinds loop
 insert into preparation_artifacts(user_id,request_id,kind) values(p_user,p_id,k) returning * into a;
 insert into background_jobs(user_id,kind,target_id,preparation_id) values(p_user,'preparation',a.id,a.id);
 end loop;
 return preparation_read(p_user,r.id);
end; $$;
revoke all on function public.preparation_create(uuid,uuid,uuid,text,text,text,text,jsonb,text[]) from public,anon,authenticated;
grant execute on function public.preparation_create(uuid,uuid,uuid,text,text,text,text,jsonb,text[]) to service_role;
commit;
