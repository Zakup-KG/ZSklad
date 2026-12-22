// Чтение и запись Excel. Библиотека SheetJS загружается только когда нужна.
const COLUMNS = [
  ["name", "Название"], ["category", "Категория"], ["barcode", "Штрихкод"], ["sku", "Артикул"], ["unit", "Единица"],
  ["buy_price", "Цена закупки"], ["sale_price", "Цена продажи"], ["min_stock", "Минимальный остаток"], ["qty", "Остаток"],
];

let library;
function load() {
  library ||= new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = new URL("../vendor/xlsx.full.min.js", import.meta.url).href;
    script.onload = () => resolve(window.XLSX);
    script.onerror = () => { library = null; reject(new Error("Не удалось загрузить модуль Excel.")); };
    document.head.append(script);
  });
  return library;
}

// Узнаём колонку по заголовку (в том числе из выгрузки МойСклад). Порядок проверок важен.
function column(title) {
  const t = String(title).toLowerCase().replace(/ё/g, "е").trim();
  if (t.startsWith("название") || t.startsWith("наименование")) return "name";
  if (t.startsWith("категория") || t.startsWith("групп")) return "category";
  if (t.startsWith("штрихкод") || t.startsWith("штрих-код") || t.startsWith("barcode")) return "barcode";
  if (t.startsWith("артикул")) return "sku";
  if (t.startsWith("единица") || t.startsWith("ед.")) return "unit";
  if (t.includes("минимальн") || t.includes("неснижаем")) return "min_stock";
  if (t.includes("закуп")) return "buy_price";
  if (t.includes("продаж") || t === "цена" || t === "цена, сом") return "sale_price";
  if (["остаток", "количество", "кол-во"].includes(t)) return "qty";
  return null;
}

// Строки первого листа: [{ line, name, barcode, ... }] и названия найденных колонок.
export async function readFile(file) {
  const XLSX = await load();
  const book = XLSX.read(await file.arrayBuffer(), { type: "array" });
  const sheet = book.Sheets[book.SheetNames[0]];
  const grid = XLSX.utils.sheet_to_json(sheet, { header: 1, raw: true, defval: "", blankrows: true });
  const first = sheet["!ref"] ? XLSX.utils.decode_range(sheet["!ref"]).s.r : 0;
  const head = grid.slice(0, 20).findIndex((row) => row.some((cell) => column(cell) === "name"));
  if (head < 0) throw new Error("Не нашёл колонку «Название» или «Наименование».");
  const fields = {};
  grid[head].forEach((cell, i) => {
    const field = column(cell);
    if (field && !(field in fields)) fields[field] = i;
  });
  const rows = [];
  grid.slice(head + 1).forEach((cells, i) => {
    const row = {};
    for (const field in fields) row[field] = String(cells[fields[field]] ?? "").trim();
    if (Object.values(row).some(Boolean)) rows.push({ ...row, line: first + head + i + 2 });
  });
  return { rows, found: COLUMNS.filter(([field]) => field in fields).map(([, title]) => title) };
}

// Шаблон: текущие товары в тех же колонках, колонка «Остаток» пустая.
export async function download(products) {
  const XLSX = await load();
  const grid = [COLUMNS.map(([, title]) => title),
    ...products.map((p) => COLUMNS.map(([field]) => (field === "qty" ? "" : p[field] || "")))];
  const sheet = XLSX.utils.aoa_to_sheet(grid);
  sheet["!cols"] = COLUMNS.map(([field]) => ({ wch: field === "name" ? 40 : 18 }));
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, sheet, "Товары");
  XLSX.writeFile(book, "tovary.xlsx");
}

export async function report(head, rows) {
  const XLSX = await load();
  const sheet = XLSX.utils.aoa_to_sheet([head, ...rows]);
  sheet["!cols"] = head.map((_, i) => ({ wch: i ? 16 : 40 }));
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, sheet, "Прибыль");
  XLSX.writeFile(book, "pribyl.xlsx");
}
