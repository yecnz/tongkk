// @vitest-environment jsdom
import { act,createElement as h } from 'react';
import { createRoot,type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach,afterEach,it,expect,vi } from 'vitest';
const mocks=vi.hoisted(()=>({auth:{user:{id:'owner'}},request:vi.fn(),invalidate:vi.fn()}));
vi.mock('../../AuthContext',()=>({useAuth:()=>mocks.auth}));
vi.mock('../../services/workflow',()=>({workflowRequest:mocks.request,WorkflowError:class extends Error{status=500;}}));
vi.mock('../../services/supabase',()=>({requireSupabaseUser:async()=>mocks.auth.user}));
vi.mock('../../services/courses',()=>({fetchCourses:async()=>[{id:'course',name:'운영체제'}]}));
vi.mock('../../services/materials',()=>({invalidateMaterialsCache:mocks.invalidate}));
import {SourceProvider} from './SourceConnections';
let root:Root,container:HTMLDivElement;
beforeEach(()=>{mocks.auth.user={id:'owner'};vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);container=document.createElement('div');document.body.append(container);root=createRoot(container);});
afterEach(async()=>{await act(async()=>root.unmount());container.remove();vi.unstubAllGlobals();vi.clearAllMocks();});
it('keeps imported content as a draft until the user approves a new version',async()=>{
 const state={configured:true,connection:{status:'connected',revision:1},drafts:[{id:'draft',course_id:'course',external_id:'doc',title:'외부 강의',markdown:'검토할 본문',status:'ready',source_modified:'2026-11-23',notices:['텍스트만 가져왔어요.']}]};
 mocks.request.mockImplementation(async(_path:string,method?:string)=>method==='POST'?{}:state);
 await act(async()=>root.render(h(MemoryRouter,null,h(SourceProvider,{provider:'google-drive'}))));
 expect(container.textContent).toContain('검토할 본문');expect(container.textContent).toContain('텍스트만 가져왔어요.');expect(mocks.request).toHaveBeenCalledTimes(1);
 const approve=[...container.querySelectorAll('button')].find(b=>b.textContent==='새 자료 버전으로 저장')!;
 await act(async()=>approve.click());
 expect(mocks.request).toHaveBeenCalledWith('/source-integrations/drafts/draft/actions','POST',{action:'apply'});
 expect(mocks.invalidate).toHaveBeenCalledWith('운영체제');
});

const partial={status:'analyzing',import_id:'import-1',course_id:'course',title:'41페이지 강의',job:{id:'job',status:'partial',progress:{stage:'complete',completed:40,total:41,detail:8,verified:2},result:{markdown:'완료된 40페이지 본문',analysis:{total_pages:41,completed_pages:40,detail_pages:8,verified_pages:2,failed_pages:[41],warnings:[],complete:false}}}};

it('shows partial Drive analysis without creating a draft, then retries and saves only the completed draft',async()=>{
 const draft={id:'new-draft',course_id:'course',external_id:'doc',title:'41페이지 강의',markdown:'전체 41페이지 본문',status:'ready',source_modified:'2026-12-14',notices:[]};
 let drafts:unknown[]=[];
 const completed={...partial,job:{...partial.job,status:'completed',result:{...partial.job.result,analysis:{...partial.job.result.analysis,complete:true,failed_pages:[],completed_pages:41}}}};
 mocks.request.mockImplementation(async(path:string)=>{
  if(path.endsWith('/documents?q='))return{documents:[{id:'doc',title:'강의',modified:'',kind:'pdf'}],cursor:null};
  if(path.endsWith('/imports'))return partial;
  if(path.endsWith('/retry'))return completed;
  if(path.endsWith('/complete')){drafts=[draft];return draft;}
  return{configured:true,connection:{status:'connected',revision:1},drafts};
 });
 await act(async()=>root.render(h(MemoryRouter,null,h(SourceProvider,{provider:'google-drive'}))));
 await act(async()=>[...container.querySelectorAll('button')].find(b=>b.textContent==='자료 찾기')!.click());
 await act(async()=>[...container.querySelectorAll('button')].find(b=>b.textContent==='최신 본문 가져와 비교')!.click());
 expect(container.textContent).toContain('40/41페이지');
 expect(container.textContent).toContain('완료된 40페이지 본문');
 expect(container.textContent).not.toContain('새 자료 버전으로 저장');
 expect(mocks.request.mock.calls.some(([path])=>String(path).endsWith('/complete'))).toBe(false);
 expect(container.querySelector('[aria-label="저장할 과목"]')?.getAttribute('aria-disabled')==='true'
  ||container.querySelector('[aria-label="저장할 과목"]')?.hasAttribute('disabled')).toBe(true);
 await act(async()=>[...container.querySelectorAll('button')].find(b=>b.textContent==='남은 분석 다시 시도')!.click());
 expect(container.textContent).toContain('전체 41페이지 본문');
 expect(container.textContent).toContain('새 자료 버전으로 저장');
 expect(mocks.request.mock.calls.some(([path])=>String(path).endsWith('/actions'))).toBe(false);
});

it('ignores a late import response after switching accounts and never finalizes it',async()=>{
 let resolveImport!:(value:unknown)=>void;
 const pending=new Promise(resolve=>{resolveImport=resolve;});
 mocks.request.mockImplementation(async(path:string)=>{
  if(path.endsWith('/documents?q='))return{documents:[{id:'doc',title:'강의',modified:'',kind:'pdf'}],cursor:null};
  if(path.endsWith('/imports'))return pending;
  return{configured:true,connection:{status:'connected',revision:1},drafts:[]};
 });
 await act(async()=>root.render(h(MemoryRouter,null,h(SourceProvider,{provider:'google-drive'}))));
 await act(async()=>[...container.querySelectorAll('button')].find(b=>b.textContent==='자료 찾기')!.click());
 await act(async()=>{[...container.querySelectorAll('button')].find(b=>b.textContent==='최신 본문 가져와 비교')!.click();});
 mocks.auth.user={id:'other'};
 await act(async()=>root.render(h(MemoryRouter,null,h(SourceProvider,{provider:'google-drive'}))));
 await act(async()=>resolveImport(partial));
 expect(container.textContent).not.toContain('완료된 40페이지 본문');
 expect(mocks.request.mock.calls.some(([path])=>String(path).endsWith('/complete'))).toBe(false);
});
