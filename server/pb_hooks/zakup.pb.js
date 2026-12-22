/// <reference path="../pb_data/types.d.ts" />

// Маршруты связи с Zakup.KG. Логика — в zakup.js. Подключать аккаунт и отправлять заказы может только владелец,
// принимать товар — любой сотрудник.

routerAdd("POST", "/api/sklad/zakup/register", (e) => {
  const zakup = require(`${__hooks}/zakup.js`);
  return e.json(200, { phone: zakup.register(e.app, e.requestInfo().body) });
});

// Для экрана регистрации: есть ли вход через Zakup.KG.
routerAdd("GET", "/api/sklad/info", (e) => e.json(200, { zakup: !!$os.getenv("ZAKUP_URL") }));

routerAdd("GET", "/api/sklad/zakup", (e) => {
  const zakup = require(`${__hooks}/zakup.js`);
  return e.json(200, zakup.status(e.app, e.auth.getString("org")));
}, $apis.requireAuth("users"));

routerAdd("POST", "/api/sklad/zakup/connect", (e) => {
  const zakup = require(`${__hooks}/zakup.js`);
  if (e.auth.getString("role") !== "owner") throw new ForbiddenError("Подключить Zakup.KG может только владелец.");
  zakup.connect(e.app, e.auth, e.requestInfo().body);
  return e.json(200, { ok: true });
}, $apis.requireAuth("users"));

routerAdd("DELETE", "/api/sklad/zakup", (e) => {
  const zakup = require(`${__hooks}/zakup.js`);
  if (e.auth.getString("role") !== "owner") throw new ForbiddenError("Отключить Zakup.KG может только владелец.");
  zakup.disconnect(e.app, e.auth.getString("org"));
  return e.json(200, { ok: true });
}, $apis.requireAuth("users"));

routerAdd("GET", "/api/sklad/zakup/orders", (e) => {
  const zakup = require(`${__hooks}/zakup.js`);
  return e.json(200, zakup.orders(e.app, e.auth.getString("org")));
}, $apis.requireAuth("users"));

routerAdd("GET", "/api/sklad/zakup/orders/{id}", (e) => {
  const zakup = require(`${__hooks}/zakup.js`);
  return e.json(200, zakup.order(e.app, e.auth.getString("org"), e.request.pathValue("id")));
}, $apis.requireAuth("users"));

routerAdd("POST", "/api/sklad/zakup/orders/{id}/accept", (e) => {
  const zakup = require(`${__hooks}/zakup.js`);
  return e.json(200, { id: zakup.accept(e.app, e.auth, e.request.pathValue("id"), e.requestInfo().body) });
}, $apis.requireAuth("users"));

routerAdd("POST", "/api/sklad/zakup/orders/{id}/skip", (e) => {
  const zakup = require(`${__hooks}/zakup.js`);
  zakup.skip(e.app, e.auth.getString("org"), e.request.pathValue("id"), e.requestInfo().body.skip === true);
  return e.json(200, { ok: true });
}, $apis.requireAuth("users"));

routerAdd("POST", "/api/sklad/zakup/offers", (e) => {
  const zakup = require(`${__hooks}/zakup.js`);
  return e.json(200, zakup.offers(e.app, e.auth.getString("org"), e.requestInfo().body.products));
}, $apis.requireAuth("users"));

routerAdd("POST", "/api/sklad/zakup/orders", (e) => {
  const zakup = require(`${__hooks}/zakup.js`);
  if (e.auth.getString("role") !== "owner") throw new ForbiddenError("Отправить заказ может только владелец.");
  return e.json(200, zakup.place(e.app, e.auth.getString("org"), e.requestInfo().body));
}, $apis.requireAuth("users"));

cronAdd("zakup_refresh", "17 * * * *", () => {
  require(`${__hooks}/zakup.js`).refreshOld($app);
});
