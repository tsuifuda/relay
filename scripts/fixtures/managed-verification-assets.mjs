import { selectUiLanguage } from "../../src/ui-locales.mjs";

// Call only in the verification Worker after checking the Access identity.
export async function managedVerificationAsset(request, assets) {
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  const isPage = url.pathname === "/verify";
  if (!isPage && url.pathname !== "/verify-read.js") return;

  const language = isPage ? selectUiLanguage(request.headers.get("Accept-Language")) : null;
  if (language) url.pathname = language === "ja" ? "/verify-ja.html" : "/verify.html";
  url.search = "";
  const asset = await assets.fetch(new Request(url));
  if (!asset.ok) return new Response(null, { status: 404, headers: { "Cache-Control": "no-store" } });
  return new Response(asset.body, { headers: {
    "Content-Type": isPage ? "text/html; charset=utf-8" : "text/javascript; charset=utf-8",
    ...(language ? { "Content-Language": language, "Vary": "Accept-Language" } : {}),
    "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer",
    "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  } });
}
