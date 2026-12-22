// Общая логика склада. Подключается из sklad.pb.js через require.
const TYPES = ["receipt", "sale", "writeoff", "transfer", "inventory"];

const fail = (message) => { throw new BadRequestError(message); };
const round = (v, digits) => Math.round(v * 10 ** digits) / 10 ** digits;
const all = (app, collection, filter, params, sort) =>
  app.findRecordsByFilter(collection, filter, sort || "", 0, 0, params);

// Запись своей организации или ошибка.
function own(app, collection, id, orgId, message) {
  let record = null;
  try { record = app.findRecordById(collection, String(id || "")); } catch (e) { /* нет записи */ }
  if (!record || record.getString("org") !== orgId) fail(message);
  return record;
}

function create(app, collection, data) {
  const record = new Record(app.findCollectionByNameOrId(collection));
  for (const key in data) record.set(key, data[key]);
  app.save(record);
  return record;
}

// bcrypt учитывает не больше 71 байта.
function checkPassword(password) {
  const text = String(password || "");
  if (text.length < 8) fail("Пароль: не короче 8 символов.");
  if (encodeURIComponent(text).replace(/%../g, "_").length > 71) fail("Пароль слишком длинный.");
  return text;
}

function createUser(app, data) {
  const phone = String(data.phone || "").replace(/[\s()-]/g, "");
  const password = checkPassword(data.password);
  if (!String(data.name || "").trim()) fail("Укажите имя.");
  if (!/^\+?[0-9]{9,15}$/.test(phone)) fail("Проверьте номер телефона.");
  if (all(app, "users", "phone = {:phone}", { phone: phone }).length) fail("Этот номер уже зарегистрирован.");
  const user = new Record(app.findCollectionByNameOrId("users"));
  user.set("name", String(data.name).trim());
  user.set("phone", phone);
  user.set("role", data.role);
  user.set("org", data.org);
  user.setPassword(password);
  app.save(user);
  return user;
}

// В долг можно только приход от поставщика и продажу покупателю.
function checkDebtor(app, orgId, type, counterparty) {
  if (type !== "receipt" && type !== "sale") fail("В долг можно оформить только приход или продажу.");
  if (!counterparty) fail(type === "receipt" ? "Для долга выберите поставщика." : "Для долга выберите покупателя.");
  const kind = own(app, "counterparties", counterparty, orgId, "Контрагент не найден.").getString("kind");
  if (kind !== (type === "receipt" ? "supplier" : "customer")) fail("Этот контрагент не подходит для такого долга.");
}

// Сколько должен покупатель нам (или мы поставщику). Минус — переплата.
function balance(app, counterparty) {
  let sum = 0;
  all(app, "documents", "counterparty = {:id} && status = 'posted' && debt != 0", { id: counterparty })
    .forEach((doc) => { sum += doc.getFloat("debt"); });
  all(app, "payments", "counterparty = {:id}", { id: counterparty }).forEach((p) => { sum -= p.getFloat("amount"); });
  return round(sum, 2);
}

// Создать или изменить черновик вместе со строками. Возвращает документ.
function saveDocument(app, user, body) {
  const orgId = user.getString("org");
  let doc;
  if (body.id) {
    doc = own(app, "documents", body.id, orgId, "Документ не найден.");
    if (doc.getString("status") !== "draft") fail("Проведённый документ нельзя изменить. Сначала отмените проведение.");
  } else {
    if (TYPES.indexOf(body.type) < 0) fail("Неизвестный тип документа.");
    const last = app.findRecordsByFilter("documents", "org = {:org} && type = {:type}", "-number", 1, 0,
      { org: orgId, type: body.type });
    doc = new Record(app.findCollectionByNameOrId("documents"));
    doc.set("org", orgId);
    doc.set("type", body.type);
    doc.set("status", "draft");
    doc.set("number", last.length ? last[0].getInt("number") + 1 : 1);
    doc.set("author", user.id);
  }
  const type = doc.getString("type");

  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(body.date || ""))) fail("Укажите дату.");
  doc.set("date", body.date + " 00:00:00.000Z");
  doc.set("warehouse", own(app, "warehouses", body.warehouse, orgId, "Выберите склад.").id);
  let target = "";
  if (type === "transfer") {
    target = own(app, "warehouses", body.to_warehouse, orgId, "Выберите склад-получатель.").id;
    if (target === doc.getString("warehouse")) fail("Склады должны быть разными.");
  }
  doc.set("to_warehouse", target);
  doc.set("counterparty", body.counterparty
    ? own(app, "counterparties", body.counterparty, orgId, "Контрагент не найден.").id : "");
  doc.set("note", String(body.note || ""));

  const lines = [];
  const seen = {};
  let total = 0;
  const input = body.lines || [];
  for (let i = 0; i < input.length; i++) {
    const product = own(app, "products", input[i].product, orgId, "Товар не найден.");
    const qty = round(Number(input[i].qty), 3);
    const price = round(Number(input[i].price || 0), 2);
    const minimum = type === "inventory" ? qty >= 0 : qty > 0;
    if (!isFinite(qty) || !minimum) fail("Неверное количество: " + product.getString("name"));
    if (!isFinite(price) || price < 0) fail("Неверная цена: " + product.getString("name"));
    if (type === "inventory" && seen[product.id]) fail("Товар указан дважды: " + product.getString("name"));
    seen[product.id] = true;
    total += qty * price;
    lines.push({ product: product.id, qty: qty, price: price });
  }
  doc.set("total", round(total, 2));
  const debt = body.debt_all ? round(total, 2) : round(Number(body.debt || 0), 2);
  if (!isFinite(debt) || debt < 0 || debt > round(total, 2)) fail("Долг не может быть больше суммы документа.");
  if (debt > 0) checkDebtor(app, orgId, type, doc.getString("counterparty"));
  doc.set("debt", debt);
  app.save(doc);

  all(app, "document_lines", "document = {:id}", { id: doc.id }).forEach((r) => app.delete(r));
  lines.forEach((line) => create(app, "document_lines", Object.assign({ org: orgId, document: doc.id }, line)));
  return doc;
}

