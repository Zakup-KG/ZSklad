// Проверка основных сценариев на живом сервере: node tests/smoke.mjs
const URL_ = process.env.PB_URL || "http://127.0.0.1:8090";
let failed = 0;

async function api(method, path, body, token) {
  const res = await fetch(URL_ + path, {
    method,
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: token } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, data: await res.json().catch(() => ({})) };
}
function check(name, ok, extra) {
  console.log((ok ? "ok   " : "FAIL ") + name + (ok ? "" : " " + JSON.stringify(extra)));
  if (!ok) failed++;
}
const stamp = String(Date.now()).slice(-8);
async function account(org, phone) {
  const reg = await api("POST", "/api/sklad/register", { org, name: "Владелец", phone, password: "password123" });
  check("регистрация " + org, reg.status === 200, reg);
  const login = await api("POST", "/api/collections/users/auth-with-password", { identity: phone, password: "password123" });
  check("вход " + org, login.status === 200, login);
  return { token: login.data.token, org: login.data.record.org };
}
const list = async (c, t) => (await api("GET", `/api/collections/${c}/records?perPage=200`, null, t)).data.items || [];

const a = await account("Магазин А", "+9965" + stamp);
const b = await account("Магазин Б", "+9967" + stamp);
const [wh] = await list("warehouses", a.token);
const second = (await api("POST", "/api/collections/warehouses/records", { org: a.org, name: "Зал" }, a.token)).data;
const made = await api("POST", "/api/collections/products/records",
  { org: a.org, name: "Молоко", barcode: "4700000000001", sale_price: 90, cost: 999 }, a.token);
check("товар создан, себестоимость от клиента не принята", made.status === 200 && made.data.cost === 0, made);
const p = made.data.id;

const doc = (type, qty, price, more = {}) => api("POST", "/api/sklad/documents",
  { type, date: "2026-01-10", warehouse: wh.id, lines: [{ product: p, qty, price }], post: true, ...more }, a.token);
const stock = async () => Object.fromEntries((await list("stock", a.token)).map((r) => [r.warehouse, r.qty]));
const cost = async () => (await list("products", a.token))[0].cost;

const r1 = await doc("receipt", 10, 50);
check("приход 10 по 50", r1.status === 200, r1);
await doc("receipt", 10, 70);
check("средняя себестоимость 60", (await cost()) === 60, await cost());
const sale = await doc("sale", 5, 90);
check("продажа 5", sale.status === 200 && (await stock())[wh.id] === 15, sale);
const over = await doc("sale", 100, 90);
check("продажа сверх остатка отклонена", over.status === 400 && /Недостаточно/.test(over.data.message), over);
check("отклонённый документ не сохранён", (await list("documents", a.token)).length === 3);
await doc("transfer", 4, 0, { to_warehouse: second.id });
let s = await stock();
check("перемещение 4", s[wh.id] === 11 && s[second.id] === 4, s);
await doc("writeoff", 1, 0);
await doc("inventory", 7, 0);
s = await stock();
check("инвентаризация: факт 7", s[wh.id] === 7 && s[second.id] === 4, s);
const blocked = await api("POST", `/api/sklad/documents/${r1.data.id}/cancel`, {}, a.token);
check("нельзя отменить приход, если товар уже израсходован", blocked.status === 400, blocked);
const undo = await api("POST", `/api/sklad/documents/${sale.data.id}/cancel`, {}, a.token);
check("отмена продажи", undo.status === 200, undo);

check("чужие товары не видны", (await list("products", b.token)).length === 0);
check("чужие остатки не видны", (await list("stock", b.token)).length === 0);
const foreign = await api("POST", "/api/sklad/documents",
  { type: "receipt", date: "2026-01-10", warehouse: wh.id, lines: [] }, b.token);
check("чужой склад не принимается", foreign.status === 400, foreign);
const inject = await api("POST", "/api/collections/products/records", { org: a.org, name: "Чужой" }, b.token);
check("нельзя создать товар в чужой организации", inject.status >= 400, inject);
const direct = await api("POST", "/api/collections/stock/records",
  { org: a.org, warehouse: wh.id, product: p, qty: 1000 }, a.token);
