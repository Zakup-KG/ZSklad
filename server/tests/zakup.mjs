// Проверка связи с Zakup.KG на настоящем сервере Zakup.KG (чистая тестовая база!).
//   PB_URL — сервер склада, запущенный с ZAKUP_URL; ZAKUP_URL, ZAKUP_SU_EMAIL, ZAKUP_SU_PASSWORD — сервер Zakup.KG.
const SKLAD = process.env.PB_URL || "http://127.0.0.1:8090";
const ZAKUP = process.env.ZAKUP_URL;
let failed = 0;
function check(name, ok, extra) {
  console.log((ok ? "ok   " : "FAIL ") + name + (ok ? "" : " " + JSON.stringify(extra)));
  if (!ok) failed++;
}
const client = (base) => async (method, path, body, token) => {
  const res = await fetch(base + path, {
    method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: token } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, data: await res.json().catch(() => ({})) };
};
const s = client(SKLAD), z = client(ZAKUP);
const items = async (api, collection, token, query = "") =>
  (await api("GET", `/api/collections/${collection}/records?perPage=200${query}`, null, token)).data.items || [];
const stamp = String(Date.now()).slice(-7);
const newId = () => ("t" + Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2) + "0".repeat(15)).slice(0, 15);
const PASS = "password123";

// ---------- Zakup.KG: поставщик, два магазина, товары ----------
const su = (await z("POST", "/api/collections/_superusers/auth-with-password",
  { identity: process.env.ZAKUP_SU_EMAIL, password: process.env.ZAKUP_SU_PASSWORD })).data.token;
const qr = (await items(z, "settings", su)).find((r) => r.key === "qr_delivery");
if (qr) await z("PATCH", "/api/collections/settings/records/" + qr.id, { enabled: false }, su);
let n = 10;
async function company(role, name) {
  const phone = "+9967" + stamp + n;
  await z("POST", "/api/collections/users/records", { phone, name: name + " владелец", role, password: PASS, passwordConfirm: PASS });
  const login = async () => (await z("POST", "/api/collections/users/auth-with-password", { identity: phone, password: PASS })).data.token;
  const { data } = await z("POST", "/api/collections/companies/records",
    { type: role, name, inn: ("1" + stamp + n++).padEnd(14, "0"), address: "Бишкек" }, await login());
  await z("PATCH", "/api/collections/companies/records/" + data.id, { status: "active" }, su);
  return { phone, id: data.id, name, token: await login() };
}
const supplier = await company("supplier", "Дистрибьютор " + stamp);
const shop = await company("shop", "Магазин " + stamp);
const other = await company("shop", "Другой магазин " + stamp);
const category = (await items(z, "categories", supplier.token))[0];
const product = async (data) => (await z("POST", "/api/collections/products/records",
  { supplier: supplier.id, category: category.id, in_stock: true, pack_type: "piece", ...data }, supplier.token)).data;
const CODE = "4701" + stamp + "01";
const zMilk = await product({ name: "Молоко 3,2%", volume: 1, volume_unit: "l", pack_type: "box", pack_qty: 12, price: 1000, barcode: CODE });
const zKefir = await product({ name: "Кефир", volume: 500, volume_unit: "ml", price: 45.5 });
const zCheese = await product({ name: "Сыр", pack_type: "kg", price: 600 });
const zGum = await product({ name: "Жвачка", pack_type: "block", price: 300 }); // в блоке не указано, сколько штук
async function order(lines, payment = "now") {
  const id = newId();
  await z("POST", "/api/batch", { requests: [
    { method: "POST", url: "/api/collections/orders/records", body: { id, shop: shop.id, supplier: supplier.id, payment } },
    ...lines.map(([p, qty]) => ({ method: "POST", url: "/api/collections/order_items/records", body: { order: id, product: p.id, qty } })),
  ] }, shop.token);
  return id;
}
const move = (id, status) => z("PATCH", "/api/collections/orders/records/" + id, { status }, supplier.token);
async function deliver(id) {
  await move(id, "in_work");
  const res = await move(id, "delivered");
  if (res.status !== 200) check("заказ доставлен в Zakup.KG", false, res);
}

// ---------- подключение ----------
const early = await order([[zKefir, 1]]);
await deliver(early);
const phone = "+9966" + stamp + "1";
await s("POST", "/api/sklad/register", { org: "Склад", name: "Хозяин", phone, password: PASS });
const auth = (await s("POST", "/api/collections/users/auth-with-password", { identity: phone, password: PASS })).data;
const t = auth.token, org = auth.record.org;
await s("POST", "/api/sklad/staff", { name: "Продавец", phone: "+9966" + stamp + "2", password: PASS }, t);
const staff = (await s("POST", "/api/collections/users/auth-with-password", { identity: "+9966" + stamp + "2", password: PASS })).data.token;
const wh = (await items(s, "warehouses", t))[0].id;
const connect = (who, password = PASS, token = t) => s("POST", "/api/sklad/zakup/connect", { phone: who.phone, password }, token);

