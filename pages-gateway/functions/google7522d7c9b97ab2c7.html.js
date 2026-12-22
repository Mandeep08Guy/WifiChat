export function onRequest() {
  return new Response("google-site-verification: google7522d7c9b97ab2c7.html", {
    status: 200,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-cache",
    },
  });
}
