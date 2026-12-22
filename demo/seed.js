// Выдуманный магазин для демо: две недели работы, созданные через настоящую серверную логику.
export const OWNER = "+996700000001", SELLER = "+996700000002", PASSWORD = "demo12345";

// название, категория, единица, штрихкод, закупка, продажа, минимум, начальный остаток, как часто берут
const GOODS = [
  ["Молоко 2,5% 1 л", "Молочное", "шт", "4700001000018", 64, 82, 24, 150, 9], ["Кефир 500 мл", "Молочное", "шт", "4700001000025", 38, 50, 12, 90, 5],
  ["Сметана 20% 400 г", "Молочное", "шт", "4700001000032", 82, 105, 10, 50, 3], ["Масло сливочное 200 г", "Молочное", "шт", "4700001000049", 165, 205, 10, 40, 2],
  ["Хлеб белый", "Выпечка", "шт", "4700001000056", 21, 28, 15, 190, 10], ["Лепёшка", "Выпечка", "шт", "4700001000063", 18, 25, 10, 130, 7],
  ["Булочка с маком", "Выпечка", "шт", "4700001000070", 24, 35, 8, 70, 4], ["Сахар 1 кг", "Бакалея", "шт", "4700001000087", 76, 92, 15, 62, 4],
  ["Рис узгенский 1 кг", "Бакалея", "шт", "4700001000094", 118, 150, 10, 55, 3], ["Мука 2 кг", "Бакалея", "шт", "4700001000100", 112, 138, 8, 40, 2],
  ["Чай чёрный 100 г", "Чай и кофе", "шт", "4700001000117", 80, 110, 10, 30, 3], ["Сок яблочный 1 л", "Напитки", "шт", "4700001000124", 86, 115, 12, 48, 4],
  ["Лимонад 1,5 л", "Напитки", "шт", "4700001000131", 56, 78, 12, 75, 5], ["Вода 1,5 л", "Напитки", "шт", "4700001000148", 24, 38, 15, 110, 6],
  ["Кофе растворимый 95 г", "Чай и кофе", "шт", "4700001000155", 245, 310, 4, 18, 1], ["Макароны 400 г", "Бакалея", "шт", "4700001000162", 46, 62, 10, 60, 3],
  ["Масло подсолнечное 1 л", "Бакалея", "шт", "4700001000179", 138, 168, 8, 44, 3], ["Яблоки", "Фрукты и овощи", "кг", "", 65, 95, 8, 60, 4],
  ["Картофель", "Фрукты и овощи", "кг", "", 28, 42, 15, 120, 5], ["Помидоры", "Фрукты и овощи", "кг", "", 85, 125, 6, 45, 4],
  ["Печенье овсяное 300 г", "Сладости", "шт", "4700001000186", 58, 80, 8, 45, 3], ["Мыло хозяйственное", "Для дома", "шт", "4700001000193", 26, 38, 6, 35, 1],
];

