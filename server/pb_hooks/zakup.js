// Связь с Zakup.KG: магазин подключает свой аккаунт, принимает доставленные заказы на склад и заказывает то, что
// заканчивается. Сервер склада обращается к Zakup.KG от имени магазина по его же правилам доступа; в самом Zakup.KG
// ничего менять не нужно. Адрес задаёт переменная окружения ZAKUP_URL. Пароль магазина не сохраняется, только ключ входа.
const lib = require(`${__hooks}/lib.js`);
const kassa = require(`${__hooks}/kassa.js`);
const { fail, own, create, all, round } = lib;

const base = () => String($os.getenv("ZAKUP_URL") || "").replace(/\/+$/, "");
const PACK_UNIT = { piece: "шт", box: "кор", block: "бл", kg: "кг" };
const VOLUME_UNIT = { ml: "мл", l: "л", g: "г", kg: "кг", pcs: "шт" };
const ID = /^[a-z0-9]{15}$/;
const DAY_MS = 86400000;

const time = (value) => new Date(String(value).replace(" ", "T")).getTime();
const stamp = (ms) => new Date(ms).toISOString().replace("T", " ");

// ---------- Запросы ----------
function call(method, path, token, body) {
  if (!base()) fail("Связь с Zakup.KG не настроена на сервере.");
  let res;
  try {
    const headers = { "Content-Type": "application/json" };
    if (token) headers.Authorization = token;
    res = $http.send({ url: base() + path, method: method, headers: headers, body: body ? JSON.stringify(body) : "", timeout: 12 });
  } catch (e) {
    fail("Zakup.KG не отвечает. Попробуйте позже.");
  }
  if (res.statusCode === 429) fail("Zakup.KG просит подождать: слишком много запросов. Попробуйте через минуту.");
  if (res.statusCode >= 500) fail("В Zakup.KG сейчас ошибка. Попробуйте позже.");
  return { status: res.statusCode, data: res.json ? JSON.parse(JSON.stringify(res.json)) : {} };
}

// Самое точное сообщение об ошибке: в пакетном запросе оно лежит глубоко.
function reason(data) {
  const requests = data && data.data && data.data.requests;
  for (const key in requests || {}) {
    if (requests[key].response) return reason(requests[key].response);
  }
  const fields = (data && data.data) || {};
  for (const key in fields) if (fields[key] && fields[key].message) return fields[key].message;
  return (data && data.message) || "неизвестная ошибка";
}

function findLink(app, orgId) {
  return all(app, "zakup_links", "org = {:org}", { org: orgId })[0] || null;
}

function broken(app, link) {
  link.set("broken", true);
  app.save(link);
  fail("Вход в Zakup.KG устарел. Владелец должен подключить аккаунт заново.");
}

// Ключ входа живёт несколько дней: раз в сутки берём новый.
function refresh(app, link) {
  const res = call("POST", "/api/collections/users/auth-refresh", link.getString("token"));
  if (res.status !== 200) broken(app, link);
  link.set("token", res.data.token);
  link.set("token_at", stamp(Date.now()));
  app.save(link);
}

function session(app, orgId) {
  const link = findLink(app, orgId);
  if (!link) fail("Сначала подключите Zakup.KG.");
  if (link.getBool("broken")) fail("Вход в Zakup.KG устарел. Владелец должен подключить аккаунт заново.");
  if (Date.now() - time(link.getString("token_at")) > DAY_MS) refresh(app, link);
  return {
    link: link,
    send: (method, path, body) => {
      const res = call(method, path, link.getString("token"), body);
      if (res.status === 401) broken(app, link);
      return res;
    },
    get: function (path) {
      const res = this.send("GET", path);
      if (res.status !== 200) fail(res.status === 404 ? "В Zakup.KG такой записи нет." : "Zakup.KG: " + reason(res.data));
      return res.data;
    },
  };
}

