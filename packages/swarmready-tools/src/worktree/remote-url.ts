// Check raw input before path normalization and before formatting diagnostics.
// A password in any URL, and any HTTP(S) or FTP(S) userinfo (a token can be the
// user name), can carry a secret. An SSH user name cannot.
export function hasUserinfo(value: string): boolean {
  return (
    /:\/\/[^/?#@]*:[^/?#]*@/u.test(value) ||
    /(?:^|[^a-z0-9+.-])(?:https?|ftps?):\/\/[^/?#]*@/iu.test(value)
  );
}
