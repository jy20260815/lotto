// 앱 설치(PWA)용 최소 서비스 워커. 일부러 캐시하지 않는다:
// 당첨 번호는 서버에서 받아야 하고, 캐시하면 업데이트 뒤 옛 화면이 남을 수 있다.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", event => event.waitUntil(self.clients.claim()));
self.addEventListener("fetch", event => {
  // 글꼴·꽃가루 같은 외부 CDN 요청은 브라우저가 직접 처리하게 둔다
  if (new URL(event.request.url).origin !== self.location.origin) return;
  event.respondWith(fetch(event.request));
});
