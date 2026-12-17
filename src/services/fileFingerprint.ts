// File과 Blob은 불변이다. 중복 검사와 분석 작업 재개에 같은 해시를 사용한다.
const fingerprints = new WeakMap<Blob, string>();

export async function fileFingerprint(file: Blob): Promise<string> {
  const cached = fingerprints.get(file);
  if (cached) return cached;
  const hash = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
  const digest = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
  fingerprints.set(file, digest);
  return digest;
}