check("остатки нельзя менять напрямую", direct.status >= 400, direct);
const moved = await api("PATCH", `/api/collections/products/records/${p}`, { org: b.org }, a.token);
check("нельзя перенести товар в другую организацию", moved.status >= 400, moved);

const staffPhone = "+9962" + stamp;
await api("POST", "/api/sklad/staff", { name: "Продавец", phone: staffPhone, password: "password123" }, a.token);
const staff = await api("POST", "/api/collections/users/auth-with-password", { identity: staffPhone, password: "password123" });
check("сотрудник входит", staff.status === 200 && staff.data.record.org === a.org, staff);
const no = await api("POST", `/api/sklad/documents/${r1.data.id}/cancel`, {}, staff.data.token);
check("сотрудник не отменяет проведение", no.status === 403, no);

// ---------- касса ----------
let uid = 0;
const sell = (body) => api("POST", "/api/sklad/checks",
  { uid: "c" + stamp + ++uid, date: "2026-01-11", lines: [{ product: p, qty: 2 }], ...body }, a.token);
check("без смены чек не пробить", (await sell({})).status === 400);
const opened = await api("POST", "/api/sklad/shift/open", { warehouse: wh.id, opening_cash: 500 }, a.token);
check("смена открыта", opened.status === 200, opened);
check("вторую смену не открыть", (await api("POST", "/api/sklad/shift/open", { warehouse: wh.id }, a.token)).status === 400);
const before = (await stock())[wh.id];
const c1 = await sell({ uid: "one" + stamp, pay_card: 80, received: 200, lines: [{ product: p, qty: 2, price: 1 }] });
const c1again = await sell({ uid: "one" + stamp, pay_card: 80, received: 200 });
const check1 = (await api("GET", `/api/collections/documents/records/${c1.data.id}`, null, a.token)).data;
check("чек: цена из карточки, оплата смешанная",
  check1.total === 180 && check1.pay_cash === 100 && check1.pay_card === 80 && check1.received === 200, check1);
check("повторная отправка не создаёт второй чек", c1again.data.id === c1.data.id && (await stock())[wh.id] === before - 2);
check("мало денег — отказ", (await sell({ received: 10 })).status === 400);
check("сверх остатка — отказ", (await sell({ lines: [{ product: p, qty: 1000 }] })).status === 400);
check("чек нельзя отменить", (await api("POST", `/api/sklad/documents/${c1.data.id}/cancel`, {}, a.token)).status === 400);
const back = (qty, id = "r" + ++uid) => api("POST", `/api/sklad/checks/${c1.data.id}/return`,
  { uid: id + stamp, date: "2026-01-11", method: "cash", lines: [{ product: p, qty }] }, a.token);
const ret = await back(1);
check("возврат 1 шт", ret.status === 200 && (await stock())[wh.id] === before - 1, ret);
check("вернуть больше купленного нельзя", (await back(2)).status === 400);
const foreignBack = await api("POST", `/api/sklad/checks/${c1.data.id}/return`,
  { uid: "f" + stamp, date: "2026-01-11", lines: [{ product: p, qty: 1 }] }, b.token);
check("чужой чек не вернуть", foreignBack.status === 400, foreignBack);
const now = (await api("GET", "/api/sklad/shift", null, a.token)).data;
check("итоги смены", now.totals.count === 1 && now.totals.expected_cash === 510 && now.totals.sale_card === 80, now);
const closed = await api("POST", "/api/sklad/shift/close", { closing_cash: 500 }, a.token);
check("смена закрыта, недостача 10", closed.status === 200 && closed.data.expected_cash - closed.data.closing_cash === 10, closed);
check("после закрытия смены нет", (await api("GET", "/api/sklad/shift", null, a.token)).data.shift === null);

// ---------- импорт из Excel ----------
const imp = (rows, more = {}, token = b.token) =>
  api("POST", "/api/sklad/import", { rows, date: "2026-01-12", ...more }, token);
