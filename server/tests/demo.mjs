// Проверка демо для GitHub Pages (папка demo/): данные магазина создаются, а основные сценарии проходят так же, как на
// сервере. Сервер не нужен: node tests/demo.mjs
import fs from "node:fs";
import { createRequire } from "node:module";
import { MIGRATIONS, MODULES, ROUTES } from "../../demo/files.js";
import { createBackend } from "../../demo/backend.js";
import { createZakup } from "../../demo/zakup.js";
import { seed, OWNER } from "../../demo/seed.js";

const root = new URL("../../", import.meta.url);
const read = (path) => fs.readFileSync(new URL(path, root), "utf8");
const names = (dir) => fs.readdirSync(new URL(dir, root)).sort();
const same = (a, b) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());
const stop = (text) => { console.log("FAIL " + text); process.exit(1); };
if (!same(MIGRATIONS, names("server/pb_migrations"))) stop("добавьте новую миграцию в demo/files.js");
if (!same([...MODULES, ...ROUTES, "security.pb.js"], names("server/pb_hooks"))) stop("добавьте новый файл pb_hooks в demo/files.js");

const require = createRequire(import.meta.url);
const SQL = await require("../../demo/vendor/sql-wasm.js")();
const sources = {
  migrations: MIGRATIONS.map((f) => read("server/pb_migrations/" + f)), routes: ROUTES.map((f) => read("server/pb_hooks/" + f)),
  modules: Object.fromEntries(MODULES.map((f) => [f, read("server/pb_hooks/" + f)])),
};
const day = (offset) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);

// ---------- данные магазина и круг «заказ → доставка → приёмка» ----------
const zakup = createZakup();
const shop = createBackend({ SQL, sources, env: { ZAKUP_URL: "demo" }, send: zakup.send });
seed(shop, zakup, day);
const { token } = shop.login(OWNER);
const call = (method, path, body) => shop.handle(method, "/api/sklad/" + path, { Authorization: token }, body).body;
const report = call("GET", `report?from=${day(-13)}&to=${day(0)}`);
const waiting = () => call("GET", "zakup/orders").filter((o) => o.waiting);
if (report.days.length !== 14 || !(report.days.at(-1).revenue > 0)) stop("в демо нет продаж за 14 дней");
if (waiting().length !== 1) stop("в демо должен ждать приёмки один заказ");
const low = shop.rows("SELECT p.id FROM products p WHERE min_stock > (SELECT SUM(qty) FROM stock WHERE product = p.id)").map((r) => r.id);
const offers = call("POST", "zakup/offers", { products: low });
const [, [offer]] = Object.entries(offers).find(([, list]) => list.length) || stop("в демо нечего заказать");
const id = "democheck000001";
call("POST", "zakup/orders", { id, supplier: offer.supplier, payment: "defer", items: [{ product: offer.id, qty: 2 }] });
zakup.state.orders[0].accept = zakup.state.orders[0].arrive = Date.now() - 1;
if (!waiting().some((o) => o.id === id)) stop("отправленный заказ не доставлен");
const [item] = call("GET", "zakup/orders/" + id).items;
const warehouse = shop.rows("SELECT id FROM warehouses LIMIT 1")[0].id;
const accepted = call("POST", `zakup/orders/${id}/accept`, { date: day(0), warehouse, payment: "debt", lines: [{ item: item.id, product: item.product, qty: 2, factor: item.factor }] });
if (!accepted.id || waiting().some((o) => o.id === id)) stop("заказ не принят: " + JSON.stringify(accepted));
console.log("ok   данные демо-магазина и круг закупа");

// ---------- основные сценарии на чистой базе ----------
const clean = createBackend({ SQL, sources, send: () => ({ statusCode: 500, json: {} }) });
globalThis.fetch = async (url, options = {}) => {
  const { status, body } = clean.handle(options.method || "GET", url, options.headers, options.body ? JSON.parse(options.body) : null);
  return { status, json: async () => body, headers: { get: () => null } };
};
process.env.DEMO = "1";
await import("./smoke.mjs");
