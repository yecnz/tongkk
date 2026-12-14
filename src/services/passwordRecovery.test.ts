import type { Session } from '@supabase/supabase-js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const auth = vi.hoisted(() => ({ getClaims: vi.fn() }));
vi.mock('./supabase', () => ({ supabase: { auth } }));
import { PASSWORD_RECOVERY_MAX_AGE_SECONDS, verifyPasswordRecovery } from './passwordRecovery';

const now = 1_800_000_000;
const session = {
  access_token: 'signed-recovery-token',
  user: { id: 'user-1' },
} as Session;

function claims(overrides: Record<string, unknown> = {}) {
  return {
    sub: session.user.id,
    role: 'authenticated',
    session_id: 'recovery-session-1',
    exp: now + 1800,
    amr: [{ method: 'recovery', timestamp: now - 120 }],
    ...overrides,
  };
}

function mockClaims(overrides: Record<string, unknown> = {}) {
  auth.getClaims.mockResolvedValue({ data: { claims: claims(overrides) }, error: null });
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers();
  vi.setSystemTime(now * 1000);
  mockClaims();
});

afterEach(() => { vi.useRealTimers(); });

describe('verified password recovery grants', () => {
  it('verifies the access token and accepts a recent recovery session until token expiry', async () => {
    expect(await verifyPasswordRecovery(session)).toEqual({
      sessionId: 'recovery-session-1', expiresAt: now + 1800,
    });
    expect(auth.getClaims).toHaveBeenCalledExactlyOnceWith(session.access_token);
  });

  it('limits the grant to the recovery age even when the access token lasts longer', async () => {
    mockClaims({ exp: now + 7200 });
    expect(await verifyPasswordRecovery(session)).toEqual({
      sessionId: 'recovery-session-1',
      expiresAt: now - 120 + PASSWORD_RECOVERY_MAX_AGE_SECONDS,
    });
  });

  it('does not request claims without a session', async () => {
    expect(await verifyPasswordRecovery(null)).toBeNull();
    expect(auth.getClaims).not.toHaveBeenCalled();
  });

  it.each(['password', 'otp', 'recovery_code', 'mfa/recovery_code', 'recovery_extra'])(
    'rejects %s as proof of an email recovery link', async method => {
      mockClaims({ amr: [{ method, timestamp: now - 10 }] });
      expect(await verifyPasswordRecovery(session)).toBeNull();
    });

  it.each([
    { name: 'expired recovery', timestamp: now - PASSWORD_RECOVERY_MAX_AGE_SECONDS - 1 },
    { name: 'exact maximum age', timestamp: now - PASSWORD_RECOVERY_MAX_AGE_SECONDS },
    { name: 'future timestamp beyond clock tolerance', timestamp: now + 61 },
    { name: 'string timestamp', timestamp: String(now - 10) },
    { name: 'absent timestamp', timestamp: undefined },
    { name: 'infinite timestamp', timestamp: Infinity },
    { name: 'NaN timestamp', timestamp: NaN },
  ])('rejects $name', async ({ timestamp }) => {
    mockClaims({ amr: [{ method: 'recovery', timestamp }] });
    expect(await verifyPasswordRecovery(session)).toBeNull();
  });

  it('allows at most sixty seconds of clock skew', async () => {
    mockClaims({ amr: [{ method: 'recovery', timestamp: now + 60 }] });
    expect(await verifyPasswordRecovery(session)).not.toBeNull();
  });

  it.each([undefined, null, 'recovery', [], ['recovery'], [null], [42]])(
    'rejects missing or malformed authentication methods (%j)', async amr => {
      mockClaims({ amr });
      expect(await verifyPasswordRecovery(session)).toBeNull();
    });

  it('does not let token refresh renew an expired email recovery grant', async () => {
    mockClaims({
      exp: now + 3600,
      amr: [
        { method: 'recovery', timestamp: now - PASSWORD_RECOVERY_MAX_AGE_SECONDS - 30 },
        { method: 'token_refresh', timestamp: now - 1 },
      ],
    });
    expect(await verifyPasswordRecovery({ ...session, access_token: 'refreshed-token' })).toBeNull();
    expect(auth.getClaims).toHaveBeenCalledWith('refreshed-token');
  });

  it('uses a valid recent recovery entry among unrelated or invalid methods', async () => {
    mockClaims({
      exp: now + 7200,
      amr: [
        { method: 'password', timestamp: now },
        { method: 'recovery', timestamp: now + 61 },
        { method: 'recovery', timestamp: now - 600 },
        { method: 'recovery', timestamp: now - 120 },
      ],
    });
    expect(await verifyPasswordRecovery(session)).toEqual({
      sessionId: 'recovery-session-1',
      expiresAt: now - 120 + PASSWORD_RECOVERY_MAX_AGE_SECONDS,
    });
  });

  it('rejects failed signature verification even when claim data is returned', async () => {
    auth.getClaims.mockResolvedValue({ data: { claims: claims() }, error: { code: 'bad_jwt' } });
    expect(await verifyPasswordRecovery(session)).toBeNull();
  });

  it('rejects an empty claims response', async () => {
    auth.getClaims.mockResolvedValue({ data: null, error: null });
    expect(await verifyPasswordRecovery(session)).toBeNull();
  });

  it.each([
    { name: 'different user', patch: { sub: 'another-user' } },
    { name: 'missing user', patch: { sub: undefined } },
    { name: 'anonymous role', patch: { role: 'anon' } },
    { name: 'missing session id', patch: { session_id: undefined } },
    { name: 'empty session id', patch: { session_id: '' } },
    { name: 'numeric session id', patch: { session_id: 42 } },
    { name: 'expired token', patch: { exp: now - 1 } },
    { name: 'token expiring now', patch: { exp: now } },
    { name: 'missing token expiry', patch: { exp: undefined } },
    { name: 'string token expiry', patch: { exp: String(now + 1800) } },
  ])('rejects $name', async ({ patch }) => {
    mockClaims(patch);
    expect(await verifyPasswordRecovery(session)).toBeNull();
  });
});