const [bwh] = await list("warehouses", b.token);
const file = [
  { line: 2, name: "Сахар", barcode: "111", buy_price: "70,50", sale_price: "1 000", qty: "10" },
  { line: 3, name: "Соль", qty: "5" },
  { line: 4, name: "Мука", sale_price: "дорого" },
  { line: 5, name: "Сахар другой", barcode: "111" },
  { line: 6, barcode: "999" },
];
const dry = await imp(file, { warehouse: bwh.id, dry: true });
check("предпросмотр считает и ничего не пишет",
  dry.data.created === 2 && dry.data.errors.length === 3 && dry.data.noCost === 1 && (await list("products", b.token)).length === 0, dry);
const done = await imp(file, { warehouse: bwh.id });
const goods = Object.fromEntries((await list("products", b.token)).map((x) => [x.name, x]));
check("импорт: товары и цены", done.status === 200 && goods["Сахар"]?.buy_price === 70.5 && goods["Сахар"]?.sale_price === 1000, done);
check("импорт: остатки приходом", goods["Сахар"]?.cost === 70.5 && (await list("stock", b.token)).length === 2);
const again = await imp([{ name: "Сахар", barcode: "111", sale_price: "80", qty: "10", category: "Бакалея" }, { name: "  соль ", unit: "кг" }],
  { warehouse: bwh.id });
const after = Object.fromEntries((await list("products", b.token)).map((x) => [x.name, x]));
const rows = await list("stock", b.token);
check("повторный импорт обновляет и не удваивает остаток", again.data.updated === 2 && again.data.created === 0 &&
  again.data.skippedStock === 1 && rows.find((r) => r.product === goods["Сахар"].id).qty === 10, again);
check("категория из файла", after["Сахар"]?.category === "Бакалея", after);
check("пустые ячейки не затирают", after["Сахар"]?.buy_price === 70.5 && after["Сахар"]?.sale_price === 80, after);
check("чужой склад в импорте не принимается", (await imp([{ name: "X" }], { warehouse: wh.id })).status === 400);
const many = Array.from({ length: 3000 }, (_, i) => ({ name: "Товар " + i, barcode: "8" + i, buy_price: "10", qty: "1" }));
const started = Date.now();
const big = await imp(many, { warehouse: bwh.id });
check(`3000 строк за ${Math.round((Date.now() - started) / 1000)} с`, big.data.created === 3000 && big.data.stocked === 3000, big);

// ---------- долги ----------
const partner = async (name, kind) => (await api("POST", "/api/collections/counterparties/records",
  { org: a.org, name, kind }, a.token)).data.id;
const buyer = await partner("Азамат", "customer");
const vendor = await partner("Оптовик", "supplier");
const pay = (counterparty, amount, more = {}) => api("POST", "/api/sklad/payments",
  { uid: "p" + stamp + ++uid, counterparty, amount, method: "cash", date: "2026-01-13", ...more }, a.token);
const owed = async (id) => {
  const d = (await list("documents", a.token)).filter((x) => x.counterparty === id && x.status === "posted");
  const p = (await list("payments", a.token)).filter((x) => x.counterparty === id);
  return d.reduce((s, x) => s + (x.debt || 0), 0) - p.reduce((s, x) => s + x.amount, 0);
};
const buy = await doc("receipt", 20, 50, { counterparty: vendor, debt: 400 });
check("приход частично в долг", buy.status === 200 && (await owed(vendor)) === 400, buy);
check("долг больше суммы не принимается", (await doc("receipt", 1, 50, { counterparty: vendor, debt: 51 })).status === 400);
check("долг без контрагента не принимается", (await doc("receipt", 1, 50, { debt: 10 })).status === 400);
check("долг покупателя на приходе не принимается", (await doc("receipt", 1, 50, { counterparty: buyer, debt: 10 })).status === 400);

await api("POST", "/api/sklad/shift/open", { warehouse: wh.id, opening_cash: 100 }, a.token);
check("в долг без покупателя нельзя", (await sell({ debt: 180 })).status === 400);
const credit = await sell({ debt: 130, counterparty: buyer });
const creditDoc = (await api("GET", `/api/collections/documents/records/${credit.data.id}`, null, a.token)).data;
check("чек частично в долг", creditDoc.pay_cash === 50 && creditDoc.debt === 130 && (await owed(buyer)) === 130, creditDoc);
const giveBack = (method, qty = 1) => api("POST", `/api/sklad/checks/${credit.data.id}/return`,
  { uid: "g" + stamp + ++uid, date: "2026-01-13", method, lines: [{ product: p, qty }] }, a.token);