check("без подключения — понятная ошибка", /подключите/.test((await s("GET", "/api/sklad/zakup/orders", null, t)).data.message));
check("неверный пароль Zakup.KG", (await connect(shop, "wrong-password")).status === 400);
check("поставщика не подключить", /магазина/.test((await connect(supplier)).data.message));
check("сотрудник не подключает", (await connect(shop, PASS, staff)).status === 403);
const connected = await connect(shop);
const state = (await s("GET", "/api/sklad/zakup", null, t)).data;
check("магазин подключён", connected.status === 200 && state.connected && state.company === shop.name, state);
check("ключ входа не отдаётся", !JSON.stringify(state).includes("token")
  && (await s("GET", "/api/collections/zakup_links/records", null, t)).status === 403);
const all = async (token = t) => (await s("GET", "/api/sklad/zakup/orders", null, token)).data;
const first = await all();
check("доставленное до подключения не ждёт приёмки", first.length === 1 && first[0].old && !first[0].waiting, first);

// ---------- заказ из склада ----------
const milk = (await s("POST", "/api/collections/products/records",
  { org, name: "Молоко наше", barcode: "0" + CODE, min_stock: 10, sale_price: 95 }, t)).data;
const bread = (await s("POST", "/api/collections/products/records", { org, name: "Хлеб", min_stock: 5 }, t)).data;
const offers = (await s("POST", "/api/sklad/zakup/offers", { products: [milk.id, bread.id] }, t)).data;
check("товар найден в Zakup.KG по штрихкоду, цена за штуку", offers[milk.id]?.[0]?.id === zMilk.id
  && offers[milk.id][0].factor === 12 && offers[milk.id][0].each === 83.33 && offers[bread.id].length === 0, offers);
const placed = { id: newId(), supplier: supplier.id, payment: "defer", items: [{ product: zMilk.id, qty: 2 }, { product: zKefir.id, qty: 10 }] };
check("сотрудник не заказывает", (await s("POST", "/api/sklad/zakup/orders", placed, staff)).status === 403);
const sent = await s("POST", "/api/sklad/zakup/orders", placed, t);
const twice = await s("POST", "/api/sklad/zakup/orders", placed, t);
const inZakup = (await items(z, "orders", shop.token)).filter((o) => o.id === placed.id);
check("заказ дошёл до Zakup.KG один раз", sent.status === 200 && twice.data.number === sent.data.number
  && inZakup.length === 1 && inZakup[0].total === 2455 && inZakup[0].payment === "defer", { sent, twice, inZakup });
await z("PATCH", "/api/collections/products/records/" + zGum.id, { in_stock: false }, supplier.token);
const refused = await s("POST", "/api/sklad/zakup/orders", { ...placed, id: newId(), items: [{ product: zGum.id, qty: 1 }] }, t);
check("отказ Zakup.KG показан его словами", refused.status === 400 && /нет в каталоге/.test(refused.data.message), refused);
await z("PATCH", "/api/collections/products/records/" + zGum.id, { in_stock: true }, supplier.token);

// ---------- приёмка в долг ----------
const accept = (id, body, token = t) => s("POST", `/api/sklad/zakup/orders/${id}/accept`, { date: "2026-04-01", warehouse: wh, ...body }, token);
check("недоставленный заказ не принять", /не доставлен/.test((await accept(placed.id, { payment: "debt", lines: [] })).data.message));
await deliver(placed.id);
const waiting = (await all()).find((o) => o.id === placed.id);
check("доставленный заказ ждёт приёмки", waiting.waiting === true && waiting.supplier === supplier.name, waiting);
const detail = (await s("GET", "/api/sklad/zakup/orders/" + placed.id, null, t)).data;
const [lMilk, lKefir] = ["Молоко 3,2% 1 л", "Кефир 500 мл"].map((x) => detail.items.find((i) => i.name === x));
check("строки: молоко узнано по штрихкоду, кефир новый", lMilk?.product === milk.id && lMilk.factor === 12
  && lKefir?.product === "" && lKefir.factor === 1 && lKefir.category === category.name, detail);
const bad = await accept(placed.id, { payment: "debt", lines: [{ item: lMilk.id, qty: 2, factor: 0, product: milk.id }] });
check("без количества в упаковке не принять", bad.status === 400, bad);
const done = await accept(placed.id, { payment: "debt", lines: [
  { item: lMilk.id, qty: 2, factor: 12, product: milk.id, sale_price: "99" },
  { item: lKefir.id, qty: 9, factor: 1, sale_price: "60", price: 1 }, // одного не привезли; цену из браузера не берём
] }, staff);
const goods = Object.fromEntries((await items(s, "products", t)).map((p) => [p.name, p]));
const stock = async () => Object.fromEntries((await items(s, "stock", t)).map((r) => [r.product, r.qty]));
let have = await stock();
check("приход: коробки пересчитаны в штуки", done.status === 200 && have[milk.id] === 24 && goods["Молоко наше"].cost === 83.3333
  && goods["Молоко наше"].sale_price === 99, { done, have, milk: goods["Молоко наше"] });
