export async function onRequest(context) {
  const { request } = context;
  if (
    (request.method !== "GET" && request.method !== "HEAD") ||
    request.headers.get("Upgrade")?.toLowerCase() === "websocket"
  ) {
    return context.next();
  }

  const url = new URL(request.url);
  if (
    (url.hostname === "www.wifzy.in" || url.hostname === "wifzy.pages.dev") &&
    !url.pathname.startsWith("/api/") &&
    !/^\/google[a-z0-9]+\.html$/i.test(url.pathname) &&
    !/\.(js|mjs|css|png|jpg|jpeg|svg|ico|webp|woff2?|webmanifest)$/i.test(url.pathname)
  ) {
    const target = `https://wifzy.in${url.pathname}${url.search}`;
    return Response.redirect(target, 301);
  }

  return context.next();
}
