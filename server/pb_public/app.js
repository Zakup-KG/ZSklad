import PocketBase from "./vendor/pocketbase.es.mjs";

const pb = new PocketBase(location.origin);
pb.autoCancellation(false);
const root = document.getElementById("root");

const TYPES = { receipt: "Приход", sale: "Продажа", writeoff: "Списание", transfer: "Перемещение", inventory: "Инвентаризация" };
const KINDS = { supplier: "Поставщик", customer: "Покупатель" };
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const num = (v) => Number(v || 0).toLocaleString("ru-RU", { maximumFractionDigits: 3 });
const money = (v) => Number(v || 0).toLocaleString("ru-RU", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const day = (v) => String(v).slice(0, 10).split("-").reverse().join(".");
const today = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
const owner = () => pb.authStore.record?.role === "owner";
const list = (collection, options = {}) => pb.collection(collection).getFullList(options);
const options = (items, selected, empty) =>
  (empty ? `<option value="">${esc(empty)}</option>` : "") +
  items.map((i) => `<option value="${esc(i.id)}"${i.id === selected ? " selected" : ""}>${esc(i.name)}</option>`).join("");
const field = (label, name, value = "", attrs = "") =>
  `<label>${label}<input name="${name}" value="${esc(value)}" ${attrs}></label>`;
const table = (head, rows, empty) => rows.length
  ? `<div class="card scroll"><table><tr>${head}</tr>${rows.join("")}</table></div>`
  : `<div class="card muted">${empty}</div>`;

function errorText(error) {
  const data = error?.response?.data || {};
  const first = Object.entries(data)[0];
  if (first) return `${first[0]}: ${first[1].message}`;
  return error?.response?.message || error.message;
}

// Выполнить действие по кнопке или форме и показать ошибку рядом.
async function run(element, action) {
  const box = element.closest(".card, main")?.querySelector(".error") || document.querySelector(".error");
  const buttons = element.querySelectorAll?.("button") || [];
  buttons.forEach((b) => (b.disabled = true));
  if (box) box.textContent = "";
  try {
    await action();
  } catch (error) {
    if (error.status === 401) { pb.authStore.clear(); return render(); }
    if (box) box.textContent = errorText(error); else alert(errorText(error));
  } finally {
    buttons.forEach((b) => (b.disabled = false));
  }
}
function onSubmit(form, action) {
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    run(form, () => action(Object.fromEntries(new FormData(form))));
  });
}

function authScreen(register) {
  root.innerHTML = `<main><form class="card auth">
    <h1>${register ? "Регистрация" : "Вход"} · Zakup Склад</h1>
    ${register ? field("Название магазина или склада", "org", "", "required") + field("Ваше имя", "name", "", "required") : ""}
    ${field("Телефон", "phone", "+996", 'type="tel" required')}
    ${field("Пароль", "password", "", 'type="password" minlength="8" required')}
    <div class="error"></div>
    <div class="row"><button>${register ? "Создать" : "Войти"}</button>
    <button type="button" class="alt" id="switch">${register ? "У меня есть аккаунт" : "Регистрация"}</button></div>
  </form></main>`;
  root.querySelector("#switch").onclick = () => authScreen(!register);
  onSubmit(root.querySelector("form"), async (v) => {
    const phone = v.phone.replace(/[\s()-]/g, "");
    if (register) await pb.send("/api/sklad/register", { method: "POST", body: { ...v, phone } });
    await pb.collection("users").authWithPassword(phone, v.password);
    render();
  });
}

const pages = {
  stock: ["Остатки", stockPage], docs: ["Документы", docsPage], products: ["Товары", productsPage],
  partners: ["Контрагенты", partnersPage], warehouses: ["Склады", warehousesPage], report: ["Прибыль", reportPage],
  staff: ["Сотрудники", staffPage],
};

async function render() {
  if (!pb.authStore.isValid) return authScreen(false);
  const [name, id] = location.hash.slice(1).split("/");
  const page = pages[name] ? name : "stock";
  root.innerHTML = `<nav><b>Zakup Склад</b>${Object.entries(pages)
    .map(([key, [title]]) => `<a href="#${key}"${key === page ? ' class="on"' : ""}>${title}</a>`).join("")}
    <span class="space"></span><a href="#" id="exit">Выйти</a></nav><main><div class="muted">Загрузка…</div></main>`;
  root.querySelector("#exit").onclick = (e) => { e.preventDefault(); pb.authStore.clear(); location.hash = ""; render(); };
  const main = root.querySelector("main");
  try {
    if (page === "docs" && id) await docPage(main, id);
    else await pages[page][1](main);
  } catch (error) {
    if (error.status === 401) { pb.authStore.clear(); return render(); }
    main.innerHTML = `<div class="card error">${esc(errorText(error))}</div>`;
  }
}

