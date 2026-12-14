import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { Session, User } from "@supabase/supabase-js";
import { invalidateCoursesCache } from "./services/courses";
import { invalidateMaterialsCache } from "./services/materials";
import { invalidateQuizSetsCache } from "./services/quizSets";
import { invalidateSummariesCache } from "./services/summaries";
import { supabase } from "./services/supabase";
import { BACKEND_URL } from "./services/backend";
import { clearLearningDrafts } from "./services/learningSessions";
import { AuthActionError, authErrorMessage, authResponseError, cleanAuthCallbackUrl, readAuthCallback } from "./services/authFlow";
import { sendAuthEmail } from "./services/authEmails";
import { syncMaterialFileCacheUser } from "./services/materialFileCache";
import { syncDocumentPreviewUser } from "./services/documentPreviewCache";
import { syncPrivateSessionUser } from "./services/privateSession";
import { verifyPasswordRecovery, type PasswordRecoveryGrant } from "./services/passwordRecovery";

type AuthContextValue = {
  user: User | null;
  session: Session | null;
  loading: boolean;
  signIn: (email: string, password: string) => Promise<void>;
  signUp: (email: string, password: string) => Promise<void>;
  signOut: (options?: { scope: "local" }) => Promise<void>;
  resetPassword: (email: string) => Promise<void>;
  updatePassword: (newPassword: string) => Promise<{ signedOut: boolean }>;
  updateEmail: (newEmail: string) => Promise<void>;
  // 비밀번호 재설정 메일 링크로 진입한 상태(새 비밀번호 입력 단계). true면 자동 로그인 대신 재설정 폼을 띄운다.
  recoveryMode: boolean;
  authCallbackError: string | null;
  endRecovery: () => Promise<void>;
};

const AuthContext = createContext<AuthContextValue | null>(null);

