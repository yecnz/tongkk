# 가입·로그인·비밀번호 변경 흐름

이메일은 로그인 ID로 사용합니다. 회원가입과 일반 로그인에는 이메일 인증을 요구하지 않습니다. 앱의 비밀번호 변경과 비밀번호 찾기는 이메일 링크로 본인을 확인한 뒤 새 비밀번호를 설정합니다.

| 작업 | 사용자가 거치는 순서 |
| --- | --- |
| 회원가입 | 이메일·비밀번호·비밀번호 확인 입력 → 가입 → 즉시 로그인. 가입 확인 메일은 보내지 않음 |
| 로그인 | 이메일·비밀번호 입력 → 서버에서 확인 → 로그인. 기본 5회 비밀번호 실패 시 15분 잠금 |
| 마이페이지 비밀번호 변경 | 가입된 이메일로 변경 메일 요청 → 요청했던 브라우저에서 메일 링크 열기 → 새 비밀번호·확인 입력 → 변경 후 로그아웃 → 새 비밀번호로 로그인 |
| 비밀번호 찾기 | 로그인 화면에서 이메일 입력 → 복구 메일 요청 → 요청했던 브라우저에서 메일 링크 열기 → 새 비밀번호 설정 → 새 비밀번호로 로그인 |
| 만료되거나 잘못된 링크 | 변경 폼 사용 불가 → 새 메일 요청. 인증된 복구 세션도 메일 인증 후 1시간이 지나면 다시 인증 |
| 로그아웃 | 로그인 세션과 사용자별 메모리 캐시 정리 → 보호된 기능 이용 시 다시 로그인 |
| 로그인 이메일 변경 | 새 이메일로 변경 요청 → 확인 메일의 안내에 따라 링크 인증 → 이메일 변경 반영. 요청 직후에는 아직 변경 완료가 아니며 사용자 UUID와 자료는 유지 |

메일 발송 요청만으로 비밀번호는 바뀌지 않습니다. 일반 로그인 세션으로 `/auth/reset-password` 주소를 직접 열어도 변경 폼을 사용할 수 없습니다.

복구에는 **PKCE 방식**을 사용합니다. 메일을 요청할 때 브라우저에 저장한 검증 값이 필요하므로 링크는 같은 브라우저·프로필에서 열어야 합니다. 다른 기기, 다른 브라우저, 이메일 앱의 별도 내장 브라우저에서 열거나 브라우저 저장소를 지웠다면 사용할 브라우저에서 메일을 다시 요청합니다. 예전에 implicit 방식으로 발급된 링크도 새 메일을 요청해야 합니다. 기존 `/auth`·`/` 복귀 주소의 PKCE 링크는 복구 화면으로 이동할 수 있습니다.

## 복구 세션 확인과 적용 범위

