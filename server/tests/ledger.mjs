// Случайная проверка учёта: много документов подряд с отменами, затем остатки и себестоимость сверяются
// с независимым пересчётом по движениям. node tests/ledger.mjs [сколько документов]
const URL_ = process.env.PB_URL || "http://127.0.0.1:8090";
const COUNT = Number(process.argv[2] || 250);
let seed = Number(process.env.SEED || Date.now() % 1e6) || 1;
const rnd = (n) => { seed = (seed * 48271) % 2147483647; return seed % n; };
console.log("SEED=" + seed);

async function api(method, path, body, token) {
  const res = await fetch(URL_ + path, {
    method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: token } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, data: await res.json().catch(() => ({})) };
}
const phone = "+9965" + String(Date.now()).slice(-8);
await api("POST", "/api/sklad/register", { org: "Проверка учёта", name: "Тест", phone, password: "password123" });
const { token, record } = (await api("POST", "/api/collections/users/auth-with-password", { identity: phone, password: "password123" })).data;
const post = (path, body) => api("POST", path, body, token);
async function list(collection, sort = "") {
  const items = [];
  for (let page = 1; ; page++) {
    const { data } = await api("GET", `/api/collections/${collection}/records?perPage=1000&page=${page}&sort=${sort}`, null, token);
    items.push(...data.items);
    if (page >= data.totalPages) return items;
  }
}
await post("/api/collections/warehouses/records", { org: record.org, name: "Второй" });
const warehouses = (await list("warehouses")).map((w) => w.id);
const products = [];
for (let i = 0; i < 4; i++) {
  products.push((await post("/api/collections/products/records", { org: record.org, name: "Товар " + i, sale_price: 100 })).data.id);
}
await post("/api/sklad/shift/open", { warehouse: warehouses[0], opening_cash: 100000 });

const done = [], checks = [];
const stats = { ok: 0, refused: 0, cancelled: 0 };
for (let i = 0; i < COUNT; i++) {
  const kind = ["receipt", "receipt", "receipt", "sale", "check", "check", "writeoff", "transfer", "inventory", "return", "cancel"][rnd(11)];
  const lines = products.filter(() => rnd(2)).map((product) => ({ product, qty: (1 + rnd(20000)) / 1000, price: rnd(20000) / 100 }));
  if (!lines.length) continue;
  let res;
  if (kind === "cancel") {
    if (!done.length) continue;
    const [id] = done.splice(rnd(done.length), 1);
    res = await post(`/api/sklad/documents/${id}/cancel`);
    if (res.status === 200) stats.cancelled++; else done.push(id);
  } else if (kind === "check") {
    res = await post("/api/sklad/checks", { uid: "k" + i, date: "2026-03-01", lines });
    if (res.status === 200) checks.push({ id: res.data.id, lines });
  } else if (kind === "return") {
    if (!checks.length) continue;
    const check = checks[rnd(checks.length)];
    res = await post(`/api/sklad/checks/${check.id}/return`, { uid: "r" + i, date: "2026-03-01", method: "cash",
      lines: check.lines.slice(0, 1).map((l) => ({ product: l.product, qty: Math.ceil(l.qty * 300) / 1000 })) });
  } else {
    const wh = warehouses[rnd(2)];
    res = await post("/api/sklad/documents", { type: kind, date: "2026-03-01", warehouse: wh,
      to_warehouse: kind === "transfer" ? warehouses.find((w) => w !== wh) : "", lines, post: true });
    if (res.status === 200) done.push(res.data.id);
  }
  if (res.status >= 500) { console.log("FAIL ошибка сервера", kind, res); process.exit(1); }
  stats[res.status === 200 ? "ok" : "refused"]++;
}

// Независимый пересчёт по движениям.
const round = (v, d) => Math.round(v * 10 ** d) / 10 ** d;
const moves = (await list("stock_moves", "seq,@rowid"));
const docs = new Map((await list("documents")).map((d) => [d.id, d]));
const stock = await list("stock");
let failed = 0;
for (const p of await list("products")) {
  let total = 0, cost = 0;
  const by = {}, sold = {};
  for (const m of moves.filter((x) => x.product === p.id)) {
    let expected = cost;
    if (m.kind === "receipt" || m.kind === "return") {
      const incoming = m.kind === "receipt" ? m.price : sold[docs.get(m.document).source];
      cost = round(total > 0 ? (total * cost + m.qty * incoming) / (total + m.qty) : incoming, 4);
      expected = m.kind === "return" ? incoming : cost;
    }
    if (m.kind === "sale") sold[m.document] = cost;
    if (m.cost !== expected) { failed++; console.log("FAIL себестоимость движения", p.name, m.kind, m.cost, expected); }
    total = round(total + m.qty, 3);
    by[m.warehouse] = round((by[m.warehouse] || 0) + m.qty, 3);
  }
  if (p.cost !== cost) { failed++; console.log("FAIL себестоимость товара", p.name, p.cost, cost); }
  for (const wh of warehouses) {
    const qty = stock.find((s) => s.product === p.id && s.warehouse === wh)?.qty || 0;
    if (qty !== (by[wh] || 0) || qty < 0) { failed++; console.log("FAIL остаток", p.name, qty, by[wh]); }
  }
}
console.log(JSON.stringify(stats), "движений:", moves.length);
console.log(failed ? "Ошибок: " + failed : "Учёт сходится");
process.exit(failed ? 1 : 0);