// Не даём ключам устареть, даже если в раздел «Закуп» давно не заходили.
function refreshOld(app) {
  if (!base()) return;
  app.findRecordsByFilter("zakup_links", "broken = false && token_at < {:t}", "token_at", 8, 0, { t: stamp(Date.now() - DAY_MS) })
    .forEach((link) => {
      try { refresh(app, link); } catch (e) { app.logger().warn("Zakup.KG: не удалось обновить вход", "org", link.getString("org")); }
    });
}

// ---------- Подключение ----------
function login(body) {
  const phone = String(body.phone || "").replace(/[\s()-]/g, "");
  if (!phone || !body.password) fail("Введите телефон и пароль от Zakup.KG.");
  const res = call("POST", "/api/collections/users/auth-with-password", "", { identity: phone, password: String(body.password) });
  if (res.status !== 200) fail("Zakup.KG не принял телефон или пароль, либо аккаунт заблокирован.");
  const user = res.data.record;
  if (user.role !== "shop") fail("Подключить можно только аккаунт магазина. Поставщиков и доставщиков добавим позже.");
  if (!user.company) fail("Сначала закончите регистрацию магазина в Zakup.KG.");
  const company = call("GET", "/api/collections/companies/records/" + user.company, res.data.token);
  if (company.status !== 200) fail("Не удалось прочитать данные магазина из Zakup.KG.");
  return { token: res.data.token, user: user, company: company.data };
}

function saveLink(app, orgId, found) {
  const link = findLink(app, orgId) || new Record(app.findCollectionByNameOrId("zakup_links"));
  link.set("org", orgId);
  link.set("company", found.company.id);
  link.set("company_name", found.company.name);
  link.set("phone", found.user.phone);
  link.set("token", found.token);
  link.set("token_at", stamp(Date.now()));
  link.set("broken", false);
  app.save(link);
}

function connect(app, user, body) {
  const found = login(body);
  saveLink(app, user.getString("org"), found);
}

// Регистрация склада по аккаунту Zakup.KG: название, имя, телефон и пароль те же.
function register(app, body) {
  const found = login(body);
  app.runInTransaction((tx) => {
    const org = create(tx, "orgs", { name: found.company.name });
    lib.createUser(tx, { name: found.user.name, phone: found.user.phone, password: body.password, role: "owner", org: org.id });
    create(tx, "warehouses", { org: org.id, name: "Основной склад", address: found.company.address || "" });
    saveLink(tx, org.id, found);
  });
  return found.user.phone;
}

function status(app, orgId) {
  const link = findLink(app, orgId);
  return {
    configured: !!base(), connected: !!link, site: String($os.getenv("ZAKUP_SITE") || ""),
    broken: !!link && link.getBool("broken"),
    company: link ? link.getString("company_name") : "", phone: link ? link.getString("phone") : "",
  };
}

function disconnect(app, orgId) {
  const link = findLink(app, orgId);
  if (link) app.delete(link);
}

// ---------- Заказы ----------
const receiptUid = (orderId) => "zkg:" + orderId;
const paymentUid = (orderId) => "zkg-pay:" + orderId;
const receiptOf = (app, orgId, orderId) =>
  all(app, "documents", "org = {:org} && uid = {:uid}", { org: orgId, uid: receiptUid(orderId) })[0] || null;
const skippedOf = (link) => JSON.parse(link.getString("skipped") || "null") || [];

function brief(app, orgId, link, order) {
  const receipt = receiptOf(app, orgId, order.id);
  const result = {
    id: order.id, number: order.number, status: order.status, total: order.total, created: order.created,
    delivery_date: order.delivery_date, delivered_at: order.delivered_at, payment: order.payment, paid: order.paid,
    supplier: (order.expand && order.expand.supplier && order.expand.supplier.name) || "Поставщик",
    reject: order.reject_comment || "",
    receipt: receipt ? { id: receipt.id, status: receipt.getString("status") } : null,
    skipped: skippedOf(link).indexOf(order.id) >= 0,
    // Заказы, доставленные до подключения, скорее всего уже на складе.
    old: order.status === "delivered" && time(order.delivered_at) < time(link.getString("created")),
    pay: 0,
  };
  result.waiting = order.status === "delivered" && !receipt && !result.skipped && !result.old;
  // В Zakup.KG долг уже отмечен погашенным, а здесь ещё числится.
  if (receipt && order.paid && receipt.getString("status") === "posted" && receipt.getFloat("debt") > 0
    && !all(app, "payments", "org = {:org} && uid = {:uid}", { org: orgId, uid: paymentUid(order.id) }).length) {
    result.pay = Math.max(0, Math.min(receipt.getFloat("debt"), lib.balance(app, receipt.getString("counterparty"))));
    result.counterparty = receipt.getString("counterparty");
  }
  return result;
}

