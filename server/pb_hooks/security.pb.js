/// <reference path="../pb_data/types.d.ts" />

// Панель разработчика PocketBase (/_/) не открывается из интернета через Tailscale Funnel: такие запросы помечены
// заголовком Tailscale-Funnel-Request. С самого сервера и с ваших устройств в сети Tailscale она открывается.
// Отключить (не советуем): переменная окружения SKLAD_PUBLIC_DASHBOARD=1.
routerUse((e) => {
  const path = e.request.url.path;
  const dashboard = path === "/_" || path.startsWith("/_/") || path.startsWith("/api/collections/_superusers/");
  if (dashboard && e.request.header.get("Tailscale-Funnel-Request") && $os.getenv("SKLAD_PUBLIC_DASHBOARD") !== "1") {
    throw new NotFoundError();
  }
  return e.next();
});

// Сайт: после обновления программы браузер сразу берёт новую версию, а не сохранённую старую.
routerUse((e) => {
  const path = e.request.url.path;
  if (!path.startsWith("/api/") && path !== "/_" && !path.startsWith("/_/")) {
    e.response.header().set("Cache-Control", "no-cache");
  }
  return e.next();
});

// Сжатие ответов: списки и сайт быстрее доходят через мобильный интернет.
routerUse((e) => {
  const path = e.request.url.path;
  if (path.startsWith("/api/realtime") || path.startsWith("/api/files/") || path === "/_" || path.startsWith("/_/")) return e.next();
  return $apis.gzip().func(e);
});