async function signOutLocally(): Promise<void> {
  let resolveSignedOut!: () => void;
  const signedOut = new Promise<void>(resolve => { resolveSignedOut = resolve; });
  const { data: { subscription } } = supabase.auth.onAuthStateChange(event => {
    if (event === "SIGNED_OUT") resolveSignedOut();
  });
  try {
    // 로컬 세션이 지워지면 서버 토큰 폐기를 기다리지 않고 다음 화면을 연다.
    const revocation = supabase.auth.signOut({ scope: "local" }).then(({ error }) => {
      if (error) throw error;
    });
    await Promise.race([signedOut, revocation]);
  } finally {
    subscription.unsubscribe();
  }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [loading, setLoading] = useState(true);
  // SDK가 URL을 소비하기 전에 읽는다. 복구 링크를 일반 로그인으로 오인하지 않는다.
  const [callback] = useState(() => readAuthCallback(window.location.href));
  const [recoveryGrant, setRecoveryGrant] = useState<(PasswordRecoveryGrant & { accessToken: string }) | null>(null);
  const [checkedToken, setCheckedToken] = useState<string | null>(null);
  const [authCallbackError, setAuthCallbackError] = useState<string | null>(callback.error);
  const activeSession = useRef<Session | null>(null);
  const completedRecoverySession = useRef<string | null>(null);
  const recoveryMode = Boolean(session && recoveryGrant?.accessToken === session.access_token && !authCallbackError);
  // 직전 user id. 사용자가 바뀌면(로그아웃 → null 포함) 서비스 메모리 캐시를 전부 비워,
  // stale TTL(30분) 동안 같은 브라우저의 다음 사용자에게 이전 사용자의 과목/자료/요약/퀴즈
  // 목록이 노출되는 것을 막는다. Provider가 다시 마운트되면 첫 확인도 무효화한다.
  const lastUserIdRef = useRef<string | null | undefined>(undefined);

  useEffect(() => {
    let mounted = true;
    let initializing = true;

    const syncCachesWithUser = (nextSession: Session | null) => {
      const nextUserId = nextSession?.user?.id ?? null;
      void syncMaterialFileCacheUser(nextUserId);
      syncDocumentPreviewUser(nextUserId);
      syncPrivateSessionUser(nextUserId);
      if (lastUserIdRef.current !== nextUserId) {
        if (lastUserIdRef.current) clearLearningDrafts(lastUserIdRef.current);
        invalidateCoursesCache();
        invalidateMaterialsCache();
        invalidateSummariesCache();
        invalidateQuizSetsCache();
      }
      lastUserIdRef.current = nextUserId;
    };

    const { data: listener } = supabase.auth.onAuthStateChange((event, nextSession) => {
      if (!mounted) return;
      if (event === "PASSWORD_RECOVERY") {
        setAuthCallbackError(null);
      }
      if (event === "SIGNED_OUT") setRecoveryGrant(null);
      activeSession.current = nextSession;
      syncCachesWithUser(nextSession);
      setSession(nextSession);
      if (!initializing) setLoading(false);
    });

    void (async () => {
      try {
        const { error: callbackError } = await supabase.auth.initialize();
        const { data, error } = await supabase.auth.getSession();
        if (!mounted) return;
        syncCachesWithUser(data.session);
        activeSession.current = data.session;
        setSession(data.session);
        if (callback.error || callbackError) {
          setAuthCallbackError(callback.error || authErrorMessage(callbackError, '인증 링크를 확인할 수 없습니다. 새 메일을 요청해 주세요.'));
          setRecoveryGrant(null);
        } else if (error) {
          setAuthCallbackError(authErrorMessage(error, '로그인 상태를 확인하지 못했습니다. 다시 로그인해 주세요.'));
          setRecoveryGrant(null);
        } else if (callback.isRecovery && !data.session) {
          setAuthCallbackError('재설정 세션이 만료되었습니다. 새 메일을 요청해 주세요.');
          setRecoveryGrant(null);
        }
        if (callback.hasCallback) window.history.replaceState(window.history.state, '',
          cleanAuthCallbackUrl(window.location.href, Boolean(callback.error || callbackError || callback.isRecovery && !data.session)));
      } catch {
        if (mounted) {
          syncCachesWithUser(null);
          activeSession.current = null;
          setSession(null);
          setAuthCallbackError('로그인 상태를 확인하지 못했습니다. 다시 시도해 주세요.');
          setRecoveryGrant(null);
        }
      } finally {
        initializing = false;
        if (mounted) setLoading(false);
      }
    })();

    return () => {
      mounted = false;
      listener.subscription.unsubscribe();
    };
  }, [callback]);

  // Auth SDK의 이벤트 내에서 인증 API를 await하지 않고 별도 effect에서 검증한다.
  useEffect(() => {
    if (!session) return;
    let mounted = true;
    let expiryTimer: number | undefined;
    void (async () => {
      let grant: PasswordRecoveryGrant | null = null;
      try {
        if (!authCallbackError) grant = await verifyPasswordRecovery(session);
        if (grant?.sessionId === completedRecoverySession.current) grant = null;
      } catch { /* 검증할 수 없는 세션에서는 변경 폼을 열지 않는다. */ }
      if (!mounted) return;
      setRecoveryGrant(grant ? { ...grant, accessToken: session.access_token } : null);
      setCheckedToken(session.access_token);
      if (grant) expiryTimer = window.setTimeout(() => setRecoveryGrant(null), Math.max(0, grant.expiresAt * 1000 - Date.now()));
    })();
    return () => { mounted = false; window.clearTimeout(expiryTimer); };
  }, [session, authCallbackError]);

  const value = useMemo<AuthContextValue>(() => ({
    user: session?.user || null,
    session,
    loading: loading || Boolean(session && checkedToken !== session.access_token),
    signIn: async (email, password) => {
      const response = await fetch(`${BACKEND_URL}/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password }),
      });
      if (!response.ok) throw await authResponseError(response);
      const tokens = await response.json().catch(() => null) as { access_token?: string; refresh_token?: string } | null;
      if (!tokens?.access_token || !tokens?.refresh_token) {
        throw new AuthActionError('', 'invalid_auth_response');
      }
      const { error } = await supabase.auth.setSession({
        access_token: tokens.access_token,
        refresh_token: tokens.refresh_token,
      });
      if (error) throw error;
      setAuthCallbackError(null);
      setRecoveryGrant(null);
    },
    signUp: async (email, password) => {
      // Supabase의 Confirm email을 꺼야 가입과 동시에 세션이 발급된다.
      const { data, error } = await supabase.auth.signUp({ email, password });
      if (error) throw error;
      if (!data.session) throw new AuthActionError('', 'email_confirmation_required');
      setAuthCallbackError(null);
      setRecoveryGrant(null);
    },
    signOut: async (options) => {
      if (options?.scope === "local") return signOutLocally();
      const { error } = await supabase.auth.signOut();
      if (error) throw error;
    },
    resetPassword: email => sendAuthEmail('reset', email),
    // 변경 직전에도 복구 인증과 서버 세션을 재검증한다. 일반 로그인으로는 변경하지 않는다.
    updatePassword: async (newPassword) => {
      if (!recoveryMode || !session || !recoveryGrant) throw new AuthActionError('', 'password_recovery_required');
      if (newPassword.length < 8) throw new AuthActionError('', 'weak_password');
      const { data: current, error: sessionError } = await supabase.auth.getSession();
      if (sessionError) throw sessionError;
      const grant = await verifyPasswordRecovery(current.session);
      if (!grant || !current.session || grant.sessionId !== recoveryGrant.sessionId
        || current.session.user.id !== session.user.id) throw new AuthActionError('', 'password_recovery_required');
      const { data: verified, error: userError } = await supabase.auth.getUser(current.session.access_token);
      if (userError) throw userError;
      if (verified.user?.id !== session.user.id || activeSession.current?.access_token !== current.session.access_token) {
        throw new AuthActionError('', 'password_recovery_required');
      }
      const { error } = await supabase.auth.updateUser({ password: newPassword });
      if (error) throw error;
      completedRecoverySession.current = grant.sessionId;
      setRecoveryGrant(null);
      try {
        await signOutLocally();
      } catch {
        // 변경은 이미 완료됐다. 로그아웃 실패를 비밀번호 변경 실패로 안내하지 않는다.
        return { signedOut: false };
      }
      activeSession.current = null;
      setSession(null);
      setAuthCallbackError(null);
      return { signedOut: true };
    },
    // 이메일(=로그인 ID)만 교체한다. user_id(UUID)는 그대로라 과목/자료/요약/퀴즈가 모두 유지된다.
    updateEmail: async (newEmail) => {
      const { error } = await supabase.auth.updateUser({ email: newEmail });
      if (error) throw error;
    },
    recoveryMode,
    authCallbackError,
    endRecovery: async () => {
      // 복구를 취소해 로그인으로 돌아갈 때도 기존 복구 세션을 종료한다.
      if (activeSession.current) await signOutLocally();
      activeSession.current = null;
      setSession(null);
      window.history.replaceState(window.history.state, '', cleanAuthCallbackUrl(window.location.href));
      setRecoveryGrant(null); setAuthCallbackError(null);
    },
  }), [loading, session, checkedToken, recoveryGrant, recoveryMode, authCallbackError]);

  return (
    <AuthContext.Provider value={value}>
      {children}
    </AuthContext.Provider>
  );
}

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error("useAuth must be used inside AuthProvider");
  }
  return context;
};