check("новый товар создан из Zakup.KG", have[goods["Кефир 500 мл"]?.id] === 9 && goods["Кефир 500 мл"].cost === 45.5
  && goods["Кефир 500 мл"].sale_price === 60 && goods["Кефир 500 мл"].category === category.name, goods["Кефир 500 мл"]);
const doc = (await s("GET", `/api/collections/documents/records/${done.data.id}`, null, t)).data;
check("сумма прихода сходится с заказом без недостачи, долг поставщику", doc.total === 2409.5 && doc.debt === 2409.5, doc);
check("повторная приёмка не создаёт второй приход", (await accept(placed.id, { payment: "debt", lines: [] })).data.id === done.data.id);

// ---------- погашение долга ----------
await z("PATCH", "/api/collections/orders/records/" + placed.id, { paid: true }, supplier.token);
const toPay = (await all()).find((o) => o.id === placed.id);
check("оплата, отмеченная в Zakup.KG, предлагается к записи", toPay.pay === 2409.5, toPay);
await s("POST", "/api/sklad/payments", { uid: "zkg-pay:" + placed.id, counterparty: toPay.counterparty, amount: toPay.pay, method: "cash", date: "2026-04-02" }, t);
check("после записи больше не предлагается", (await all()).find((o) => o.id === placed.id).pay === 0);

// ---------- второй заказ: соответствия запомнились, оплата из кассы ----------
const second = await order([[zKefir, 4], [zCheese, 2.5], [zGum, 1]]);
await deliver(second);
await z("PATCH", "/api/collections/products/records/" + zKefir.id, { in_stock: false }, supplier.token);
const d2 = (await s("GET", "/api/sklad/zakup/orders/" + second, null, t)).data;
const line = (name) => d2.items.find((i) => i.name.startsWith(name));
check("товар узнан, даже если его карточки уже нет в каталоге", line("Кефир").product === goods["Кефир 500 мл"].id, d2.items);
check("блок без количества штук требует уточнить", line("Жвачка").factor === 0, d2.items);
const lines2 = [
  { item: line("Кефир").id, qty: 4, factor: 1, product: line("Кефир").product },
  { item: line("Сыр").id, qty: 2.5, factor: 1 },
  { item: line("Жвачка").id, qty: 1, factor: 30 },
];
await s("POST", "/api/sklad/shift/open", { warehouse: wh, opening_cash: 1000 }, t);
const before = (await items(s, "products", t)).length;
const poor = await accept(second, { payment: "shift", lines: lines2 });
check("не хватает денег в кассе — ничего не сохранено", poor.status === 400 && (await items(s, "products", t)).length === before
  && !(await all()).find((o) => o.id === second).receipt, poor);
await s("POST", "/api/sklad/shift/cash", { uid: "in" + stamp, kind: "in", amount: 1500 }, t);
const rich = await accept(second, { payment: "shift", lines: lines2 });
const shift = (await s("GET", "/api/sklad/shift", null, t)).data.totals;
const names = Object.fromEntries((await items(s, "products", t)).map((p) => [p.name, p]));
have = await stock();
check("оплата из кассы: 1982 сом, долга нет", rich.status === 200 && shift.paid_out === 1982 && shift.expected_cash === 518
  && (await s("GET", "/api/sklad/debts", null, t)).data[0].left === 0, { rich, shift });
check("весовой товар и пересчёт блока", have[names["Сыр"].id] === 2.5 && names["Сыр"].unit === "кг"
  && have[names["Жвачка"].id] === 30 && names["Жвачка"].cost === 10, names);
check("поставщик один", (await items(s, "counterparties", t)).length === 1);

// ---------- не принимать; чужие данные ----------
const third = await order([[zCheese, 1]]);
await deliver(third);
await s("POST", `/api/sklad/zakup/orders/${third}/skip`, { skip: true }, t);
check("отложенный заказ не ждёт приёмки", !(await all()).find((o) => o.id === third).waiting);
const reg = await s("POST", "/api/sklad/zakup/register", { phone: other.phone, password: PASS });
const theirs = (await s("POST", "/api/collections/users/auth-with-password", { identity: other.phone, password: PASS })).data;
check("склад создан по аккаунту Zakup.KG", reg.status === 200 && theirs.token
  && (await s("GET", "/api/sklad/zakup", null, theirs.token)).data.company === other.name, reg);
check("повторная регистрация не проходит", /уже зарегистрирован/.test((await s("POST", "/api/sklad/zakup/register", { phone: other.phone, password: PASS })).data.message));
check("чужие заказы не видны", (await all(theirs.token)).length === 0
  && (await s("GET", "/api/sklad/zakup/orders/" + third, null, theirs.token)).status === 400
  && (await accept(third, { payment: "debt", lines: [] }, theirs.token)).status === 400);
await s("DELETE", "/api/sklad/zakup", null, t);
check("после отключения приходы остаются", (await s("GET", "/api/sklad/zakup", null, t)).data.connected === false
  && (await s("GET", `/api/collections/documents/records/${done.data.id}`, null, t)).status === 200);

console.log(failed ? `Ошибок: ${failed}` : "Связь с Zakup.KG в порядке");
process.exit(failed ? 1 : 0);
