/// <reference path="../pb_data/types.d.ts" />

// Регистрация организации: организация, владелец и первый склад.
routerAdd("POST", "/api/sklad/register", (e) => {
  const lib = require(`${__hooks}/lib.js`);
  const body = e.requestInfo().body;
  const name = String(body.org || "").trim();
  if (!name) lib.fail("Укажите название организации.");
  e.app.runInTransaction((tx) => {
    const org = lib.create(tx, "orgs", { name: name });
    lib.createUser(tx, { name: body.name, phone: body.phone, password: body.password, role: "owner", org: org.id });
    lib.create(tx, "warehouses", { org: org.id, name: "Основной склад" });
  });
  return e.json(200, { ok: true });
});

// Добавить сотрудника (только владелец).
routerAdd("POST", "/api/sklad/staff", (e) => {
  const lib = require(`${__hooks}/lib.js`);
  if (e.auth.getString("role") !== "owner") throw new ForbiddenError("Только для владельца.");
  const body = e.requestInfo().body;
  lib.createUser(e.app, {
    name: body.name, phone: body.phone, password: body.password, role: "staff", org: e.auth.getString("org"),
  });
  return e.json(200, { ok: true });
}, $apis.requireAuth("users"));

// Сохранить черновик; с post = true сразу провести (всё или ничего).
routerAdd("POST", "/api/sklad/documents", (e) => {
  const lib = require(`${__hooks}/lib.js`);
  const body = e.requestInfo().body;
  let id = "";
  e.app.runInTransaction((tx) => {
    const same = lib.sameDocument(tx, e.auth.getString("org"), body);
    if (same) { id = same.id; return; }
    id = lib.saveDocument(tx, e.auth, body).id;
    if (body.post) lib.postDocument(tx, e.auth.getString("org"), id);
  });
  return e.json(200, { id: id });
}, $apis.requireAuth("users"));

routerAdd("POST", "/api/sklad/documents/{id}/cancel", (e) => {
  const lib = require(`${__hooks}/lib.js`);
  if (e.auth.getString("role") !== "owner") throw new ForbiddenError("Отменить проведение может только владелец.");
  e.app.runInTransaction((tx) => {
    lib.cancelDocument(tx, e.auth.getString("org"), e.request.pathValue("id"));
  });
  return e.json(200, { ok: true });
}, $apis.requireAuth("users"));

routerAdd("DELETE", "/api/sklad/documents/{id}", (e) => {
  const lib = require(`${__hooks}/lib.js`);
  const doc = lib.own(e.app, "documents", e.request.pathValue("id"), e.auth.getString("org"), "Документ не найден.");
  if (doc.getString("status") !== "draft") lib.fail("Сначала отмените проведение.");
  e.app.delete(doc);
  return e.json(200, { ok: true });
}, $apis.requireAuth("users"));

// Себестоимость считает только сервер; штрихкод не должен повторяться у разных товаров.
onRecordCreateRequest((e) => {
  const lib = require(`${__hooks}/lib.js`);
  if (!e.hasSuperuserAuth()) e.record.set("cost", 0);
  lib.checkCodes(e.app, e.record);
  e.next();
}, "products");
onRecordUpdateRequest((e) => {
  const lib = require(`${__hooks}/lib.js`);
  if (!e.hasSuperuserAuth()) e.record.set("cost", e.record.original().getFloat("cost"));
  lib.checkCodes(e.app, e.record);
  e.next();
}, "products");

// Проверка входа: 401, если сотрудника заблокировали или пароль сменили на другом устройстве.
routerAdd("GET", "/api/sklad/me", (e) => e.json(200, { ok: true }), $apis.requireAuth("users"));

// ---------- Отчёты ----------
routerAdd("GET", "/api/sklad/report", (e) => {
  const reports = require(`${__hooks}/reports.js`);
  const q = e.requestInfo().query;
  return e.json(200, reports.sales(e.app, e.auth.getString("org"), q.from, q.to));
}, $apis.requireAuth("users"));

