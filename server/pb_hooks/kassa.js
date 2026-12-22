// Касса. Подключается из sklad.pb.js через require.
const lib = require(`${__hooks}/lib.js`);
const { fail, own, create, all, round } = lib;

function openShift(app, user) {
  return all(app, "shifts", "cashier = {:u} && status = 'open'", { u: user.id })[0] || null;
}
function needShift(app, user) {
  return openShift(app, user) || fail("Сначала откройте смену.");
}

function totals(app, shift) {
  const t = { count: 0, sale_cash: 0, sale_card: 0, return_cash: 0, return_card: 0 };
  all(app, "documents", "shift = {:id} && status = 'posted'", { id: shift.id }).forEach((doc) => {
    const type = doc.getString("type");
    if (type === "sale") t.count++;
    t[type + "_cash"] = round(t[type + "_cash"] + doc.getFloat("pay_cash"), 2);
    t[type + "_card"] = round(t[type + "_card"] + doc.getFloat("pay_card"), 2);
  });
  t.expected_cash = round(shift.getFloat("opening_cash") + t.sale_cash - t.return_cash, 2);
  return t;
}

const money = (value, message) => {
  const n = round(Number(value || 0), 2);
  if (!isFinite(n) || n < 0) fail(message);
  return n;
};

function open(app, user, body) {
  if (openShift(app, user)) fail("Смена уже открыта.");
  const orgId = user.getString("org");
  return create(app, "shifts", {
    org: orgId, cashier: user.id, status: "open",
    warehouse: own(app, "warehouses", body.warehouse, orgId, "Выберите склад.").id,
    opening_cash: money(body.opening_cash, "Неверная сумма в кассе."),
  });
}

function close(app, user, body) {
  const shift = needShift(app, user);
  if (body.closing_cash === "" || body.closing_cash === undefined) fail("Посчитайте деньги в кассе.");
  const t = totals(app, shift);
  shift.set("closing_cash", money(body.closing_cash, "Неверная сумма в кассе."));
  shift.set("expected_cash", t.expected_cash);
  shift.set("status", "closed");
  shift.set("closed_at", new Date().toISOString().replace("T", " "));
  app.save(shift);
  return shift;
}

// Строки чека из запроса: одинаковые товары складываются.
function quantities(lines) {
  const result = {};
  (lines || []).forEach((line) => {
    const qty = round(Number(line.qty), 3);
    if (!isFinite(qty) || qty <= 0) fail("Неверное количество.");
    result[line.product] = round((result[line.product] || 0) + qty, 3);
  });
  if (!Object.keys(result).length) fail("Чек пустой.");
  return result;
}

// Повторная отправка того же запроса не создаёт второй чек.
function existing(app, user, body) {
  const uid = String(body.uid || "");
  if (!uid) fail("Нет идентификатора чека.");
  return all(app, "documents", "org = {:org} && uid = {:uid}", { org: user.getString("org"), uid: uid })[0] || null;
}

function document(app, user, shift, body, type, data, lines) {
  const orgId = user.getString("org");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(body.date || ""))) fail("Укажите дату.");
  const last = app.findRecordsByFilter("documents", "org = {:org} && type = {:type}", "-number", 1, 0,
    { org: orgId, type: type });
  const doc = create(app, "documents", Object.assign({
    org: orgId, type: type, status: "draft", number: last.length ? last[0].getInt("number") + 1 : 1,
    date: body.date + " 00:00:00.000Z", warehouse: shift.getString("warehouse"), shift: shift.id,
    author: user.id, uid: String(body.uid),
  }, data));
  lines.forEach((line) => create(app, "document_lines", Object.assign({ org: orgId, document: doc.id }, line)));
  lib.postDocument(app, orgId, doc.id);
  return doc;
}

// Продажа через кассу. Цены берёт сервер из карточек товаров.
function sell(app, user, body) {
  const repeat = existing(app, user, body);
  if (repeat) return repeat;
  const shift = needShift(app, user);
  const wanted = quantities(body.lines);
  let total = 0;
  const lines = Object.keys(wanted).map((id) => {
    const product = own(app, "products", id, user.getString("org"), "Товар не найден.");
    const price = product.getFloat("sale_price");
    if (product.getBool("archived")) fail("Товар в архиве: " + product.getString("name"));
    if (!(price > 0)) fail("Не задана цена продажи: " + product.getString("name"));
    total = round(total + round(wanted[id] * price, 2), 2);
    return { product: id, qty: wanted[id], price: price };
  });
  const card = money(body.pay_card, "Неверная сумма оплаты картой.");
  if (card > total) fail("Картой нельзя оплатить больше суммы чека.");
  const cash = round(total - card, 2);
  const received = body.received === "" || body.received === undefined ? cash : money(body.received, "Неверная сумма.");
  if (received < cash) fail("Получено меньше, чем нужно.");
  return document(app, user, shift, body, "sale",
    { total: total, pay_cash: cash, pay_card: card, received: received }, lines);
}

// Возврат по чеку: не больше проданного, по цене из чека.
function giveBack(app, user, saleId, body) {
  const repeat = existing(app, user, body);
  if (repeat) return repeat;
  const shift = needShift(app, user);
  const sale = own(app, "documents", saleId, user.getString("org"), "Чек не найден.");
  if (sale.getString("type") !== "sale" || !sale.getString("shift")) fail("Возврат делается только по чеку.");

  const left = {};
  const prices = {};
  all(app, "document_lines", "document = {:id}", { id: sale.id }).forEach((line) => {
    left[line.getString("product")] = line.getFloat("qty");
    prices[line.getString("product")] = line.getFloat("price");
  });
  all(app, "documents", "source = {:id}", { id: sale.id }).forEach((doc) => {
    all(app, "document_lines", "document = {:id}", { id: doc.id }).forEach((line) => {
      const p = line.getString("product");
      left[p] = round(left[p] - line.getFloat("qty"), 3);
    });
  });

  const wanted = quantities(body.lines);
  let total = 0;
  const lines = Object.keys(wanted).map((id) => {
    if (!(wanted[id] <= (left[id] || 0))) fail("Нельзя вернуть больше, чем куплено по чеку.");
    total = round(total + round(wanted[id] * prices[id], 2), 2);
    return { product: id, qty: wanted[id], price: prices[id] };
  });
  const card = body.method === "card";
  if (!card && total > totals(app, shift).expected_cash) fail("В кассе не хватает наличных для возврата.");
  return document(app, user, shift, body, "return",
    { total: total, source: sale.id, pay_cash: card ? 0 : total, pay_card: card ? total : 0 }, lines);
}

module.exports = { openShift, totals, open, close, sell, giveBack };