async function stockPage(main) {
  const [products, warehouses, stock] = await Promise.all([
    list("products", { sort: "name" }), list("warehouses", { sort: "name" }), list("stock"),
  ]);
  main.innerHTML = `<h1>Остатки</h1>
    <div class="row"><label>Склад<select id="wh">${options(warehouses, "", "Все склады")}</select></label>
    <label>Поиск<input id="q" placeholder="Название, артикул, штрихкод"></label></div><div id="out"></div>`;
  const draw = () => {
    const wh = main.querySelector("#wh").value;
    const q = main.querySelector("#q").value.trim().toLowerCase();
    let sum = 0;
    const rows = products.filter((p) => `${p.name} ${p.sku} ${p.barcode}`.toLowerCase().includes(q)).map((p) => {
      const qty = stock.filter((s) => s.product === p.id && (!wh || s.warehouse === wh)).reduce((a, s) => a + s.qty, 0);
      if (p.archived && !qty) return "";
      sum += qty * p.cost;
      // Минимальный остаток задан на все склады вместе.
      const low = !wh && p.min_stock && qty < p.min_stock;
      return `<tr><td>${esc(p.name)}</td><td class="n${low ? " low" : ""}">${num(qty)} ${esc(p.unit)}</td>
        <td class="n">${money(p.cost)}</td><td class="n">${money(qty * p.cost)}</td></tr>`;
    }).filter(Boolean);
    main.querySelector("#out").innerHTML = table(
      `<th>Товар</th><th class="n">Остаток</th><th class="n">Себестоимость</th><th class="n">Сумма</th>`,
      rows, "Пока нет товаров. Добавьте их в разделе «Товары», затем оформите приход.") +
      `<div class="card"><b>Товара на складе на ${money(sum)} сом</b></div>`;
  };
  main.querySelector("#wh").onchange = draw;
  main.querySelector("#q").oninput = draw;
  draw();
}

// Страница справочника: форма сверху, список снизу, нажатие на строку открывает запись в форме.
async function directory(main, { title, collection, sort, form, head, row, values, remove }) {
  const items = await list(collection, { sort });
  const draw = (item) => {
    main.innerHTML = `<h1>${title}</h1><form class="card">${form(item || {})}<div class="error"></div>
      <div class="row"><button>${item ? "Сохранить" : "Добавить"}</button>
      ${item ? '<button type="button" class="alt" id="new">Отмена</button>' : ""}
      ${item && remove ? '<button type="button" class="bad" id="del">Удалить</button>' : ""}</div></form>
      ${table(head, items.map((i) => `<tr data-id="${i.id}">${row(i)}</tr>`), "Пока пусто.")}`;
    onSubmit(main.querySelector("form"), async (v) => {
      const data = { ...values(v), org: pb.authStore.record.org };
      if (item) await pb.collection(collection).update(item.id, data);
      else await pb.collection(collection).create(data);
      await directory(main, { title, collection, sort, form, head, row, values, remove });
    });
    main.querySelector("#new")?.addEventListener("click", () => draw());
    main.querySelector("#del")?.addEventListener("click", (e) => confirm("Удалить?") && run(e.target.form, async () => {
      await pb.collection(collection).delete(item.id);
      await directory(main, { title, collection, sort, form, head, row, values, remove });
    }));
    main.querySelectorAll("tr[data-id]").forEach((tr) => (tr.onclick = () => {
      draw(items.find((i) => i.id === tr.dataset.id));
      scrollTo(0, 0);
    }));
  };
  draw();
}

