import type { Session } from '@supabase/supabase-js';
import { supabase } from './supabase';

export const PASSWORD_RECOVERY_MAX_AGE_SECONDS = 60 * 60;

export type PasswordRecoveryGrant = {
  sessionId: string;
  expiresAt: number;
};

// URL의 type이나 경로가 아닌 서명 검증된 인증 방법을 확인한다.
// 앱의 복구 화면용 가드이며 Supabase 공개 API의 정책을 대체하지 않는다.
export async function verifyPasswordRecovery(session: Session | null): Promise<PasswordRecoveryGrant | null> {
  if (!session) return null;
  const { data, error } = await supabase.auth.getClaims(session.access_token);
  if (error || !data) return null;
  const claims = data.claims;
  const now = Math.floor(Date.now() / 1000);
  if (claims.sub !== session.user.id || claims.role !== 'authenticated'
    || typeof claims.session_id !== 'string' || !claims.session_id
    || !Number.isFinite(claims.exp) || claims.exp <= now || !Array.isArray(claims.amr)) return null;
  const recoveryTimes = claims.amr.flatMap(entry =>
    typeof entry === 'object' && entry !== null && entry.method === 'recovery'
      && typeof entry.timestamp === 'number' && Number.isFinite(entry.timestamp)
      && entry.timestamp <= now + 60 && entry.timestamp > now - PASSWORD_RECOVERY_MAX_AGE_SECONDS
      ? [entry.timestamp] : []);
  if (!recoveryTimes.length) return null;
  return {
    sessionId: claims.session_id,
    expiresAt: Math.min(claims.exp, Math.max(...recoveryTimes) + PASSWORD_RECOVERY_MAX_AGE_SECONDS),
  };
}
