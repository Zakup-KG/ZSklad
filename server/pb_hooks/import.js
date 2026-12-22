// Импорт товаров из Excel. Файл разбирает браузер, сюда приходят строки.
const lib = require(`${__hooks}/lib.js`);
const { fail, own, create, all, round } = lib;

const LIMIT = 3000;
const TEXT = { name: 200, sku: 60, barcode: 60, unit: 20, category: 60 };
const NUMBERS = ["buy_price", "sale_price", "min_stock", "qty"];
const TITLES = {
  name: "название", category: "категория", sku: "артикул", barcode: "штрихкод", unit: "единица",
  buy_price: "цена закупки", sale_price: "цена продажи", min_stock: "минимальный остаток", qty: "остаток",
};

const key = (v) => String(v).toLowerCase().replace(/ё/g, "е").replace(/\s+/g, " ").trim();

// Значения строки; пустые ячейки не попадают в результат и ничего не затирают.
function read(row) {
  const data = {};
  for (const field in TEXT) {
    const value = String(row[field] === undefined ? "" : row[field]).trim();
    if (value.length > TEXT[field]) return { error: "Слишком длинное поле «" + TITLES[field] + "»." };
    if (value) data[field] = value;
  }
  for (let i = 0; i < NUMBERS.length; i++) {
    const field = NUMBERS[i];
    const raw = String(row[field] === undefined ? "" : row[field]).replace(/\s/g, "").replace(",", ".");
    if (!raw) continue;
    const value = Number(raw);
    if (!isFinite(value) || value < 0 || value > 1e9) return { error: "Неверное число в поле «" + TITLES[field] + "»: " + row[field] };
    data[field] = round(value, field === "qty" || field === "min_stock" ? 3 : 2);
  }
  return { data: data };
}

// Ищем товар по штрихкоду, затем по артикулу, затем по названию.
function match(index, data) {
  if (data.barcode && index.barcode[lib.codeKey(data.barcode)]) {
    const found = index.barcode[lib.codeKey(data.barcode)];
    delete data.barcode; // штрихкод уже записан у товара
    return found;
  }
  const fields = ["sku", "name"];
  for (let i = 0; i < fields.length; i++) {
    const field = fields[i];
    if (!data[field]) continue;
    // Разные штрихкоды — это разные товары, даже при одинаковом названии.
    const found = (index[field][key(data[field])] || []).filter((p) =>
      !data.barcode || !p.getString("barcode"));
    if (found.length > 1) return { error: "Несколько товаров с таким же значением поля «" + TITLES[field] + "»." };
    if (found.length) return found[0];
  }
  return null;
}

function run(app, user, body) {
  const orgId = user.getString("org");
  const rows = body.rows || [];
  if (!rows.length) fail("В файле нет строк с товарами.");
  if (rows.length > LIMIT) fail("Не больше " + LIMIT + " строк за раз. Разделите файл.");
  const warehouse = body.warehouse
    ? own(app, "warehouses", body.warehouse, orgId, "Склад не найден.") : null;

  const index = { barcode: {}, sku: {}, name: {} };
  all(app, "products", "org = {:org}", { org: orgId }).forEach((product) => {
    lib.codesOf(product).forEach((code) => { index.barcode[lib.codeKey(code)] = product; });
    ["sku", "name"].forEach((field) => {
      const value = key(product.getString(field));
      if (value) (index[field][value] = index[field][value] || []).push(product);
    });
  });
  // Остаток приходуется только товарам без движений на складе, чтобы повторная загрузка не удвоила его.
  const moved = {};
  if (warehouse) all(app, "stock", "warehouse = {:w}", { w: warehouse.id })
    .forEach((r) => { moved[r.getString("product")] = true; });

  const result = { created: 0, updated: 0, stocked: 0, noCost: 0, skippedStock: 0, errors: [] };
  const receipt = [];
  const usedProducts = {};
  const usedKeys = {};
  rows.forEach((row, i) => {
    const line = Number(row.line) || i + 1;
    const error = (message) => result.errors.push({ line: line, message: message });
    const parsed = read(row);
    if (parsed.error) return error(parsed.error);
    const data = parsed.data;
    let product = match(index, data);
    if (product && product.error) return error(product.error);
    if (!product && !data.name) return error("Нет названия.");

    // Новый товар различаем по штрихкоду, без него по артикулу или названию.
    const own_key = data.barcode ? "b" + lib.codeKey(data.barcode) : data.sku ? "s" + key(data.sku) : "n" + key(data.name);
    if (product ? usedProducts[product.id] : usedKeys[own_key]) return error("Этот товар уже есть выше в файле.");
    if (product) usedProducts[product.id] = true; else usedKeys[own_key] = true;

    const qty = data.qty;
    delete data.qty;
    const isNew = !product;
    if (isNew) {
      result.created++;
      data.org = orgId;
      if (!data.unit) data.unit = "шт";
    } else {
      result.updated++;
    }
    const buyPrice = data.buy_price !== undefined ? data.buy_price : product ? product.getFloat("buy_price") : 0;

    if (!body.dry) {
      if (isNew) product = create(app, "products", data);
      else {
        for (const field in data) product.set(field, data[field]);
        app.save(product);
      }
    }
    if (warehouse && qty > 0) {
      if (!isNew && moved[product.id]) result.skippedStock++;
      else {
        result.stocked++;
        if (!buyPrice) result.noCost++;
        if (!body.dry) receipt.push({ product: product.id, qty: qty, price: buyPrice });
      }
    }
  });

  if (receipt.length) {
    const doc = lib.saveDocument(app, user,
      { type: "receipt", date: body.date, warehouse: warehouse.id, note: "Остатки из Excel", lines: receipt });
    lib.postDocument(app, orgId, doc.id);
  }
  return result;
}

module.exports = { run };