routerAdd("GET", "/api/sklad/debts", (e) => {
  const reports = require(`${__hooks}/reports.js`);
  return e.json(200, reports.debts(e.app, e.auth.getString("org")));
}, $apis.requireAuth("users"));

// ---------- Касса ----------
routerAdd("GET", "/api/sklad/shift", (e) => {
  const kassa = require(`${__hooks}/kassa.js`);
  const shift = kassa.openShift(e.app, e.auth);
  return e.json(200, { shift: shift, totals: shift ? kassa.totals(e.app, shift) : null });
}, $apis.requireAuth("users"));

routerAdd("POST", "/api/sklad/shift/open", (e) => {
  const kassa = require(`${__hooks}/kassa.js`);
  const body = e.requestInfo().body;
  e.app.runInTransaction((tx) => { kassa.open(tx, e.auth, body); });
  return e.json(200, { ok: true });
}, $apis.requireAuth("users"));

routerAdd("POST", "/api/sklad/shift/close", (e) => {
  const kassa = require(`${__hooks}/kassa.js`);
  const body = e.requestInfo().body;
  let shift;
  e.app.runInTransaction((tx) => { shift = kassa.close(tx, e.auth, body); });
  return e.json(200, shift);
}, $apis.requireAuth("users"));

routerAdd("POST", "/api/sklad/shift/cash", (e) => {
  const kassa = require(`${__hooks}/kassa.js`);
  const body = e.requestInfo().body;
  e.app.runInTransaction((tx) => { kassa.moveCash(tx, e.auth, body); });
  return e.json(200, { ok: true });
}, $apis.requireAuth("users"));

// Отчёт по смене, в том числе закрытой.
routerAdd("GET", "/api/sklad/shifts/{id}", (e) => {
  const lib = require(`${__hooks}/lib.js`);
  const kassa = require(`${__hooks}/kassa.js`);
  const shift = lib.own(e.app, "shifts", e.request.pathValue("id"), e.auth.getString("org"), "Смена не найдена.");
  return e.json(200, { shift: shift, totals: kassa.totals(e.app, shift) });
}, $apis.requireAuth("users"));

routerAdd("POST", "/api/sklad/checks", (e) => {
  const kassa = require(`${__hooks}/kassa.js`);
  const body = e.requestInfo().body;
  let id = "";
  e.app.runInTransaction((tx) => { id = kassa.sell(tx, e.auth, body).id; });
  return e.json(200, { id: id });
}, $apis.requireAuth("users"));

routerAdd("POST", "/api/sklad/checks/{id}/return", (e) => {
  const kassa = require(`${__hooks}/kassa.js`);
  const body = e.requestInfo().body;
  let id = "";
  e.app.runInTransaction((tx) => { id = kassa.giveBack(tx, e.auth, e.request.pathValue("id"), body).id; });
  return e.json(200, { id: id });
}, $apis.requireAuth("users"));

// Импорт товаров: dry = true только считает, что изменится. Всё или ничего.
routerAdd("POST", "/api/sklad/import", (e) => {
  const importer = require(`${__hooks}/import.js`);
  const body = e.requestInfo().body;
  let result;
  e.app.runInTransaction((tx) => { result = importer.run(tx, e.auth, body); });
  return e.json(200, result);
}, $apis.requireAuth("users"));

// ---------- Долги ----------
routerAdd("POST", "/api/sklad/payments", (e) => {
  const kassa = require(`${__hooks}/kassa.js`);
  const body = e.requestInfo().body;
  let id = "";
  e.app.runInTransaction((tx) => { id = kassa.pay(tx, e.auth, body).id; });
  return e.json(200, { id: id });
}, $apis.requireAuth("users"));

