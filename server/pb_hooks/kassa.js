// Касса. Подключается из sklad.pb.js через require.
const lib = require(`${__hooks}/lib.js`);
const { fail, own, create, all, query, round } = lib;

function openShift(app, user) {
  return all(app, "shifts", "cashier = {:u} && status = 'open'", { u: user.id })[0] || null;
}
function needShift(app, user) {
  return openShift(app, user) || fail("Сначала откройте смену.");
}

function totals(app, shift) {
  const t = {
    count: 0, sale_cash: 0, sale_card: 0, return_cash: 0, return_card: 0, sale_debt: 0, debt_in: 0, paid_out: 0,
    cash_in: 0, cash_out: 0,
  };
  const params = { id: shift.id };
  query(app, { type: "", n: 0, cash: -0, card: -0, debt: -0 }, `SELECT type, COUNT(*) n, SUM(pay_cash) cash, SUM(pay_card) card,
    SUM(debt) debt FROM documents WHERE shift = {:id} AND status = 'posted' GROUP BY type`, params).forEach((r) => {
    if (r.type === "sale") { t.count = r.n; t.sale_debt = round(r.debt, 2); }
    t[r.type + "_cash"] = round(r.cash, 2);
    t[r.type + "_card"] = round(r.card, 2);
  });
  // Наличные оплаты долгов, прошедшие через кассу этой смены.
  query(app, { kind: "", sum: -0 }, `SELECT kind, SUM(amount) sum FROM payments
    WHERE shift = {:id} AND method = 'cash' GROUP BY kind`, params)
    .forEach((r) => { t[r.kind === "customer" ? "debt_in" : "paid_out"] = round(r.sum, 2); });
  query(app, { plus: 0, sum: -0 }, "SELECT amount > 0 plus, SUM(amount) sum FROM cash_moves WHERE shift = {:id} GROUP BY 1", params)
    .forEach((r) => { t[r.plus ? "cash_in" : "cash_out"] = round(Math.abs(r.sum), 2); });
  t.expected_cash = round(shift.getFloat("opening_cash") + t.sale_cash - t.return_cash + t.debt_in - t.paid_out
    + t.cash_in - t.cash_out, 2);
  return t;
}

// Внести или изъять наличные во время смены.
function moveCash(app, user, body) {
  const orgId = user.getString("org");
  const uid = String(body.uid || "");
  if (!uid) fail("Нет идентификатора операции.");
  const repeat = all(app, "cash_moves", "org = {:org} && uid = {:uid}", { org: orgId, uid: uid })[0];
  if (repeat) return repeat;
  const shift = needShift(app, user);
  const amount = money(body.amount, "Неверная сумма.");
  if (!(amount > 0)) fail("Укажите сумму.");
  const out = body.kind === "out";
  if (out && amount > totals(app, shift).expected_cash) fail("В кассе нет столько наличных.");
  return create(app, "cash_moves", {
    org: orgId, shift: shift.id, author: user.id, amount: out ? -amount : amount, uid: uid, note: String(body.note || ""),
  });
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
  return closeShift(app, needShift(app, user), body);
}

// Владелец закрывает чужую смену, например заблокированного сотрудника.
function closeOther(app, owner, id, body) {
  const shift = own(app, "shifts", id, owner.getString("org"), "Смена не найдена.");
  if (shift.getString("status") !== "open") fail("Смена уже закрыта.");
  return closeShift(app, shift, body);
}