function productsPage(main) {
  const price = 'type="number" min="0" step="0.01"';
  return directory(main, {
    title: "Товары", collection: "products", sort: "name",
    form: (p) => `${field("Название", "name", p.name, "required")}
      <div class="row">${field("Штрихкод", "barcode", p.barcode)}${field("Артикул", "sku", p.sku)}
      ${field("Единица", "unit", p.unit ?? "шт")}</div>
      <div class="row">${field("Цена закупки", "buy_price", p.buy_price, price)}
      ${field("Цена продажи", "sale_price", p.sale_price, price)}
      ${field("Минимальный остаток", "min_stock", p.min_stock, 'type="number" min="0" step="0.001"')}</div>
      <label><input type="checkbox" name="archived"${p.archived ? " checked" : ""}> В архиве</label>`,
    head: `<th>Товар</th><th>Штрихкод</th><th class="n">Закупка</th><th class="n">Продажа</th>`,
    row: (p) => `<td>${esc(p.name)}${p.archived ? ' <span class="muted">(архив)</span>' : ""}</td>
      <td>${esc(p.barcode)}</td><td class="n">${money(p.buy_price)}</td><td class="n">${money(p.sale_price)}</td>`,
    values: (v) => ({ ...v, archived: v.archived === "on" }),
  });
}

function partnersPage(main) {
  return directory(main, {
    title: "Контрагенты", collection: "counterparties", sort: "name", remove: true,
    form: (c) => `<div class="row">${field("Название", "name", c.name, "required")}
      <label>Кто это<select name="kind">${options(Object.entries(KINDS).map(([id, name]) => ({ id, name })), c.kind)}</select></label>
      ${field("Телефон", "phone", c.phone)}</div>${field("Заметка", "note", c.note)}`,
    head: "<th>Название</th><th>Кто это</th><th>Телефон</th>",
    row: (c) => `<td>${esc(c.name)}</td><td>${KINDS[c.kind]}</td><td>${esc(c.phone)}</td>`,
    values: (v) => v,
  });
}

function warehousesPage(main) {
  return directory(main, {
    title: "Склады и магазины", collection: "warehouses", sort: "name", remove: true,
    form: (w) => `<div class="row">${field("Название", "name", w.name, "required")}${field("Адрес", "address", w.address)}</div>`,
    head: "<th>Название</th><th>Адрес</th>",
    row: (w) => `<td>${esc(w.name)}</td><td>${esc(w.address)}</td>`,
    values: (v) => v,
  });
}

async function docsPage(main) {
  const docs = await list("documents", { sort: "-date,-created", expand: "warehouse,to_warehouse,counterparty" });
  main.innerHTML = `<h1>Документы</h1><div class="row">${Object.entries(TYPES)
    .map(([type, name]) => `<button data-type="${type}">+ ${name}</button>`).join("")}</div>
    ${table(`<th>Документ</th><th>Дата</th><th>Склад</th><th>Контрагент</th><th class="n">Сумма</th>`, docs.map((d) =>
      `<tr data-id="${d.id}"><td>${TYPES[d.type]} № ${d.number}${d.status === "draft" ? ' <span class="muted">(черновик)</span>' : ""}</td>
      <td>${day(d.date)}</td><td>${esc(d.expand?.warehouse?.name)}${d.expand?.to_warehouse ? " → " + esc(d.expand.to_warehouse.name) : ""}</td>
      <td>${esc(d.expand?.counterparty?.name)}</td><td class="n">${money(d.total)}</td></tr>`), "Документов пока нет.")}`;
  main.querySelectorAll("button[data-type]").forEach((b) => (b.onclick = () => (location.hash = `docs/new-${b.dataset.type}`)));
  main.querySelectorAll("tr[data-id]").forEach((tr) => (tr.onclick = () => (location.hash = `docs/${tr.dataset.id}`)));
}