function orders(app, orgId) {
  const zakup = session(app, orgId);
  const filter = encodeURIComponent('created >= "' + stamp(Date.now() - 90 * DAY_MS) + '"');
  return zakup.get("/api/collections/orders/records?perPage=60&skipTotal=1&sort=-created&expand=supplier&filter=" + filter)
    .items.map((order) => brief(app, orgId, zakup.link, order));
}

const title = (name, volume) => (volume && name.toLowerCase().indexOf(volume.toLowerCase()) < 0 ? name + " " + volume : name);
const volumeOf = (p) => (p.volume ? p.volume + " " + (VOLUME_UNIT[p.volume_unit] || p.volume_unit) : "");
// Сколько штук в одной единице заказа; 0 — в Zakup.KG не указано.
const packOf = (p) => (p.pack_type === "box" || p.pack_type === "block" ? p.pack_qty || 0 : 1);

// Товары склада для поиска соответствия.
function catalog(app, orgId) {
  const index = { link: {}, code: {}, name: {} };
  all(app, "zakup_products", "org = {:org}", { org: orgId }).forEach((r) => {
    index.link[r.getString("zakup_product")] = { product: r.getString("product"), factor: r.getFloat("factor") };
  });
  all(app, "products", "org = {:org}", { org: orgId }).forEach((p) => {
    lib.codesOf(p).forEach((code) => { index.code[lib.codeKey(code)] = p.id; });
    const name = p.getString("name").toLowerCase();
    index.name[name] = index.name[name] ? "" : p.id; // одинаковые названия не угадываем
  });
  return index;
}

// Заказ со строками; для каждой строки — предложение, какой это товар на складе.
function order(app, orgId, id) {
  if (!ID.test(id)) fail("Заказ не найден.");
  const zakup = session(app, orgId);
  const found = zakup.get("/api/collections/orders/records/" + id + "?expand=supplier");
  const items = zakup.get("/api/collections/order_items/records?perPage=200&skipTotal=1&sort=created&expand=product,product.category&filter="
    + encodeURIComponent('order = "' + id + '"')).items;
  const index = catalog(app, orgId);
  return Object.assign(brief(app, orgId, zakup.link, found), {
    supplier_id: found.supplier,
    items: items.map((item) => {
      // Карточка видна, только пока товар в продаже; без неё остаются название и цена из заказа.
      const card = (item.expand && item.expand.product) || {};
      const name = title(item.name, item.volume_text);
      const link = index.link[item.product];
      const code = card.barcode || "";
      const pack = card.id ? packOf(card) : item.unit === "кор" || item.unit === "бл" ? 0 : 1;
      return {
        id: item.id, zakup_product: item.product, name: name, barcode: code, unit: item.unit, price: item.price, qty: item.qty,
        category: (card.expand && card.expand.category && card.expand.category.name) || "",
        factor: link ? link.factor : pack,
        product: (link && link.product) || (code && index.code[lib.codeKey(code)]) || index.name[name.toLowerCase()] || "",
      };
    }),
  });
}

function skip(app, orgId, id, value) {
  const link = findLink(app, orgId);
  if (!link || !ID.test(id)) fail("Заказ не найден.");
  const list = skippedOf(link).filter((x) => x !== id);
  if (value) list.push(id);
  link.set("skipped", list.slice(-300));
  app.save(link);
}

