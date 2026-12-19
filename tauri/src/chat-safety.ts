// Check the same credential shapes before routing chat, saving skills or reusing history.
const sensitive =
  /(?:https?:\/\/[^\s]*[?&](?:token|access[_-]token|key|api[_-]key|signature|x-amz-signature)=|(?:password|access[_ -]?token|api[_ -]?key|비밀번호|인증\s*토큰|개인키)\s*[:=]\s*\S+|\bBearer\s+\S+|\beyJ[\w-]{5,}\.[\w-]+\.[\w-]+|(?:sk-ant-|sb_secret_|github_pat_|gh[pousr]_)[\w-]{8,}|-----BEGIN [\w ]*PRIVATE KEY-----)/iu;
export function hasCredential(value: string) {
  return sensitive.test(value.normalize("NFKC"));
}
