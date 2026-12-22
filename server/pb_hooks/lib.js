// Общая логика склада. Подключается из sklad.pb.js через require.
const TYPES = ["receipt", "sale", "writeoff", "transfer", "inventory"];

const fail = (message) => { throw new BadRequestError(message); };
const round = (v, digits) => Math.round(v * 10 ** digits) / 10 ** digits;
const all = (app, collection, filter, params, sort) =>
  app.findRecordsByFilter(collection, filter, sort || "", 0, 0, params);

// Запрос на чтение. shape задаёт поля и их типы: "" — текст, 0 — целое, -0 — дробное.
function query(app, shape, sql, params) {
  const rows = arrayOf(new DynamicModel(shape));
  app.db().newQuery(sql).bind(params).all(rows);
  return JSON.parse(JSON.stringify(rows));
}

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
  const [row] = query(app, { sum: -0 }, `SELECT
    COALESCE((SELECT SUM(debt) FROM documents WHERE counterparty = {:id} AND status = 'posted'), 0)
    - COALESCE((SELECT SUM(amount) FROM payments WHERE counterparty = {:id}), 0) AS sum`, { id: counterparty });
  return round(row.sum, 2);
}

const docUid = (body) => "doc:" + String(body.uid).slice(0, 30);
// Документ, который уже создан этим же запросом (связь оборвалась, и браузер отправил его ещё раз).
function sameDocument(app, orgId, body) {
  if (body.id || !body.uid) return null;
  const doc = all(app, "documents", "org = {:org} && uid = {:uid}", { org: orgId, uid: docUid(body) })[0];
  if (!doc) return null;
  const lines = all(app, "document_lines", "document = {:id}", { id: doc.id }, "@rowid");
  const input = body.lines || [];
  const equal = lines.length === input.length
    && lines.every((l, i) => l.getString("product") === input[i].product && l.getFloat("qty") === round(Number(input[i].qty), 3));
  if (!equal) fail("Прошлая попытка сработала: документ № " + doc.getInt("number") + " уже сохранён с другими товарами. Откройте его в списке документов.");
  return doc;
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
    if (body.uid) doc.set("uid", docUid(body));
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
    // Цена закупки за штуку из цены коробки бывает дробной: лишние знаки нужны, чтобы сошлась сумма.
    const price = round(Number(input[i].price || 0), type === "receipt" ? 6 : 2);
    const minimum = type === "inventory" ? qty >= 0 : qty > 0;
    if (!isFinite(qty) || !minimum) fail("Неверное количество: " + product.getString("name"));
    if (!isFinite(price) || price < 0) fail("Неверная цена: " + product.getString("name"));
    if (type === "inventory" && seen[product.id]) fail("Товар указан дважды: " + product.getString("name"));
    seen[product.id] = true;
    total = round(total + round(qty * price, 2), 2);
    lines.push({ product: product.id, qty: qty, price: price });
  }
  doc.set("total", total);
  const debt = body.debt_all ? total : round(Number(body.debt || 0), 2);
  if (!isFinite(debt) || debt < 0 || debt > total) fail("Долг не может быть больше суммы документа.");
  if (debt > 0) checkDebtor(app, orgId, type, doc.getString("counterparty"));
  doc.set("debt", debt);
  app.save(doc);

  all(app, "document_lines", "document = {:id}", { id: doc.id }).forEach((r) => app.delete(r));
  lines.forEach((line) => create(app, "document_lines", Object.assign({ org: orgId, document: doc.id }, line)));
  return doc;
}

// ---------- Остатки и себестоимость ----------
// Состояние товара: остатки по складам (balances), всего (total) и средняя себестоимость (cost).
// Новый документ продолжает текущее состояние, поэтому чек пробивается быстро при любой длине истории.

// Учесть движение и вернуть его себестоимость. back — по какой себестоимости проданный товар возвращается.
function applyMove(state, move) {
  const back = move.back === undefined ? state.cost : move.back;
  const incoming = move.kind === "receipt" ? move.price : move.kind === "return" ? back : null;
  if (incoming !== null) {
    state.cost = round(state.total > 0
      ? (state.total * state.cost + move.qty * incoming) / (state.total + move.qty) : incoming, 4);
  }
  state.total = round(state.total + move.qty, 3);
  state.balances[move.warehouse] = round((state.balances[move.warehouse] || 0) + move.qty, 3);
  return move.kind === "return" ? back : state.cost;
}

function loadState(app, product) {
  const state = { cost: product.getFloat("cost"), total: 0, balances: {} };
  all(app, "stock", "product = {:id}", { id: product.id }).forEach((row) => {
    state.balances[row.getString("warehouse")] = row.getFloat("qty");
    state.total = round(state.total + row.getFloat("qty"), 3);
  });
  return state;
}

function saveState(app, product, state) {
  const rows = {};
  all(app, "stock", "product = {:id}", { id: product.id }).forEach((r) => { rows[r.getString("warehouse")] = r; });
  for (const wh in rows) if (!(wh in state.balances)) app.delete(rows[wh]);
  for (const wh in state.balances) {
    const qty = state.balances[wh];
    if (qty < 0) {
      const have = rows[wh] ? rows[wh].getFloat("qty") : 0;
      const name = app.findRecordById("warehouses", wh).getString("name");
      fail("Недостаточно товара «" + product.getString("name") + "» на складе «" + name + "». Есть: " + have + ".");
    }
    if (!rows[wh]) create(app, "stock", { org: product.getString("org"), warehouse: wh, product: product.id, qty: qty });
    else if (rows[wh].getFloat("qty") !== qty) {
      rows[wh].set("qty", qty);
      app.save(rows[wh]);
    }
  }
  if (product.getFloat("cost") !== state.cost) {
    product.set("cost", state.cost);
    app.save(product);
  }
}