// Поставщик из заказа в справочнике контрагентов.
function supplierFor(app, orgId, found) {
  let record = all(app, "counterparties", "org = {:org} && kind = 'supplier' && zakup_id = {:id}", { org: orgId, id: found.supplier_id })[0]
    || all(app, "counterparties", "org = {:org} && kind = 'supplier' && zakup_id = '' && name = {:name}", { org: orgId, name: found.supplier })[0];
  if (!record) return create(app, "counterparties", { org: orgId, kind: "supplier", name: found.supplier.slice(0, 150), zakup_id: found.supplier_id });
  if (!record.getString("zakup_id")) {
    record.set("zakup_id", found.supplier_id);
    app.save(record);
  }
  return record;
}

const positive = (value, message) => {
  const n = Number(String(value === undefined ? "" : value).replace(",", "."));
  if (!isFinite(n) || n < 0) fail(message);
  return n;
};

// Принять доставленный заказ: товары, приход, долг или оплата. Цены берутся из заказа, а не из браузера.
function accept(app, user, id, body) {
  const orgId = user.getString("org");
  const ready = receiptOf(app, orgId, id);
  if (ready) return ready.id;
  const found = order(app, orgId, id); // запрос к Zakup.KG — до транзакции, чтобы не держать базу
  if (found.status !== "delivered") fail("Заказ ещё не доставлен.");
  if (["paid", "debt", "shift"].indexOf(body.payment) < 0) fail("Выберите, как оплачен заказ.");

  let result = "";
  app.runInTransaction((tx) => {
    const again = receiptOf(tx, orgId, id);
    if (again) { result = again.id; return; }
    const supplier = supplierFor(tx, orgId, found);
    const lines = [];
    const used = {};
    (body.lines || []).forEach((line) => {
      const item = found.items.filter((x) => x.id === line.item)[0];
      if (!item || used[item.id]) fail("Строка заказа не найдена. Откройте заказ заново.");
      used[item.id] = true;
      const qty = positive(line.qty, "Неверное количество: " + item.name);
      if (!qty) return; // не привезли
      const factor = positive(line.factor, "Укажите, сколько штук в упаковке: " + item.name);
      if (!factor) fail("Укажите, сколько штук в упаковке: " + item.name);
      const price = round(item.price / factor, 6);

      let product;
      if (line.product) product = own(tx, "products", line.product, orgId, "Товар не найден: " + item.name);
      else {
        product = new Record(tx.findCollectionByNameOrId("products"));
        product.set("org", orgId);
        product.set("name", String(line.name || item.name).trim().slice(0, 200));
        product.set("barcode", item.barcode);
        product.set("category", item.category.slice(0, 60));
        product.set("unit", item.unit === "кг" ? "кг" : "шт");
      }
      product.set("buy_price", round(price, 2));
      product.set("archived", false);
      if (line.sale_price !== undefined && line.sale_price !== "") {
        product.set("sale_price", round(positive(line.sale_price, "Неверная цена продажи: " + item.name), 2));
      }
      lib.checkCodes(tx, product);
      tx.save(product);

      const link = all(tx, "zakup_products", "org = {:org} && zakup_product = {:p}", { org: orgId, p: item.zakup_product })[0]
        || new Record(tx.findCollectionByNameOrId("zakup_products"));
      link.set("org", orgId);
      link.set("zakup_product", item.zakup_product);
      link.set("product", product.id);
      link.set("factor", factor);
      tx.save(link);
      lines.push({ product: product.id, qty: round(qty * factor, 3), price: price });
    });
    if (!lines.length) fail("Укажите, сколько товара пришло.");

    const doc = lib.saveDocument(tx, user, {
      type: "receipt", date: body.date, warehouse: body.warehouse, counterparty: supplier.id, lines: lines,
      note: "Zakup.KG, заказ № " + found.number, debt_all: body.payment !== "paid",
    });
    doc.set("uid", receiptUid(id));
    tx.save(doc);
    lib.postDocument(tx, orgId, doc.id);
    if (body.payment === "shift" && doc.getFloat("total") > 0) {
      kassa.pay(tx, user, {
        uid: paymentUid(id), counterparty: supplier.id, amount: doc.getFloat("total"), method: "cash", date: body.date,
        through_shift: true, note: "Zakup.KG, заказ № " + found.number,
      });
    }
    result = doc.id;
  });
  return result;
}

