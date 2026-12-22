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

// Себестоимость считает только сервер.
onRecordCreateRequest((e) => {
  if (!e.hasSuperuserAuth()) e.record.set("cost", 0);
  e.next();
}, "products");
onRecordUpdateRequest((e) => {
  if (!e.hasSuperuserAuth()) e.record.set("cost", e.record.original().getFloat("cost"));
  e.next();
}, "products");