// После отмены документа: пройти все движения товара заново в порядке проведения.
function recalc(app, productId) {
  const product = app.findRecordById("products", productId);
  const sources = {}; // возврат → чек, по которому он сделан
  query(app, { document: "", source: "" }, `SELECT m.document, d.source FROM stock_moves m JOIN documents d ON d.id = m.document
    WHERE m.product = {:id} AND m.kind = 'return'`, { id: productId }).forEach((r) => { sources[r.document] = r.source; });
  const sold = {}; // чек → себестоимость продажи
  const state = { cost: 0, total: 0, balances: {} };
  all(app, "stock_moves", "product = {:id}", { id: productId }, "seq,@rowid").forEach((record) => {
    const document = record.getString("document");
    const cost = applyMove(state, {
      kind: record.getString("kind"), qty: record.getFloat("qty"), price: record.getFloat("price"),
      warehouse: record.getString("warehouse"), back: sold[sources[document]],
    });
    if (record.getString("kind") === "sale") sold[document] = cost;
    if (record.getFloat("cost") !== cost) {
      record.set("cost", cost);
      app.save(record);
    }
  });
  saveState(app, product, state);
}

function postDocument(app, orgId, id) {
  const doc = own(app, "documents", id, orgId, "Документ не найден.");
  if (doc.getString("status") !== "draft") fail("Документ уже проведён.");
  const lines = all(app, "document_lines", "document = {:id}", { id: doc.id }, "@rowid");
  if (!lines.length) fail("Добавьте хотя бы один товар.");
  // Вид контрагента мог измениться, пока документ был черновиком.
  if (doc.getFloat("debt") > 0) checkDebtor(app, orgId, doc.getString("type"), doc.getString("counterparty"));
  const last = app.findRecordsByFilter("documents", "org = {:org}", "-seq", 1, 0, { org: orgId });
  const seq = (last.length ? last[0].getInt("seq") : 0) + 1;
  const type = doc.getString("type");
  const from = doc.getString("warehouse");
  const touched = {};

  lines.forEach((line) => {
    const id = line.getString("product");
    if (!touched[id]) {
      const product = app.findRecordById("products", id);
      touched[id] = { product: product, state: loadState(app, product) };
    }
    const state = touched[id].state;
    const qty = line.getFloat("qty");
    let back;
    if (type === "return") {
      const [sale] = query(app, { cost: -0 }, "SELECT cost FROM stock_moves WHERE document = {:d} AND product = {:p} LIMIT 1",
        { d: doc.getString("source"), p: id });
      if (sale) back = sale.cost;
    }
    const move = (warehouse, delta) => {
      const price = line.getFloat("price");
      const cost = applyMove(state, { kind: type, qty: delta, price: price, warehouse: warehouse, back: back });
      create(app, "stock_moves", {
        org: orgId, document: doc.id, warehouse: warehouse, product: id, kind: type, qty: delta, price: price, cost: cost, seq: seq,
      });
    };
    if (type === "receipt" || type === "return") move(from, qty);
    else if (type === "sale" || type === "writeoff") move(from, -qty);
    else if (type === "transfer") { move(from, -qty); move(doc.getString("to_warehouse"), qty); }
    else {
      // Инвентаризация: записываем разницу между фактом и учётом.
      const delta = round(qty - (state.balances[from] || 0), 3);
      if (delta !== 0) move(from, delta);
    }
  });
  for (const id in touched) saveState(app, touched[id].product, touched[id].state);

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

// ---------- Штрихкоды ----------
const codesOf = (product) =>
  [product.getString("barcode")].concat(product.getString("extra_barcodes").split(" ")).filter((c) => c);
// Excel и часть сканеров теряют нули в начале кода, поэтому сравниваем без них.
const codeKey = (code) => String(code).trim().toLowerCase().replace(/^0+(?=.)/, "");

// Привести штрихкоды товара в порядок и проверить, что таких нет у других товаров.
function checkCodes(app, product) {
  const main = product.getString("barcode").replace(/\s/g, "");
  const extra = product.getString("extra_barcodes").split(/[\s,;]+/)
    .filter((c, i, list) => c && c !== main && list.indexOf(c) === i);
  product.set("barcode", main);
  product.set("extra_barcodes", extra.join(" "));
  codesOf(product).forEach((code) => {
    if (code.length > 60) fail("Слишком длинный штрихкод: " + code);
    all(app, "products", "org = {:org} && id != {:id} && (barcode ~ {:c} || extra_barcodes ~ {:c})",
      { org: product.getString("org"), id: product.id || "-", c: codeKey(code) }).forEach((other) => {
      if (codesOf(other).some((c) => codeKey(c) === codeKey(code))) {
        fail("Штрихкод " + code + " уже есть у товара «" + other.getString("name") + "».");
      }
    });
  });
}

module.exports = { fail, own, create, all, query, round, createUser, saveDocument, sameDocument, postDocument, cancelDocument,
  checkDebtor, balance, checkPassword, codesOf, codeKey, checkCodes };