// Пересчитать остатки и среднюю себестоимость товара по всем его движениям в порядке проведения.
function recalc(app, productId) {
  const product = app.findRecordById("products", productId);
  const balances = {};
  let total = 0;
  let cost = 0;
  all(app, "stock_moves", "product = {:id}", { id: productId }, "seq,created").forEach((move) => {
    const qty = move.getFloat("qty");
    if (move.getString("kind") === "receipt") {
      const price = move.getFloat("price");
      cost = total > 0 ? (total * cost + qty * price) / (total + qty) : price;
      cost = round(cost, 4);
    }
    if (move.getFloat("cost") !== cost) {
      move.set("cost", cost);
      app.save(move);
    }
    total = round(total + qty, 3);
    const wh = move.getString("warehouse");
    balances[wh] = round((balances[wh] || 0) + qty, 3);
  });

  const rows = {};
  all(app, "stock", "product = {:id}", { id: productId }).forEach((r) => { rows[r.getString("warehouse")] = r; });
  for (const wh in rows) if (!(wh in balances)) app.delete(rows[wh]);
  for (const wh in balances) {
    if (balances[wh] < 0) {
      const name = app.findRecordById("warehouses", wh).getString("name");
      fail("Недостаточно товара «" + product.getString("name") + "» на складе «" + name + "».");
    }
    if (rows[wh]) {
      rows[wh].set("qty", balances[wh]);
      app.save(rows[wh]);
    } else {
      create(app, "stock", { org: product.getString("org"), warehouse: wh, product: productId, qty: balances[wh] });
    }
  }
  product.set("cost", cost);
  app.save(product);
}

function postDocument(app, orgId, id) {
  const doc = own(app, "documents", id, orgId, "Документ не найден.");
  if (doc.getString("status") !== "draft") fail("Документ уже проведён.");
  const lines = all(app, "document_lines", "document = {:id}", { id: doc.id });
  if (!lines.length) fail("Добавьте хотя бы один товар.");
  // Вид контрагента мог измениться, пока документ был черновиком.
  if (doc.getFloat("debt") > 0) checkDebtor(app, orgId, doc.getString("type"), doc.getString("counterparty"));
  const last = app.findRecordsByFilter("documents", "org = {:org}", "-seq", 1, 0, { org: orgId });
  const seq = (last.length ? last[0].getInt("seq") : 0) + 1;
  const type = doc.getString("type");
  const from = doc.getString("warehouse");
  const products = {};

  lines.forEach((line) => {
    const product = line.getString("product");
    const qty = line.getFloat("qty");
    const move = (warehouse, delta) => create(app, "stock_moves", {
      org: orgId, document: doc.id, warehouse: warehouse, product: product,
      kind: type, qty: delta, price: line.getFloat("price"), seq: seq,
    });
    products[product] = true;
    if (type === "receipt" || type === "return") move(from, qty);
    else if (type === "sale" || type === "writeoff") move(from, -qty);
    else if (type === "transfer") { move(from, -qty); move(doc.getString("to_warehouse"), qty); }
    else {
      const rows = all(app, "stock", "warehouse = {:w} && product = {:p}", { w: from, p: product });
      const delta = round(qty - (rows.length ? rows[0].getFloat("qty") : 0), 3);
      if (delta !== 0) move(from, delta);
    }
  });
  Object.keys(products).forEach((p) => recalc(app, p));

  doc.set("status", "posted");
  doc.set("seq", seq);
  app.save(doc);
  return doc;
}

function cancelDocument(app, orgId, id) {
  const doc = own(app, "documents", id, orgId, "Документ не найден.");
  if (doc.getString("status") !== "posted") fail("Документ не проведён.");
  if (doc.getString("shift")) fail("Чек отменить нельзя. Оформите возврат.");
  const products = {};
  all(app, "stock_moves", "document = {:id}", { id: doc.id }).forEach((move) => {
    products[move.getString("product")] = true;
    app.delete(move);
  });
  Object.keys(products).forEach((p) => recalc(app, p));
  doc.set("status", "draft");
  doc.set("seq", 0);
  app.save(doc);
  return doc;
}

module.exports = { fail, own, create, all, round, createUser, saveDocument, postDocument, cancelDocument,
  checkDebtor, balance, checkPassword };