function closeShift(app, shift, body) {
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
  if (repeat) {
    if (body.total === undefined || round(Number(body.total), 2) === repeat.getFloat("total")) return repeat;
    const message = "Прошлая попытка сработала: чек № " + repeat.getInt("number") + " на " + repeat.getFloat("total")
      + " сом уже пробит, товары в нём другие. Если этот чек нужен отдельно, нажмите ещё раз.";
    throw new BadRequestError(message, { uid: new ValidationError("check_exists", message) });
  }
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
  // Цену могли изменить, пока кассир набирал чек: покупатель должен заплатить то, что видел на экране.
  if (body.total !== undefined && round(Number(body.total), 2) !== total) {
    fail("Цены изменились. Проверьте чек: теперь " + total + " сом.");
  }
  const card = money(body.pay_card, "Неверная сумма оплаты картой.");
  if (card > total) fail("Картой нельзя оплатить больше суммы чека.");
  const debt = money(body.debt, "Неверная сумма долга.");
  if (debt > round(total - card, 2)) fail("Долг и оплата картой больше суммы чека.");
  const customer = debt > 0 ? String(body.counterparty || "") : "";
  if (debt > 0) lib.checkDebtor(app, user.getString("org"), "sale", customer);
  const cash = round(total - card - debt, 2);
  const received = body.received === "" || body.received === undefined ? cash : money(body.received, "Неверная сумма.");
  if (received < cash) fail("Получено меньше, чем нужно.");
  return document(app, user, shift, body, "sale",
    { total: total, pay_cash: cash, pay_card: card, received: received, debt: debt, counterparty: customer }, lines);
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
  let written = 0; // уже списано из долга
  let refunded = 0; // уже отдано деньгами
  all(app, "documents", "source = {:id}", { id: sale.id }).forEach((doc) => {
    written = round(written - doc.getFloat("debt"), 2);
    refunded = round(refunded + doc.getFloat("pay_cash") + doc.getFloat("pay_card"), 2);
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
  const data = { total: total, source: sale.id, pay_cash: 0, pay_card: 0, debt: 0 };
  const debtLeft = round(sale.getFloat("debt") - written, 2);
  if (body.method === "debt") {
    if (total > debtLeft) fail("По этому чеку в долг осталось только " + debtLeft + " сом.");
    data.debt = -total;
    data.counterparty = sale.getString("counterparty");
  } else {
    // Деньгами отдаём только то, что покупатель уже заплатил: сразу или погасив долг.
    let paid = round(sale.getFloat("pay_cash") + sale.getFloat("pay_card"), 2);
    if (debtLeft > 0) {
      const owed = Math.max(0, lib.balance(app, sale.getString("counterparty")));
      paid = round(paid + Math.max(0, debtLeft - owed), 2);
    }
    if (total > round(paid - refunded, 2)) fail("Эта сумма не оплачена. Спишите её из долга покупателя.");
    if (body.method === "card") data.pay_card = total;
    else {
      if (total > totals(app, shift).expected_cash) fail("В кассе не хватает наличных для возврата.");
      data.pay_cash = total;
    }
  }
  return document(app, user, shift, body, "return", data, lines);
}

// Оплата долга: покупатель платит нам или мы поставщику.
function pay(app, user, body) {
  const orgId = user.getString("org");
  const uid = String(body.uid || "");
  if (!uid) fail("Нет идентификатора оплаты.");
  const repeat = all(app, "payments", "org = {:org} && uid = {:uid}", { org: orgId, uid: uid })[0];
  if (repeat) return repeat;
  const who = own(app, "counterparties", body.counterparty, orgId, "Контрагент не найден.");
  const amount = money(body.amount, "Неверная сумма оплаты.");
  if (!(amount > 0)) fail("Укажите сумму оплаты.");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(body.date || ""))) fail("Укажите дату.");
  const method = body.method === "card" ? "card" : "cash";
  let shift = "";
  if (body.through_shift && method === "cash") {
    const open = needShift(app, user);
    if (who.getString("kind") === "supplier" && amount > totals(app, open).expected_cash) {
      fail("В кассе не хватает наличных.");
    }
    shift = open.id;
  }
  return create(app, "payments", {
    org: orgId, counterparty: who.id, kind: who.getString("kind"), method: method, amount: amount, shift: shift,
    author: user.id, uid: uid, note: String(body.note || ""), date: body.date + " 00:00:00.000Z",
  });
}

function removePayment(app, user, id) {
  const payment = own(app, "payments", id, user.getString("org"), "Оплата не найдена.");
  const shift = payment.getString("shift");
  if (shift && app.findRecordById("shifts", shift).getString("status") === "closed") {
    fail("Оплата входит в закрытую смену, удалить её нельзя.");
  }
  app.delete(payment);
}

module.exports = { openShift, totals, open, close, closeOther, sell, giveBack, pay, removePayment, moveCash };
