export function onRequest() {
  return new Response("google-site-verification: googlea195a4fbbb89e2ae.html", {
    status: 200,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-cache",
    },
  });
}