앱은 `getClaims()`로 검증한 JWT에 `amr.method = recovery`와 최근 1시간 이내의 인증 시각이 있는지 확인합니다. 현재 사용자·세션과 일치하는지도 확인하며, 저장 직전에 다시 검사합니다. URL 경로나 `type=recovery` 문자열, `PASSWORD_RECOVERY` 이벤트만으로 변경을 허용하지 않습니다. 페이지를 새로고침하거나 토큰이 갱신돼도 최초 복구 인증 시각을 기준으로 판단합니다. 변경 성공 후에는 복구 세션을 로그아웃하고 로그인 화면으로 돌아갑니다. [JWT 인증 방법](https://supabase.com/docs/guides/auth/jwt-fields), [JWT 검증 API](https://supabase.com/docs/reference/javascript/auth-getclaims).

현재 Supabase의 implicit 링크와 `verifyOtp()` 결과는 여러 인증 종류를 `otp` AMR로 표시할 수 있습니다. 이 앱은 일반 OTP 세션을 복구 세션으로 간주하지 않으며, PKCE 코드 교환에서 확인된 `recovery` AMR을 사용합니다. 따라서 오래된 링크에 `type=recovery`만 붙여 사용하는 것은 허용하지 않습니다. [Supabase 링크 검증 구현](https://github.com/supabase/auth/blob/master/internal/api/verify.go), [PKCE 코드 교환 구현](https://github.com/supabase/auth/blob/master/internal/api/token.go).

**위 제한은 앱에서 제공하는 비밀번호 변경 흐름에 적용됩니다.** Supabase의 `Secure password change`는 생성된 지 24시간 이내인 세션에는 메일 재인증을 요구하지 않습니다. 현재 비밀번호 요구도 복구 세션에는 예외가 있습니다. 따라서 사용자가 앱을 거치지 않고 최근 일반 세션과 현재 비밀번호로 Supabase Auth API를 직접 호출하는 것까지 이메일 필수로 차단하지는 못합니다. 모든 직접 API 호출에도 이메일 인증을 강제하려면 해당 공개 변경 경로까지 통제하는 별도 인증 서버 정책이 필요합니다. [Supabase 비밀번호 보안](https://supabase.com/docs/guides/auth/password-security).

이메일 주소 변경도 별도 정책입니다. 일반 계정은 가입 자동 확인이 켜져 있어도 이메일 변경 요청 후 확인 메일을 거칩니다. 다만 현재 Supabase 구현은 `mailer_autoconfirm=true`일 때 기존 주소와 새 주소의 **두 링크 모두**를 기다리는 분기를 생략하므로, `Secure email change`만으로 항상 기존 메일함의 확인까지 강제한다고 보장하지 않습니다. 이메일 변경 후 비밀번호 복구 메일은 변경된 계정 주소로 전송됩니다. [이메일 변경 요청 처리](https://github.com/supabase/auth/blob/master/internal/api/user.go), [이메일 변경 확인 처리](https://github.com/supabase/auth/blob/master/internal/api/verify.go).

## 호스팅 Supabase 설정

웹 코드와 **같은 Supabase 프로젝트**에 아래 설정을 적용합니다. 프론트 배포나 DB 스키마 마이그레이션만으로 Auth 설정이 바뀌지는 않습니다.

| 대시보드 설정 | 값 | Management API 필드 |
| --- | --- | --- |
| 이메일 로그인 제공자 | 켜기 | `external_email_enabled: true` |
| 새 사용자 가입 허용 | 켜기 | `disable_signup: false` |
| Confirm email | 끄기 | `mailer_autoconfirm: true` |
| 미확인 이메일 로그인 모드 | 끄기 | `mailer_allow_unverified_email_sign_ins: false` |
| Secure password change / Require reauthentication when changing password | 켜기 | `security_update_password_require_reauthentication: true` |
| Require current password when changing password | 켜기 | `security_update_password_require_current_password: true` |

**Authentication → Sign In / Providers → Email**의 이메일·비밀번호 설정에서 변경할 수 있습니다. 현재 비밀번호 요구와 재인증 옵션은 일반 세션의 직접 변경을 추가로 보호합니다. 앱은 이 예외를 이용한 현재 비밀번호 변경 화면을 제공하지 않고 메일 복구 세션을 사용합니다. `mailer_autoconfirm`과 `mailer_allow_unverified_email_sign_ins`는 함께 켤 수 없는 별도 모드입니다.

설정의 의미와 API 필드는 [Supabase 일반 인증 설정](https://supabase.com/docs/guides/auth/general-configuration), [비밀번호 보안](https://supabase.com/docs/guides/auth/password-security), [Auth 설정 변경 API](https://supabase.com/docs/reference/api/v1-update-auth-service-config)를 기준으로 합니다.

## 설정 확인·적용 스크립트

Node.js 20.19 이상에서 저장소 루트를 기준으로 실행합니다. 프로젝트 reference는 대시보드 URL `/project/<reference>`의 20자리 값입니다. `SUPABASE_ACCESS_TOKEN`은 **Management API 접근 토큰**으로, 브라우저용 anon 키나 프로젝트 secret/service-role 키와 다릅니다. 확인에는 Auth 설정 읽기 권한, 적용에는 설정 쓰기 권한이 필요합니다. 토큰은 로컬 셸·CI 비밀 저장소에서 환경변수로 제공하고 `VITE_` 변수나 저장소에 넣지 않습니다.

환경변수 `SUPABASE_PROJECT_REF`와 `SUPABASE_ACCESS_TOKEN`을 준비한 뒤 실행합니다.

```sh
node scripts/configure-auth-policy.mjs --check
node scripts/configure-auth-policy.mjs --apply
node scripts/configure-auth-policy.mjs --check
```

`--check`는 조회만 하며, 설정이 다르면 종료 코드 1을 반환합니다. 출력된 프로젝트와 변경값을 확인한 뒤 `--apply`를 실행합니다. `--apply`는 위 표의 값 중 다른 것만 PATCH하고 다시 GET하여 검증합니다. 설정이 이미 맞으면 쓰기 요청을 보내지 않습니다. 요구 필드가 없는 API 응답은 적용 전에 중단합니다. 네트워크 실패나 적용 후 불일치가 발생하면 `--check`로 실제 상태를 다시 확인합니다.

출력에는 프로젝트 reference와 해당 불리언 설정만 포함합니다. SMTP·JWT·접근 토큰이나 전체 설정 응답은 출력하지 않습니다. 비밀번호 길이·복잡도, CAPTCHA, 로그인 제한, SMTP, 이메일 변경 확인, 알림 메일 설정은 수정하지 않습니다. 기존 비밀번호 정책이 프론트의 최소 8자보다 강하면 Supabase 정책이 우선합니다.

스크립트 검증은 네트워크 없이 실행할 수 있습니다.

```sh
node --test scripts/test-configure-auth-policy.mjs
```

## 이미 가입했지만 이메일 미인증 상태인 계정

Confirm email을 끄는 설정은 새 가입 시 자동 확인을 적용합니다. **기존 미인증 계정이 모두 로그인 가능해진다고 가정하지 않습니다.** Supabase 비밀번호 로그인은 미확인 계정을 `email_not_confirmed`로 거부할 수 있습니다. 로그인 실패 보호는 유지하며, 재가입으로 기존 계정의 비밀번호를 덮어쓰거나 모든 `auth.users` 행을 일괄 확인하지 않습니다.

이전 계정의 전환이 필요하면 운영자가 계정별로 처리합니다.

1. 사용자가 기존 이메일과 비밀번호로 `/auth/login`에 요청하도록 합니다. 운영자는 신뢰할 수 있는 서버 응답에서 `email_not_confirmed`를 확인합니다. 사용자가 제공한 스크린샷이나 오류 문자열만으로 확인하지 않습니다. Supabase는 비밀번호 검증 후 이 오류를 반환합니다. `invalid_credentials`, 잠금, 네트워크 오류는 비밀번호 소유 증거가 아닙니다.
2. Supabase **Authentication → Users**에서 해당 이메일의 **기존 UUID**와 이메일 로그인 identity를 확인합니다. 삭제·정지된 계정은 이 절차의 대상이 아닙니다. 현재 비밀번호를 운영자에게 전달하거나 로그에 남길 필요는 없습니다.
3. 확인한 UUID 하나에 한해 서버 전용 관리자 클라이언트의 `auth.admin.updateUserById(userId, { email_confirm: true })`를 실행합니다. 이메일·비밀번호·사용자 메타데이터를 함께 변경하지 않습니다. 아래 예시는 운영자의 계정 확인을 마친 뒤 서버 전용 환경에서만 사용합니다.

```js
import { createClient } from '@supabase/supabase-js';

// 서버의 비밀 저장소에서 주입. PENDING_USER_ID는 위에서 확인한 기존 UUID.
const { SUPABASE_URL, SUPABASE_SECRET_KEY, PENDING_USER_ID, PENDING_USER_EMAIL } = process.env;
if (!SUPABASE_URL || !SUPABASE_SECRET_KEY || !PENDING_USER_ID || !PENDING_USER_EMAIL) {
  throw new Error('대상 프로젝트·사용자·서버 키가 필요합니다.');
}
const admin = createClient(SUPABASE_URL, SUPABASE_SECRET_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});
const { data, error } = await admin.auth.admin.getUserById(PENDING_USER_ID);
const user = data?.user;
if (error || !user || user.email?.toLowerCase() !== PENDING_USER_EMAIL.toLowerCase()
  || user.email_confirmed_at || !user.identities?.some(identity => identity.provider === 'email')
  || (user.banned_until && Date.parse(user.banned_until) > Date.now())) {
  throw new Error('대상 계정을 다시 확인하세요. 변경하지 않았습니다.');
}
const { error: updateError } = await admin.auth.admin.updateUserById(user.id, { email_confirm: true });
if (updateError) throw new Error('계정 확인 처리를 완료하지 못했습니다.');
```

4. 사용자가 기존 비밀번호로 다시 로그인하여 같은 UUID의 자료가 보존되는지 확인합니다. 로그인이 안 된다는 이유로 새 계정을 만들거나 비밀번호를 임의 변경하지 않습니다.

근거: [Supabase 비밀번호 로그인 구현](https://github.com/supabase/auth/blob/master/internal/api/token.go), [서버 전용 사용자 관리 API](https://supabase.com/docs/reference/javascript/auth-admin-updateuserbyid). 이 절차는 운영자가 확인한 계정에만 적용하며 설정 스크립트가 자동으로 실행하지 않습니다.

## 메일 발송·배포 확인

가입 확인 메일을 꺼도 비밀번호 변경 메일에는 SMTP와 **Authentication → URL Configuration**의 Site URL·Redirect URLs 설정이 필요합니다. 운영 프론트 주소의 `/auth/reset-password`와 기존 `/auth` 복귀 주소를 허용합니다. 개발 주소도 실제 사용하는 호스트·포트별로 등록합니다. 운영에서는 일반 사용자에게 메일을 보낼 수 있도록 Custom SMTP를 설정합니다. [Supabase SMTP 안내](https://supabase.com/docs/guides/auth/auth-smtp).

배포 후 별도의 테스트 계정으로 새 가입 → 즉시 로그인 → 로그아웃·재로그인 → 마이페이지에서 메일 요청 → 같은 브라우저에서 링크 인증 → 비밀번호 변경 → 로그아웃 → 새 비밀번호로 로그인을 확인합니다. 비밀번호 찾기에서도 같은 복구 흐름을 확인합니다. 일반 세션의 주소 직접 진입, 잘못된 링크, 다른 브라우저에서 연 링크, 이전 implicit 링크, 인증 후 1시간이 지난 복구 세션은 변경이 차단되어야 합니다. 변경 후에는 이전 비밀번호가 로그인에 실패하는지, 기존 자료와 로그인 실패 제한이 유지되는지도 확인합니다. 메일 도착·토큰 발급·운영 Auth 설정은 실제 Supabase 프로젝트에서 검증해야 합니다.

로컬 Supabase CLI를 따로 초기화해 쓰는 경우에는 생성된 `supabase/config.toml`의 기존 `[auth.email]` 절에 아래 값을 병합하고 로컬 스택을 재시작합니다. 이 예시는 호스팅 프로젝트를 변경하지 않으며 완전한 CLI 설정 파일도 아닙니다.

```toml
[auth.email]
enable_signup = true
enable_confirmations = false
secure_password_change = true
require_current_password = true
```

로컬 설정 필드는 [Supabase CLI 설정 문서](https://supabase.com/docs/guides/local-development/cli/config)를 참고하세요.
