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

console.log(failed ? `Ошибок: ${failed}` : "Всё в порядке");
process.exit(failed ? 1 : 0);