check("неоплаченное деньгами не вернуть", (await giveBack("cash")).status === 400);
const through = await pay(buyer, 30, { through_shift: true });
let t = (await api("GET", "/api/sklad/shift", null, a.token)).data.totals;
check("покупатель вернул долг в кассу", through.status === 200 && t.debt_in === 30 && t.expected_cash === 180, t);
check("из кассы не выдать больше, чем есть", (await pay(vendor, 181, { through_shift: true })).status === 400);
await pay(vendor, 150, { through_shift: true });
t = (await api("GET", "/api/sklad/shift", null, a.token)).data.totals;
check("поставщику заплатили из кассы", t.paid_out === 150 && t.expected_cash === 30 && (await owed(vendor)) === 250, t);
const writeoff = await giveBack("debt");
check("возврат списывает долг", writeoff.status === 200 && (await owed(buyer)) === 10, writeoff);
check("списать больше остатка долга по чеку нельзя", (await giveBack("debt")).status === 400);
await pay(buyer, 10, { method: "card" });
check("долг погашен", (await owed(buyer)) === 0);
const paidBack = await giveBack("card");
check("после оплаты долга деньги вернуть можно", paidBack.status === 200, paidBack);

const gone = await api("DELETE", `/api/collections/counterparties/records/${buyer}`, null, a.token);
check("контрагента с долгами не удалить", gone.status === 400, gone);
const turned = await api("PATCH", `/api/collections/counterparties/records/${buyer}`, { kind: "supplier" }, a.token);
check("вид контрагента с историей не меняется", turned.status === 400, turned);
check("чужие оплаты не видны", (await list("payments", b.token)).length === 0);
check("чужому долг не оплатить", (await api("POST", "/api/sklad/payments",
  { uid: "x" + stamp, counterparty: buyer, amount: 1, date: "2026-01-13" }, b.token)).status === 400);
check("сотрудник не удаляет оплату",
  (await api("DELETE", `/api/sklad/payments/${through.data.id}`, null, staff.data.token)).status === 403);
await api("POST", "/api/sklad/shift/close", { closing_cash: 30 }, a.token);
check("оплату из закрытой смены не удалить",
  (await api("DELETE", `/api/sklad/payments/${through.data.id}`, null, a.token)).status === 400);

// ---------- пароли ----------
const login = (identity, password) => api("POST", "/api/collections/users/auth-with-password", { identity, password });
const staffId = staff.data.record.id;
const change = (token, old, password) => api("POST", "/api/sklad/password", { old, password }, token);
check("неверный старый пароль", (await change(staff.data.token, "wrong-pass", "newpassword1")).status === 400);
check("короткий новый пароль", (await change(staff.data.token, "password123", "123")).status === 400);
check("сотрудник сменил пароль", (await change(staff.data.token, "password123", "newpassword1")).status === 200);
check("старый пароль не подходит", (await login(staffPhone, "password123")).status === 400);
const relogin = await login(staffPhone, "newpassword1");
check("вход с новым паролем", relogin.status === 200, relogin);
check("прежний вход не действует", (await change(staff.data.token, "newpassword1", "newpassword2")).status === 401);
const set = (id, token, password = "resetpass1") => api("POST", `/api/sklad/staff/${id}/password`, { password }, token);
check("сотрудник не задаёт чужой пароль", (await set(staffId, relogin.data.token)).status === 403);
check("чужой владелец не задаёт пароль", (await set(staffId, b.token)).status === 400);
const ownerId = (await list("users", a.token)).find((u) => u.role === "owner").id;
check("пароль владельца так не задать", (await set(ownerId, a.token)).status === 400);
check("владелец задал пароль сотруднику", (await set(staffId, a.token)).status === 200);
check("сотрудник входит с ним", (await login(staffPhone, "resetpass1")).status === 200);

