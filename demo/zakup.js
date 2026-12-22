// Выдуманный Zakup.KG для демо: каталог трёх поставщиков и заказы магазина. Отвечает на те же запросы, что и настоящий.
// Отправленный заказ «едет» сам: через 8 секунд поставщик его принимает, через 25 — он доставлен.
const pad = (text) => (text + "0".repeat(15)).slice(0, 15);
const SHOP = pad("shop"), USER = pad("user");
const suppliers = [["ala", "Ала-Тоо Дистрибьюшн"], ["sut", "Сүт Плюс"], ["opt", "Оптовик Дордой"]].map(([id, name]) => ({ id: pad(id), name }));
const by = (key) => suppliers.find((s) => s.id === pad(key));

// ключ, поставщик, название, категория, объём, ед., упаковка, штук, цена, штрихкод
const PRODUCTS = [
  ["milk1", "ala", "Молоко 2,5%", "Молочные продукты", 1, "l", "box", 12, 744, "4700001000018"],
  ["milk2", "sut", "Молоко 2,5%", "Молочные продукты", 1, "l", "piece", 0, 65, "4700001000018"],
  ["kefir", "sut", "Кефир", "Молочные продукты", 500, "ml", "piece", 0, 38, "4700001000025"],
  ["smet", "sut", "Сметана 20%", "Молочные продукты", 400, "g", "piece", 0, 82, "4700001000032"],
  ["butter", "ala", "Масло сливочное", "Молочные продукты", 200, "g", "box", 20, 3300, "4700001000049"],
  ["bread", "opt", "Хлеб белый", "Хлеб и выпечка", 0, "", "piece", 0, 21, "4700001000056"],
  ["tea1", "opt", "Чай чёрный", "Чай и кофе", 100, "g", "block", 10, 780, "4700001000117"],
  ["tea2", "ala", "Чай чёрный", "Чай и кофе", 100, "g", "piece", 0, 84, "4700001000117"],
  ["sugar", "opt", "Сахар", "Бакалея", 1, "kg", "box", 10, 760, "4700001000087"],
  ["rice", "opt", "Рис узгенский", "Бакалея", 1, "kg", "piece", 0, 118, "4700001000094"],
  ["juice", "ala", "Сок яблочный", "Напитки", 1, "l", "box", 12, 1020, "4700001000124"],
  ["lemon", "opt", "Лимонад", "Напитки", 1.5, "l", "block", 6, 330, "4700001000131"],
  ["cheese", "sut", "Сыр Голландский", "Молочные продукты", 0, "", "kg", 0, 610, ""],
  ["choco", "ala", "Шоколад молочный", "Снеки и сладости", 90, "g", "box", 24, 1680, "4700001000201"],
].map(([id, supplier, name, category, volume, volume_unit, pack_type, pack_qty, price, barcode]) => ({
  id: pad(id), supplier: by(supplier).id, name, volume, volume_unit, pack_type, pack_qty, price, barcode, in_stock: true,
  expand: { supplier: by(supplier), category: { name: category } },
}));
const UNIT = { piece: "шт", box: "кор", block: "бл", kg: "кг" };
const VOLUME = { ml: "мл", l: "л", g: "г", kg: "кг" };
const stamp = (ms) => new Date(ms).toISOString().replace("T", " ");

export function createZakup(saved) {
  const state = saved || { number: 2140, orders: [] };

  // Время идёт: заказы принимают и доставляют.
  function tick() {
    state.orders.forEach((o) => {
      if (o.status === "new" && Date.now() > o.accept) { o.status = "in_work"; o.delivery_date = stamp(o.arrive); }
      if (o.status === "in_work" && Date.now() > o.arrive) {
        o.status = "delivered";
        o.delivered_at = stamp(o.arrive);
        o.paid = o.payment === "now";
      }
    });
  }
  function create(order, items, accept = 8000, arrive = 25000) {
    const lines = items.map((item, i) => {
      const p = PRODUCTS.find((x) => x.id === item.product);
      return {
        id: pad("i" + order.id.slice(0, 9) + String(i).padStart(3, "0")), order: order.id, product: p.id, name: p.name, price: p.price, qty: item.qty,
        unit: UNIT[p.pack_type], volume_text: p.volume ? `${p.volume} ${VOLUME[p.volume_unit]}` : "",
      };
    });
    const now = Date.now();
    state.orders.unshift({
      id: order.id, shop: SHOP, supplier: order.supplier, payment: order.payment || "now", number: ++state.number, status: "new", paid: false,
      total: Math.round(lines.reduce((a, l) => a + l.price * l.qty, 0) * 100) / 100, created: stamp(now), delivery_date: "", delivered_at: "",
      reject_comment: "", accept: now + accept, arrive: now + arrive, lines,
    });
  }
  const view = ({ lines, accept, arrive, ...o }) => ({ ...o, expand: { supplier: suppliers.find((s) => s.id === o.supplier) } });
  const ok = (json) => ({ statusCode: 200, json });
  const missing = { statusCode: 404, json: { message: "The requested resource wasn't found.", data: {} } };

  function send(method, url, body) {
    tick();
    const { pathname: path, searchParams } = new URL(url.replace(/^demo/, "http://demo"));
    const filter = searchParams.get("filter") || "", id = path.split("/")[5];
    if (path.endsWith("/auth-with-password")) {
      return ok({ token: "demo", record: { id: USER, role: "shop", company: SHOP, name: "Айбек", phone: body.identity } });
    }
    if (path.endsWith("/auth-refresh")) return ok({ token: "demo", record: { id: USER } });
    if (path.startsWith("/api/collections/companies/")) return ok({ id: SHOP, name: "Магазин у дома", address: "Бишкек, ул. Токтогула, 1" });
    if (path === "/api/batch") {
      const [order, ...items] = body.requests.map((r) => r.body);
      if (!state.orders.some((o) => o.id === order.id)) create(order, items);
      return ok([]);
    }
    if (path === "/api/collections/orders/records") return ok({ items: state.orders.map(view) });
    if (path.startsWith("/api/collections/orders/records/")) {
      const order = state.orders.find((o) => o.id === id);
      return order ? ok(view(order)) : missing;
    }
    if (path === "/api/collections/order_items/records") {
      const order = state.orders.find((o) => filter.includes(o.id));
      return ok({ items: (order?.lines || []).map((l) => ({ ...l, expand: { product: PRODUCTS.find((p) => p.id === l.product) } })) });
    }
    if (path === "/api/collections/products/records") {
      const wanted = [...filter.matchAll(/(barcode|id) = "([^"]*)"/g)];
      return ok({ items: PRODUCTS.filter((p) => wanted.some(([, key, value]) => p[key] === value)) });
    }
    return missing;
  }
  return { send, create, state, id: pad };
}