// ---------- Новый заказ ----------
// Где в Zakup.KG купить эти товары: по штрихкоду или по прошлым приёмкам. Дешёвые за штуку — первыми.
function offers(app, orgId, ids) {
  if (!Array.isArray(ids) || ids.length > 200) fail("Слишком много товаров за раз.");
  const zakup = session(app, orgId);
  const byCode = {}, byLink = {}, factors = {}, terms = [];
  ids.forEach((id) => {
    const product = own(app, "products", id, orgId, "Товар не найден.");
    lib.codesOf(product).filter((c) => /^[0-9A-Za-z.-]{3,}$/.test(c)).forEach((code) => {
      const bare = lib.codeKey(code);
      byCode[bare] = id;
      // Нули в начале у нас и у поставщика могут отличаться.
      [code, bare, "0" + bare, "00" + bare].filter((c, i, list) => list.indexOf(c) === i)
        .forEach((c) => terms.push('barcode = "' + c + '"'));
    });
    all(app, "zakup_products", "product = {:id}", { id: id }).forEach((r) => {
      byLink[r.getString("zakup_product")] = id;
      factors[r.getString("zakup_product")] = r.getFloat("factor");
      terms.push('id = "' + r.getString("zakup_product") + '"');
    });
  });
  const result = {};
  ids.forEach((id) => { result[id] = []; });
  for (let i = 0; i < terms.length; i += 25) {
    zakup.get("/api/collections/products/records?perPage=200&skipTotal=1&expand=supplier&filter="
      + encodeURIComponent("in_stock = true && (" + terms.slice(i, i + 25).join(" || ") + ")")).items.forEach((p) => {
      const id = byLink[p.id] || byCode[lib.codeKey(p.barcode)];
      if (!id || result[id].some((o) => o.id === p.id)) return;
      const factor = factors[p.id] || packOf(p) || 1;
      result[id].push({
        id: p.id, name: title(p.name, volumeOf(p)), supplier: p.supplier, unit: PACK_UNIT[p.pack_type] || "шт",
        supplier_name: (p.expand && p.expand.supplier && p.expand.supplier.name) || "Поставщик",
        price: p.price, factor: factor, each: round(p.price / factor, 2),
      });
    });
  }
  for (const id in result) result[id].sort((a, b) => a.each - b.each);
  return result;
}

// Отправить заказ одному поставщику. id придумывает браузер: повторная отправка не создаст второй заказ.
function place(app, orgId, body) {
  const items = body.items || [];
  if (!ID.test(String(body.id)) || !ID.test(String(body.supplier))) fail("Неверный заказ.");
  if (!items.length || items.length > 90) fail("В заказе должно быть от 1 до 90 товаров.");
  const zakup = session(app, orgId);
  const requests = [{
    method: "POST", url: "/api/collections/orders/records",
    body: {
      id: body.id, shop: zakup.link.getString("company"), supplier: body.supplier, urgent: false,
      payment: body.payment === "defer" ? "defer" : "now", wanted_date: "",
    },
  }];
  items.forEach((item) => {
    const qty = Number(item.qty);
    if (!ID.test(String(item.product)) || !(qty > 0) || !isFinite(qty)) fail("Неверное количество в заказе.");
    requests.push({ method: "POST", url: "/api/collections/order_items/records", body: { order: body.id, product: item.product, qty: qty } });
  });
  const exists = () => zakup.send("GET", "/api/collections/orders/records/" + body.id);
  let res;
  try {
    res = zakup.send("POST", "/api/batch", { requests: requests });
  } catch (e) {
    // Связь оборвалась: заказ мог дойти.
    const check = exists();
    if (check.status === 200) return { id: body.id, number: check.data.number };
    throw e;
  }
  const saved = exists();
  if (saved.status === 200) return { id: body.id, number: saved.data.number };
  fail("Zakup.KG не принял заказ: " + reason(res.data));
}

module.exports = { status, connect, register, disconnect, orders, order, skip, accept, offers, place, refreshOld };
