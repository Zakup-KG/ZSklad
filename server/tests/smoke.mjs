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
const again = await imp([{ name: "Сахар", barcode: "111", sale_price: "80", qty: "10" }, { name: "  соль ", unit: "кг" }],
  { warehouse: bwh.id });
const after = Object.fromEntries((await list("products", b.token)).map((x) => [x.name, x]));
const rows = await list("stock", b.token);
check("повторный импорт обновляет и не удваивает остаток", again.data.updated === 2 && again.data.created === 0 &&
  again.data.skippedStock === 1 && rows.find((r) => r.product === goods["Сахар"].id).qty === 10, again);
check("пустые ячейки не затирают", after["Сахар"]?.buy_price === 70.5 && after["Сахар"]?.sale_price === 80, after);
check("чужой склад в импорте не принимается", (await imp([{ name: "X" }], { warehouse: wh.id })).status === 400);
const many = Array.from({ length: 3000 }, (_, i) => ({ name: "Товар " + i, barcode: "8" + i, buy_price: "10", qty: "1" }));
const started = Date.now();
const big = await imp(many, { warehouse: bwh.id });
check(`3000 строк за ${Math.round((Date.now() - started) / 1000)} с`, big.data.created === 3000 && big.data.stocked === 3000, big);

console.log(failed ? `Ошибок: ${failed}` : "Всё в порядке");
process.exit(failed ? 1 : 0);