// ---------- блокировка ----------
const worker = (await login(staffPhone, "resetpass1")).data.token;
await api("POST", "/api/sklad/shift/open", { warehouse: wh.id, opening_cash: 40 }, worker);
const left = (await list("shifts", a.token)).find((s) => s.status === "open" && s.cashier === staffId);
const block = (id, token, blocked = true) => api("POST", `/api/sklad/staff/${id}/block`, { blocked }, token);
check("сотрудник не блокирует", (await block(staffId, worker)).status === 403);
check("чужой владелец не блокирует", (await block(staffId, b.token)).status === 400);
check("владельца не заблокировать", (await block(ownerId, a.token)).status === 400);
check("сотрудник заблокирован", (await block(staffId, a.token)).status === 200);
check("заблокированный не входит", (await login(staffPhone, "resetpass1")).status >= 400);
check("прежний вход закрыт", (await api("GET", "/api/sklad/shift", null, worker)).status === 401);
check("новый пароль не снимает блокировку",
  (await set(staffId, a.token, "another-pass1")).status === 200 && (await login(staffPhone, "another-pass1")).status >= 400);
const closeIt = (token) => api("POST", `/api/sklad/shifts/${left.id}/close`, { closing_cash: 40 }, token);
check("чужой владелец не закроет смену", (await closeIt(b.token)).status === 400);
const shut = await closeIt(a.token);
check("владелец закрыл смену заблокированного", shut.status === 200 && shut.data.expected_cash === 40, shut);
check("разблокирован и входит", (await block(staffId, a.token, false)).status === 200 &&
  (await login(staffPhone, "another-pass1")).status === 200);

// ---------- возврат по себестоимости продажи ----------
const own = async (type, qty, price, product) => api("POST", "/api/sklad/documents",
  { type, date: "2026-02-01", warehouse: wh.id, lines: [{ product, qty, price }], post: true }, a.token);
const tea = (await api("POST", "/api/collections/products/records",
  { org: a.org, name: "Чай", barcode: "0460123", extra_barcodes: "777, 888;777", sale_price: 100 }, a.token)).data;
await own("receipt", 10, 40, tea.id);
await api("POST", "/api/sklad/shift/open", { warehouse: wh.id, opening_cash: 0 }, a.token);
const teaCheck = await sell({ date: "2026-02-01", lines: [{ product: tea.id, qty: 5 }], total: 500 });
await own("receipt", 5, 70, tea.id); // средняя: (5·40 + 5·70) / 10 = 55
const teaBack = await api("POST", `/api/sklad/checks/${teaCheck.data.id}/return`,
  { uid: "tb" + stamp, date: "2026-02-01", method: "cash", lines: [{ product: tea.id, qty: 5 }] }, a.token);
const teaCost = (await api("GET", `/api/collections/products/records/${tea.id}`, null, a.token)).data.cost;
check("возврат приходит по себестоимости продажи", teaBack.status === 200 && teaCost === 50, teaCost);
const report = (await api("GET", "/api/sklad/report?from=2026-02-01&to=2026-02-01", null, a.token)).data;
check("отчёт: полный возврат обнуляет выручку и прибыль",
  report.products[0]?.revenue === 0 && report.products[0]?.cost === 0 && report.days[0]?.checks === 1, report);

// ---------- штрихкоды ----------
check("другие штрихкоды без повторов", tea.extra_barcodes === "777 888", tea);
const dup = await api("POST", "/api/collections/products/records", { org: a.org, name: "Кофе", barcode: "888" }, a.token);
check("занятый штрихкод не принимается", dup.status === 400 && /Чай/.test(dup.data.message), dup);
check("нули в начале штрихкода не мешают", (await api("POST", "/api/collections/products/records",
  { org: a.org, name: "Кофе", barcode: "460123" }, a.token)).status === 400);
check("свой штрихкод сохраняется повторно", (await api("PATCH", `/api/collections/products/records/${tea.id}`,
  { barcode: "0460123", extra_barcodes: "777 888 999" }, a.token)).status === 200);
const viaExtra = await imp([{ name: "Чай листовой", barcode: "999" }], {}, a.token);
const teaNow = (await api("GET", `/api/collections/products/records/${tea.id}`, null, a.token)).data;
check("импорт находит товар по второму штрихкоду", viaExtra.data.updated === 1 && teaNow.barcode === "0460123", teaNow);

