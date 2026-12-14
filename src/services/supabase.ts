import { createClient } from '@supabase/supabase-js';

// 클라이언트를 모듈 로드 시점이 아니라 첫 사용 시점에 만든다(지연 초기화). 예전에는 top-level에서
// 환경변수가 없으면 곧장 throw 했는데, 그러면 supabase를 간접 import만 하는 순수 로직 테스트
// (예: summaryStream → backend → supabase 경로로 끌려오는 splitMarkdownIntoChunks 테스트)까지
// 환경변수 없는 CI의 import 단계에서 스위트째로 깨졌다. 지연 초기화하면 실제로 클라이언트를
// 건드릴 때만 환경변수를 검사하므로, 순수 로직 테스트는 환경변수 없이도 import된다.
function createSupabaseClient() {
  const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
  const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY;
  if (!supabaseUrl || !supabaseAnonKey) {
    throw new Error('Supabase 환경변수 VITE_SUPABASE_URL, VITE_SUPABASE_ANON_KEY가 필요합니다.');
  }
  // PKCE 복구 세션은 서명된 AMR에 recovery 인증 방법을 보존한다.
  // 복구 메일은 요청한 브라우저에서 열어야 저장된 verifier로 코드를 교환할 수 있다.
  return createClient(supabaseUrl, supabaseAnonKey, { auth: {
    flowType: 'pkce',
    detectSessionInUrl: typeof window === 'undefined' || !/^\/integrations\/(google-calendar|google-drive|notion)\/callback$/.test(window.location.pathname),
  } });
}

// 호출부가 기대하는 클라이언트 타입은 createClient(url, key) "호출 결과"에서 그대로 끌어온다.
// (ReturnType<typeof createClient>처럼 제네릭 함수 자체에서 뽑으면 스키마가 never로 붕괴한다.)
type SupabaseClient = ReturnType<typeof createSupabaseClient>;

let client: SupabaseClient | null = null;

function getClient(): SupabaseClient {
  if (!client) client = createSupabaseClient();
  return client;
}

// 기존 `import { supabase }` 호출부(11개 파일·25곳)를 그대로 두기 위해 Proxy로 감싼다.
// 속성에 처음 접근하는 순간 getClient()로 실제 클라이언트를 만들어 위임한다.
export const supabase: SupabaseClient = new Proxy({} as SupabaseClient, {
  get(_target, prop) {
    const c = getClient();
    const value = Reflect.get(c, prop);
    return typeof value === 'function' ? value.bind(c) : value;
  },
});

// 세션(로컬 저장소)에서 사용자를 읽는다. getUser()는 호출마다 인증 서버로 네트워크 검증을 보내
// (쓰기 동작마다 왕복 + AUTH 요청 급증) getSession()은 로컬에서 즉시 읽는다. 모든 테이블이
// RLS(user_id = auth.uid())로 보호되고, 실제 쿼리에 실리는 토큰을 서버가 다시 검증하므로
// 로컬 세션의 user.id만 써도 데이터 격리는 그대로 안전하다.
export const requireSupabaseUser = async () => {
  const { data, error } = await supabase.auth.getSession();
  if (error) throw error;
  const user = data.session?.user;
  if (!user) throw new Error('로그인이 필요합니다.');
  return user;
};

// PGRST205(표 없음)·PGRST202(함수 없음)는 DB 마이그레이션 누락이라 사용자에게 원문 대신 안내만 보여준다.
export const formatSupabaseError = (error: { message?: string; code?: string } | null) => {
  if (error?.code === 'PGRST205' || error?.code === 'PGRST202') {
    console.error('Supabase 스키마 누락:', error.code, error.message);
    return '학습 기록을 처리하지 못했어요. 잠시 후 다시 시도해주세요.';
  }
  return error?.message || 'Supabase 요청 실패';
};

export const getSupabaseAuthHeader = async (): Promise<Record<string, string>> => {
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  return token ? { Authorization: `Bearer ${token}` } : {};
};

// Storage는 폴더 개념이 없어 prefix 아래를 재귀로 훑어야 실제 파일 경로가 나온다.
// (metadata가 있으면 파일, 없으면 하위 폴더)
// list()는 한 번에 최대 limit개만 돌려주므로(기본 100) 다 받을 때까지 offset을 넘긴다.
const STORAGE_LIST_PAGE = 1000;

const listStorageFilePaths = async (bucket: string, prefix: string): Promise<string[]> => {
  const items = [];
  for (let offset = 0; ; offset += STORAGE_LIST_PAGE) {
    const { data, error } = await supabase.storage
      .from(bucket)
      .list(prefix, { limit: STORAGE_LIST_PAGE, offset });

    if (error) throw new Error(formatSupabaseError(error));
    items.push(...(data || []));
    if (!data || data.length < STORAGE_LIST_PAGE) break;
  }

  const paths: string[] = [];
  for (const item of items) {
    const itemPath = `${prefix}/${item.name}`;
    if (item.metadata) {
      paths.push(itemPath);
      continue;
    }

    paths.push(...await listStorageFilePaths(bucket, itemPath));
  }

  return paths;
};

// prefix(예: `${userId}` 또는 `${userId}/${courseId}`) 아래 원본 파일을 모두 지운다.
// DB row를 cascade로 지우면 파일을 가리킬 경로가 사라지므로, 그 전후로 반드시 함께 호출한다.
export const deleteStoragePrefix = async (bucket: string, prefix: string): Promise<void> => {
  const paths = await listStorageFilePaths(bucket, prefix);
  if (paths.length === 0) return;

  const { error } = await supabase.storage
    .from(bucket)
    .remove(paths);

  if (error) throw new Error(formatSupabaseError(error));
};