routerAdd("DELETE", "/api/sklad/payments/{id}", (e) => {
  const kassa = require(`${__hooks}/kassa.js`);
  if (e.auth.getString("role") !== "owner") throw new ForbiddenError("Удалить оплату может только владелец.");
  e.app.runInTransaction((tx) => { kassa.removePayment(tx, e.auth, e.request.pathValue("id")); });
  return e.json(200, { ok: true });
}, $apis.requireAuth("users"));

// Контрагента с историей нельзя удалить или сделать из покупателя поставщиком: долги потеряют смысл.
onRecordDeleteRequest((e) => {
  const used = (collection) => e.app.findRecordsByFilter(collection, "counterparty = {:id}", "", 1, 0,
    { id: e.record.id }).length;
  if (used("documents") || used("payments")) {
    throw new BadRequestError("У этого контрагента есть документы или оплаты, удалить его нельзя.");
  }
  e.next();
}, "counterparties");
onRecordUpdateRequest((e) => {
  if (e.record.getString("kind") !== e.record.original().getString("kind")) {
    const used = (collection) => e.app.findRecordsByFilter(collection, "counterparty = {:id}", "", 1, 0,
      { id: e.record.id }).length;
    if (used("documents") || used("payments")) {
      throw new BadRequestError("У этого контрагента есть документы или оплаты, вид менять нельзя.");
    }
  }
  e.next();
}, "counterparties");

// ---------- Пароли ----------
// Новый пароль завершает все прежние входы этого пользователя.
routerAdd("POST", "/api/sklad/password", (e) => {
  const lib = require(`${__hooks}/lib.js`);
  const body = e.requestInfo().body;
  const user = e.app.findRecordById("users", e.auth.id);
  if (!user.validatePassword(String(body.old || ""))) lib.fail("Старый пароль неверный.");
  user.setPassword(lib.checkPassword(body.password));
  e.app.save(user);
  return e.json(200, { ok: true });
}, $apis.requireAuth("users"));

// Владелец задаёт новый пароль сотруднику своей организации.
routerAdd("POST", "/api/sklad/staff/{id}/password", (e) => {
  const lib = require(`${__hooks}/lib.js`);
  if (e.auth.getString("role") !== "owner") throw new ForbiddenError("Только для владельца.");
  const user = lib.own(e.app, "users", e.request.pathValue("id"), e.auth.getString("org"), "Сотрудник не найден.");
  if (user.getString("role") !== "staff") lib.fail("Свой пароль меняйте в разделе «Пароль».");
  user.setPassword(lib.checkPassword(e.requestInfo().body.password));
  e.app.save(user);
  return e.json(200, { ok: true });
}, $apis.requireAuth("users"));

// ---------- Блокировка сотрудников ----------
routerAdd("POST", "/api/sklad/staff/{id}/block", (e) => {
  const lib = require(`${__hooks}/lib.js`);
  if (e.auth.getString("role") !== "owner") throw new ForbiddenError("Только для владельца.");
  const user = lib.own(e.app, "users", e.request.pathValue("id"), e.auth.getString("org"), "Сотрудник не найден.");
  if (user.getString("role") !== "staff") lib.fail("Владельца заблокировать нельзя.");
  const blocked = e.requestInfo().body.blocked === true;
  user.set("blocked", blocked);
  if (blocked) user.refreshTokenKey(); // завершить все входы
  e.app.save(user);
  return e.json(200, { ok: true });
}, $apis.requireAuth("users"));

routerAdd("POST", "/api/sklad/shifts/{id}/close", (e) => {
  const kassa = require(`${__hooks}/kassa.js`);
  if (e.auth.getString("role") !== "owner") throw new ForbiddenError("Только для владельца.");
  const body = e.requestInfo().body;
  let shift;
  e.app.runInTransaction((tx) => { shift = kassa.closeOther(tx, e.auth, e.request.pathValue("id"), body); });
  return e.json(200, shift);
}, $apis.requireAuth("users"));