// ---------- касса: цены, внесение и изъятие ----------
const stale = await sell({ lines: [{ product: tea.id, qty: 1 }], total: 90 });
check("чек со старой ценой не проходит", stale.status === 400 && /Цены изменились/.test(stale.data.message), stale);
const again1 = await sell({ uid: "same" + stamp, lines: [{ product: tea.id, qty: 1 }], total: 100 });
const again2 = await sell({ uid: "same" + stamp, lines: [{ product: tea.id, qty: 2 }], total: 200 });
check("другой чек с тем же номером запроса не теряется молча", again1.status === 200 && again2.status === 400
  && again2.data.data.uid.code === "check_exists", again2);
await api("POST", `/api/sklad/checks/${again1.data.id}/return`, { uid: "sr" + stamp, date: "2026-01-11", method: "cash", lines: [{ product: tea.id, qty: 1 }] }, a.token);
const twin = { uid: "tw" + stamp, type: "receipt", date: "2026-02-02", warehouse: wh.id, lines: [{ product: tea.id, qty: 1, price: 1 }] };
check("повтор документа после обрыва связи не создаёт второй",
  (await api("POST", "/api/sklad/documents", twin, a.token)).data.id === (await api("POST", "/api/sklad/documents", twin, a.token)).data.id);
const cashOp = (kind, amount, id) => api("POST", "/api/sklad/shift/cash", { uid: id + stamp, kind, amount }, a.token);
await cashOp("in", 1000, "ci");
await cashOp("in", 1000, "ci");
check("изъять больше, чем есть, нельзя", (await cashOp("out", 1001, "co1")).status === 400);
await cashOp("out", 300, "co2");
const cashShift = (await api("GET", "/api/sklad/shift", null, a.token)).data;
check("внесение и изъятие в итогах смены", cashShift.totals.cash_in === 1000 && cashShift.totals.cash_out === 300
  && cashShift.totals.expected_cash === 700, cashShift.totals);
await api("POST", "/api/sklad/shift/close", { closing_cash: 700 }, a.token);
const past = await api("GET", `/api/sklad/shifts/${cashShift.shift.id}`, null, a.token);
check("отчёт по закрытой смене", past.data.totals?.expected_cash === 700 && past.data.shift.status === "closed", past);
check("чужая смена не видна", (await api("GET", `/api/sklad/shifts/${cashShift.shift.id}`, null, b.token)).status === 400);

// ---------- долги ----------
const debtRows = (await api("GET", "/api/sklad/debts", null, a.token)).data;
check("сводка долгов сходится с документами", debtRows.find((r) => r.id === vendor)?.left === (await owed(vendor)), debtRows);
check("чужие долги не видны", !(await api("GET", "/api/sklad/debts", null, b.token)).data.some((r) => r.id === vendor));

// ---------- защита (в демо без сервера её нет) ----------
if (!process.env.DEMO) {
  const from = (ip, path, options = {}) => fetch(URL_ + path, { ...options, headers: { "X-Forwarded-For": ip, "Content-Type": "application/json", ...options.headers } });
  const ip = "203.0.113." + (Number(stamp) % 250);
  const tries = [];
  for (let i = 0; i < 12; i++) tries.push((await from(ip, "/api/collections/users/auth-with-password",
    { method: "POST", body: JSON.stringify({ identity: staffPhone, password: "wrong" + i }) })).status);
  check("подбор пароля из интернета ограничен", tries.slice(0, 10).every((x) => x === 400) && tries[11] === 429, tries);
  check("панель PocketBase закрыта из интернета",
    (await from(ip, "/_/", { headers: { "Tailscale-Funnel-Request": "?1" } })).status === 404);
  const page = await fetch(URL_ + "/");
  check("браузер всегда проверяет новую версию сайта", page.headers.get("cache-control") === "no-cache", page.headers.get("cache-control"));
}

console.log(failed ? `Ошибок: ${failed}` : "Всё в порядке");
process.exit(failed ? 1 : 0);
