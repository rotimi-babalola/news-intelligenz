// /ask generates paid briefs. A browser document navigation, a client route
// fetch (RSC) and a headerless client such as curl may spend; a subresource
// load (an <img> or <iframe> from another page) may not.
// shortcut: a scripted top-level navigation still spends; add a generation
// rate limit when the app is hosted beyond loopback.
export function mayGenerateAnswer(headers: {
  get(name: string): string | null;
}): boolean {
  // Next hides its internal `rsc` request header from `headers()` in a page,
  // so a client route fetch is only visible as `sec-fetch-dest: empty`.
  const dest = headers.get("sec-fetch-dest");
  return dest === null || dest === "document" || dest === "empty";
}