export function seed(back, zakup, stampDay) {
  let random = 20261222;
  const rnd = (n) => { random = (random * 48271) % 2147483647; return random % n; };
  let token = "";
  const call = (method, path, body, as = token) => {
    const { status, body: result } = back.handle(method, path, { Authorization: as }, body);
    if (status >= 400) throw new Error(`Демо-данные: ${path}: ${JSON.stringify(result)}`);
    return result;
  };
  const post = (path, body, as) => call("POST", "/api/sklad/" + path, body, as);
  const add = (collection, body) => call("POST", `/api/collections/${collection}/records`, { org, ...body }).id;
  // Местный день и час как запись времени в базе.
  const at = (offset, hour, minute) => { const d = new Date(); d.setDate(d.getDate() + offset); d.setHours(hour, minute, rnd(60), 0); return new Date(Math.min(d, Date.now() - 60000)).toISOString().replace("T", " "); };
  const setTime = (id, time) => back.run("UPDATE documents SET created = ?, updated = ? WHERE id = ?", [time, time, id]);

  post("register", { org: "Магазин у дома", name: "Айбек", phone: OWNER, password: PASSWORD });
  const auth = back.login(OWNER);
  token = auth.token;
  const org = auth.record.org;
  post("staff", { name: "Назира", phone: SELLER, password: PASSWORD });
  const seller = back.login(SELLER).token;
  const main = call("GET", "/api/collections/warehouses/records").items[0].id;
  const back2 = add("warehouses", { name: "Склад во дворе", address: "ул. Токтогула, 1" });
  const supplier = add("counterparties", { kind: "supplier", name: "Ала-Тоо Дистрибьюшн", phone: "+996555100200" });
  const market = add("counterparties", { kind: "supplier", name: "Оптовик Дордой", phone: "+996555300400" });
  const buyers = [["Азамат", "+996700111222"], ["Гүлнара", "+996700333444"], ["Бакыт", ""]].map(([name, phone]) => add("counterparties", { kind: "customer", name, phone }));

  const goods = GOODS.map(([name, category, unit, barcode, buy, sale, min, start, weight]) => ({
    id: add("products", { name, category, unit, barcode, buy_price: buy, sale_price: sale, min_stock: min }), buy, sale, start, weight, unit, left: start,
  }));
  const document = (offset, hour, body) => setTime(post("documents", { date: stampDay(offset), warehouse: main, post: true, ...body }).id, at(offset, hour, rnd(60)));
  const lines = (list, key = "start") => list.map((g) => ({ product: g.id, qty: g[key], price: g.buy }));
  document(-13, 7, { type: "receipt", counterparty: supplier, lines: lines(goods.slice(0, 11)), debt: 18000 });
  document(-13, 7, { type: "receipt", counterparty: market, lines: lines(goods.slice(11)), debt: 9500 });

  const pool = goods.flatMap((g) => Array(g.weight).fill(g));
  const checks = (offset, count, as) => {
    for (let i = 0; i < count; i++) {
      const chosen = new Map();
      for (let k = 2 + rnd(4); k > 0; k--) {
        const g = pool[rnd(pool.length)], qty = g.unit === "кг" ? (5 + rnd(20)) / 10 : 1 + rnd(2);
        if (!chosen.has(g) && g.left - qty >= 2) chosen.set(g, qty);
      }
      if (!chosen.size) continue;
      const total = Math.round([...chosen].reduce((a, [g, qty]) => a + Math.round(g.sale * qty * 100) / 100, 0) * 100) / 100;
      const kind = rnd(12), body = { uid: `s${offset}-${i}`, date: stampDay(offset), lines: [...chosen].map(([g, qty]) => ({ product: g.id, qty })) };
      if (kind < 4) body.pay_card = total;
      else if (kind === 11) Object.assign(body, { debt: total, counterparty: buyers[rnd(3)] });
      else body.received = Math.ceil(total / 100) * 100;
      const { id } = post("checks", body, as);
      chosen.forEach((qty, g) => (g.left -= qty));
      setTime(id, offset ? at(offset, 8 + Math.floor(i * 12 / count), rnd(60)) : new Date(Date.now() - (count - i) * 9 * 60000).toISOString().replace("T", " "));
    }
  };
  for (let offset = -13; offset < 0; offset++) {
    post("shift/open", { warehouse: main, opening_cash: 1000 }, seller);
    checks(offset, 7 + rnd(6), seller);
    if (offset === -9) document(offset, 9, { type: "writeoff", note: "Истёк срок", lines: [{ product: goods[1].id, qty: 3 }] });
    const { shift, totals } = call("GET", "/api/sklad/shift", null, seller);
    const taken = Math.max(0, Math.floor((totals.expected_cash - 1000) / 100) * 100);
    if (taken) post("shift/cash", { uid: "out" + offset, kind: "out", amount: taken, note: "Выручка владельцу" }, seller);
    post("shift/close", { closing_cash: totals.expected_cash - taken - (offset === -4 ? 50 : 0) }, seller);
    back.run("UPDATE shifts SET created = ?, closed_at = ? WHERE id = ?", [at(offset, 7, 55), at(offset, 21, 5), shift.id]);
  }
  post("payments", { uid: "p1", counterparty: supplier, amount: 10000, method: "card", date: stampDay(-6), note: "Перевод" });
  post("payments", { uid: "p2", counterparty: market, amount: 9500, method: "cash", date: stampDay(-3) });
  document(-2, 12, { type: "transfer", to_warehouse: back2, lines: [{ product: goods[9].id, qty: 10 }, { product: goods[13].id, qty: 24 }] });

  post("zakup/connect", { phone: OWNER, password: PASSWORD });
  back.run("UPDATE zakup_links SET created = ?", [at(-13, 8, 0)]);
  // Один заказ уже доставлен и ждёт приёмки, второй приедет через минуту.
  const id = zakup.id;
  zakup.create({ id: id("demoorder1"), supplier: id("ala"), payment: "defer" },
    [{ product: id("juice"), qty: 2 }, { product: id("choco"), qty: 1 }, { product: id("butter"), qty: 1 }], -7200000, -600000);
  zakup.create({ id: id("demoorder2"), supplier: id("sut"), payment: "now" }, [{ product: id("kefir"), qty: 30 }, { product: id("cheese"), qty: 4.5 }], -3600000, 60000);

  // Смена владельца открыта: можно сразу продавать.
  post("shift/open", { warehouse: main, opening_cash: 2000 });
  back.run("UPDATE shifts SET created = ? WHERE status = 'open'", [new Date(Date.now() - 80 * 60000).toISOString().replace("T", " ")]);
  checks(0, 6, token);
  back.changed();
}