async function docPage(main, id) {
  const isNew = id.startsWith("new-");
  const [products, warehouses, partners, doc, saved] = await Promise.all([
    list("products", { sort: "name" }), list("warehouses", { sort: "name" }), list("counterparties", { sort: "name" }),
    isNew ? { type: id.slice(4), status: "draft", date: today() } : pb.collection("documents").getOne(id),
    isNew ? [] : list("document_lines", { filter: pb.filter("document = {:id}", { id }), sort: "created" }),
  ]);
  const type = doc.type;
  if (!TYPES[type]) return (location.hash = "docs");
  const posted = doc.status === "posted";
  const priced = type === "receipt" || type === "sale";
  const lines = saved.map((l) => ({ product: l.product, qty: l.qty, price: l.price }));
  const byId = new Map(products.map((p) => [p.id, p]));
  const lock = posted ? " disabled" : "";

  main.innerHTML = `<h1>${TYPES[type]} ${doc.number ? "№ " + doc.number : "(новый)"}${posted ? " · проведён" : ""}</h1>
    <form class="card">
      <div class="row">
        <label>Дата<input type="date" name="date" value="${esc(doc.date.slice(0, 10))}" required${lock}></label>
        <label>${type === "transfer" ? "Откуда" : "Склад"}<select name="warehouse" required${lock}>${options(warehouses, doc.warehouse)}</select></label>
        ${type === "transfer" ? `<label>Куда<select name="to_warehouse" required${lock}>${options(warehouses, doc.to_warehouse, "Выберите")}</select></label>` : ""}
        ${priced ? `<label>${type === "receipt" ? "Поставщик" : "Покупатель"}<select name="counterparty"${lock}>${options(
          partners.filter((c) => c.kind === (type === "receipt" ? "supplier" : "customer")), doc.counterparty, "—")}</select></label>` : ""}
      </div>
      <label>Комментарий<input name="note" value="${esc(doc.note)}"${lock}></label>
      ${posted ? "" : `<label>Добавить товар (штрихкод или название)<input id="add" list="goods" autocomplete="off"></label>
        <datalist id="goods">${products.filter((p) => !p.archived).map((p) => `<option value="${esc(p.name)}">${esc(p.barcode || p.sku)}</option>`).join("")}</datalist>`}
      <div class="scroll" id="lines"></div>
      <div class="error"></div>
      <div class="row">
        ${posted ? (owner() ? '<button type="button" class="bad" id="cancel">Отменить проведение</button>' : "")
          : `<button name="post" value="1">Провести</button><button class="alt">Сохранить черновик</button>
             ${isNew ? "" : '<button type="button" class="bad" id="del">Удалить</button>'}`}
        <button type="button" class="alt" id="back">К списку</button>
      </div>
    </form>`;

  const form = main.querySelector("form");
  const total = () => lines.reduce((a, l) => a + l.qty * l.price, 0);
  const draw = () => {
    main.querySelector("#lines").innerHTML = lines.length ? `<table><tr><th>Товар</th>
      <th class="n">${type === "inventory" ? "Факт" : "Кол-во"}</th>${priced ? '<th class="n">Цена</th><th class="n">Сумма</th>' : ""}<th></th></tr>
      ${lines.map((l, i) => `<tr><td>${esc(byId.get(l.product)?.name)}</td>
        <td class="n"><input type="number" step="0.001" min="${type === "inventory" ? 0 : 0.001}" data-i="${i}" data-k="qty" value="${l.qty}" required${lock}></td>
        ${priced ? `<td class="n"><input type="number" step="0.01" min="0" data-i="${i}" data-k="price" value="${l.price}"${lock}></td>
        <td class="n" data-sum="${i}">${money(l.qty * l.price)}</td>` : ""}
        <td>${posted ? "" : `<button type="button" class="bad" data-remove="${i}">×</button>`}</td></tr>`).join("")}
      </table>${priced ? `<p><b>Итого: <span id="total">${money(total())}</span> сом</b></p>` : ""}` : '<p class="muted">Товаров пока нет.</p>';
  };
  draw();

  main.querySelector("#lines").addEventListener("input", (e) => {
    const { i, k } = e.target.dataset;
    if (i === undefined) return;
    lines[i][k] = Number(e.target.value);
    if (priced) {
      main.querySelector(`[data-sum="${i}"]`).textContent = money(lines[i].qty * lines[i].price);
      main.querySelector("#total").textContent = money(total());
    }
  });
  main.querySelector("#lines").addEventListener("click", (e) => {
    if (e.target.dataset.remove === undefined) return;
    lines.splice(Number(e.target.dataset.remove), 1);
    draw();
  });

  // Сканер штрихкодов вводит код и нажимает Enter.
  const add = main.querySelector("#add");
  const addProduct = () => {
    const q = add.value.trim().toLowerCase();
    if (!q) return true;
    const p = products.find((x) => !x.archived && [x.barcode, x.sku, x.name].some((v) => v && v.toLowerCase() === q));
    if (!p) return false;
    const line = lines.find((l) => l.product === p.id);
    if (line) line.qty = Math.round((line.qty + 1) * 1000) / 1000;
    else lines.push({ product: p.id, qty: 1, price: (type === "receipt" ? p.buy_price : type === "sale" ? p.sale_price : 0) || 0 });
    add.value = "";
    draw();
    return true;
  };
  add?.addEventListener("change", addProduct);
  add?.addEventListener("keydown", (e) => {
    if (e.key !== "Enter") return;
    e.preventDefault();
    main.querySelector(".error").textContent = addProduct() ? "" : "Товар не найден.";
  });

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const body = { ...Object.fromEntries(new FormData(form)), id: isNew ? "" : id, type, lines, post: event.submitter?.value === "1" };
    run(form, async () => {
      await pb.send("/api/sklad/documents", { method: "POST", body });
      location.hash = "docs";
    });
  });
  main.querySelector("#back").onclick = () => (location.hash = "docs");
  main.querySelector("#cancel")?.addEventListener("click", () => confirm("Отменить проведение? Остатки пересчитаются.") &&
    run(form, async () => { await pb.send(`/api/sklad/documents/${id}/cancel`, { method: "POST" }); render(); }));
  main.querySelector("#del")?.addEventListener("click", () => confirm("Удалить черновик?") &&
    run(form, async () => { await pb.send(`/api/sklad/documents/${id}`, { method: "DELETE" }); location.hash = "docs"; }));
}

