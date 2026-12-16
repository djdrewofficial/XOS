/** Minimal next/navigation shim for node --test (permanentRedirect / redirect). */

export function permanentRedirect(url) {
  const err = new Error(`NEXT_REDIRECT:${url}`);
  err.digest = `NEXT_REDIRECT;replace;${url};308`;
  err.statusCode = 308;
  err.url = url;
  throw err;
}

export function redirect(url) {
  const err = new Error(`NEXT_REDIRECT:${url}`);
  err.digest = `NEXT_REDIRECT;replace;${url};307`;
  err.statusCode = 307;
  err.url = url;
  throw err;
}

export function notFound() {
  const err = new Error("NEXT_NOT_FOUND");
  err.digest = "NEXT_NOT_FOUND";
  throw err;
}

export function useRouter() {
  return { push() {}, replace() {}, back() {}, prefetch() {} };
}

export function usePathname() {
  return "/";
}

export function useSearchParams() {
  return new URLSearchParams();
}