async function reportPage(main) {
  const [moves, products] = await Promise.all([
    list("stock_moves", { filter: "kind = 'sale'", expand: "document" }), list("products"),
  ]);
  const names = new Map(products.map((p) => [p.id, p.name]));
  main.innerHTML = `<h1>Продажи и прибыль</h1>
    <div class="row"><label>С<input type="date" id="from" value="${today().slice(0, 8)}01"></label>
    <label>По<input type="date" id="to" value="${today()}"></label></div><div id="out"></div>`;
  const draw = () => {
    const from = main.querySelector("#from").value, to = main.querySelector("#to").value;
    const sum = new Map();
    let revenue = 0, cost = 0;
    for (const m of moves) {
      const date = m.expand?.document?.date.slice(0, 10);
      if (!date || date < from || date > to) continue;
      const row = sum.get(m.product) || { qty: 0, revenue: 0, cost: 0 };
      row.qty -= m.qty; row.revenue -= m.qty * m.price; row.cost -= m.qty * m.cost;
      revenue -= m.qty * m.price; cost -= m.qty * m.cost;
      sum.set(m.product, row);
    }
    main.querySelector("#out").innerHTML = `<div class="card"><b>Выручка ${money(revenue)} · себестоимость ${money(cost)}
      · прибыль ${money(revenue - cost)} сом</b></div>` + table(
      `<th>Товар</th><th class="n">Продано</th><th class="n">Выручка</th><th class="n">Прибыль</th>`,
      [...sum].sort((a, b) => b[1].revenue - a[1].revenue).map(([id, r]) => `<tr><td>${esc(names.get(id))}</td>
        <td class="n">${num(r.qty)}</td><td class="n">${money(r.revenue)}</td><td class="n">${money(r.revenue - r.cost)}</td></tr>`),
      "За эти дни продаж нет.");
  };
  main.querySelector("#from").onchange = draw;
  main.querySelector("#to").onchange = draw;
  draw();
}

async function staffPage(main) {
  const users = await list("users", { sort: "name" });
  main.innerHTML = `<h1>Сотрудники</h1>${owner() ? `<form class="card"><div class="row">${field("Имя", "name", "", "required")}
    ${field("Телефон", "phone", "+996", "required")}${field("Пароль", "password", "", 'type="password" minlength="8" required')}</div>
    <div class="error"></div><button>Добавить</button></form>` : ""}
    ${table("<th>Имя</th><th>Телефон</th><th>Роль</th>", users.map((u) =>
      `<tr><td>${esc(u.name)}</td><td>${esc(u.phone)}</td><td>${u.role === "owner" ? "Владелец" : "Сотрудник"}</td></tr>`), "Пока пусто.")}`;
  const form = main.querySelector("form");
  if (form) onSubmit(form, async (v) => {
    await pb.send("/api/sklad/staff", { method: "POST", body: v });
    await staffPage(main);
  });
}

addEventListener("hashchange", render);
render();
