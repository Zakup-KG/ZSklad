import PocketBase from "./vendor/pocketbase.es.mjs";
import * as excel from "./excel.js";

const pb = new PocketBase(location.origin);
pb.autoCancellation(false);
const root = document.getElementById("root");

const TYPES = { receipt: "Приход", sale: "Продажа", writeoff: "Списание", transfer: "Перемещение", inventory: "Инвентаризация", return: "Возврат" };
const NEW_TYPES = ["receipt", "sale", "writeoff", "transfer", "inventory"];
let cart = []; // чек, который сейчас набирает кассир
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
  ? `<div class="card table scroll"><table><tr>${head}</tr>${rows.join("")}</table></div>`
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
    try {
      await pb.collection("users").authWithPassword(phone, v.password);
    } catch (error) {
      if (error.status === 400 || error.status === 403) {
        throw new Error("Неверный телефон или пароль, либо доступ закрыт владельцем.");
      }
      throw error;
    }
    render();
  });
}

const pages = {
  home: ["Главная", homePage], kassa: ["Касса", kassaPage], products: ["Товары", productsPage],
  docs: ["Документы", docsPage], debts: ["Долги", debtsPage], report: ["Отчёты", reportPage],
  staff: ["Сотрудники", staffPage], partners: ["Контрагенты", partnersPage], warehouses: ["Склады", warehousesPage],
};

// Шапка раздела: заголовок и кнопки действий.
const header = (title, actions = "") => `<div class="head"><h1>${title}</h1><div class="actions">${actions}</div></div>`;
// Кнопки-фильтры; value выбранной передаётся в draw.
function chips(box, items, draw, selected = items[0][0]) {
  box.innerHTML = items.map(([value, label]) =>
    `<button type="button" class="chip${value === selected ? " on" : ""}" data-chip="${esc(value)}">${esc(label)}</button>`).join("");
  box.querySelectorAll("[data-chip]").forEach((b) => (b.onclick = () => chips(box, items, draw, b.dataset.chip)));
  draw(selected);
}
function modal(title, html) {
  const dialog = document.createElement("dialog");
  dialog.innerHTML = `<h2>${title}</h2>${html}`;
  dialog.addEventListener("close", () => dialog.remove());
  document.body.append(dialog);
  dialog.querySelectorAll("[data-close]").forEach((b) => (b.onclick = () => dialog.close()));
  dialog.showModal();
  return dialog;
}

// Выручка и себестоимость продаж с даты from: движения по чекам, продажам и возвратам.
const salesSince = (from) => list("stock_moves", {
  filter: pb.filter("(kind = 'sale' || kind = 'return') && document.date >= {:from}", { from: from + " 00:00:00" }),
  expand: "document",
});
const shiftDay = (days) => {
  const d = new Date(today() + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};
function byProduct(moves) {
  const sum = new Map();
  for (const m of moves) {
    const row = sum.get(m.product) || { qty: 0, revenue: 0, cost: 0 };
    row.qty -= m.qty; row.revenue -= m.qty * m.price; row.cost -= m.qty * m.cost;
    sum.set(m.product, row);
  }
  return [...sum].sort((a, b) => (b[1].revenue - b[1].cost) - (a[1].revenue - a[1].cost));
}
// Долг по каждому контрагенту: всего брали, оплачено, остаток.
async function debtTotals() {
  const [docs, payments] = await Promise.all([
    list("documents", { filter: "status = 'posted' && debt != 0" }), list("payments"),
  ]);
  const result = new Map();
  const row = (id) => result.get(id) || result.set(id, { taken: 0, paid: 0, left: 0 }).get(id);
  docs.forEach((d) => { const r = row(d.counterparty); r.taken = cents(r.taken + d.debt); });
  payments.forEach((p) => { const r = row(p.counterparty); r.paid = cents(r.paid + p.amount); });
  result.forEach((r) => (r.left = cents(r.taken - r.paid)));
  return result;
}
const docTitle = (d) => `${d.type === "sale" && d.shift ? "Чек" : TYPES[d.type]} № ${d.number}`;
let preload = null; // товар, который надо сразу добавить в новый приход

async function homePage(main) {
  const [moves, products, stock, partners, debts, recent] = await Promise.all([
    salesSince(shiftDay(-13)), list("products", { sort: "name" }), list("stock"), list("counterparties"), debtTotals(),
    pb.collection("documents").getList(1, 5, { filter: "status = 'posted'", sort: "-created" }),
  ]);
  const days = Array.from({ length: 14 }, (_, i) => shiftDay(i - 13));
  const of = (date) => moves.filter((m) => m.expand?.document?.date.startsWith(date));
  const revenue = (list_) => cents(list_.reduce((a, m) => a - m.qty * m.price, 0));
  const perDay = days.map((d) => revenue(of(d)));
  const todayMoves = of(today());
  const profit = cents(todayMoves.reduce((a, m) => a - m.qty * (m.price - m.cost), 0));
  const checks = new Set(todayMoves.filter((m) => m.kind === "sale").map((m) => m.document)).size;
  const owed = (kind) => partners.filter((c) => c.kind === kind)
    .reduce((a, c) => a + Math.max(0, debts.get(c.id)?.left || 0), 0);
  const names = new Map(products.map((p) => [p.id, p]));
  const low = products.filter((p) => !p.archived && p.min_stock).map((p) => ({
    ...p, qty: stock.filter((r) => r.product === p.id).reduce((a, r) => a + r.qty, 0),
  })).filter((p) => p.qty < p.min_stock);
  const top = byProduct(moves).slice(0, 5).map(([id, r]) => ({ name: names.get(id)?.name, sum: r.revenue - r.cost }));
  const best = Math.max(1, ...top.map((t) => t.sum));
  const max = Math.max(1, ...perDay);
  const stat = (label, value, note, cls = "") =>
    `<div class="card"><span class="muted">${label}</span><big class="${cls}">${money(value)} с</big><span class="muted">${note}</span></div>`;

  main.innerHTML = `${header("Главная", '<a class="button" href="#kassa">Открыть кассу</a><a class="button" href="#docs/new-receipt">+ Приход</a>')}
    <div class="stats">${stat("Выручка сегодня", perDay[13], `чеков и продаж: ${checks}`)}
      ${stat("Прибыль сегодня", profit, "с учётом себестоимости", "good")}
      ${stat("Нам должны", owed("customer"), "покупатели")}${stat("Мы должны", owed("supplier"), "поставщики", "low")}</div>
    <div class="two">
      <section class="card"><h2>Выручка за 14 дней</h2><div class="bars">${perDay.map((v, i) =>
        `<i style="height:${Math.max(0, v) / max * 100}%" title="${day(days[i])}: ${money(v)}"></i>`).join("")}</div>
        <div class="line axis muted"><span>${day(days[0])}</span><span>сегодня</span></div></section>
      <section class="card"><h2>Заканчивается</h2>${low.slice(0, 8).map((p) =>
        `<div class="line"><span>${esc(p.name)}</span><b class="low">${num(p.qty)} ${esc(p.unit)}</b></div>`).join("")
        || '<p class="muted">Всего хватает. Порог задаётся в карточке товара.</p>'}</section>
      <section class="card"><h2>Лидеры по прибыли за 14 дней</h2>${top.map((t) =>
        `<div class="line" style="display:block"><div class="line" style="border:0;padding:0"><span>${esc(t.name)}</span><b>${money(t.sum)}</b></div>
        <div class="meter" style="width:${Math.max(0, t.sum) / best * 100}%"></div></div>`).join("") || '<p class="muted">Продаж пока нет.</p>'}</section>
      <section class="card"><h2>Последние операции</h2>${recent.items.map((d) =>
        `<div class="line"><a href="#docs/${d.id}">${docTitle(d)}<br><span class="muted">${new Date(d.created).toLocaleString("ru-RU")}</span></a>
        <b>${money(d.total)}</b></div>`).join("") || '<p class="muted">Начните с товаров и прихода.</p>'}</section>
    </div>`;
}

async function render() {
  if (!pb.authStore.isValid) return authScreen(false);
  const [name, id] = location.hash.slice(1).split("/");
  const page = pages[name] ? name : name === "password" ? "" : "home";
  document.querySelectorAll("dialog").forEach((d) => d.close());
  const link = (key, title) => `<a href="#${key}"${key === name || key === page ? ' class="on"' : ""}>${title}</a>`;
  const menu = Object.entries(pages).map(([key, [title]]) => (key === "partners" ? "<hr>" : "") + link(key, title)).join("");
  root.innerHTML = `<div class="shell"><nav><b>Zakup Склад</b>${menu}${link("password", "Пароль")}<a href="#" id="exit">Выйти</a></nav>
    <main><div class="muted">Загрузка…</div></main></div>`;
  root.querySelector("#exit").onclick = (e) => { e.preventDefault(); pb.authStore.clear(); cart = []; location.hash = ""; render(); };
  const main = root.querySelector("main");
  try {
    // Заблокированный или сменивший пароль на другом устройстве сразу попадает на экран входа.
    await pb.send("/api/sklad/shift", {});
    if (!page) passwordPage(main);
    else if (page === "docs" && id) await docPage(main, id);
    else if (page === "products" && id === "import") await importPage(main);
    else if (page === "debts" && id) await debtPage(main, id);
    else await pages[page][1](main);
  } catch (error) {
    if (error.status === 401) { pb.authStore.clear(); return render(); }
    main.innerHTML = `<div class="card error">${esc(errorText(error))}</div>`;
  }
}

const newUid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 12);
const cents = (v) => Math.round(v * 100) / 100;

// Найти товар по штрихкоду, артикулу или названию (сканер вводит код и нажимает Enter).
const findProduct = (products, text) => {
  const q = text.trim().toLowerCase();
  return q && products.find((p) => !p.archived && [p.barcode, p.sku, p.name].some((v) => v && v.toLowerCase() === q));
};

async function kassaPage(main) {
  const [state, products, warehouses, customers, shifts] = await Promise.all([
    pb.send("/api/sklad/shift", {}), list("products", { sort: "name" }), list("warehouses", { sort: "name" }),
    list("counterparties", { sort: "name", filter: "kind = 'customer'" }),
    pb.collection("shifts").getList(1, 10, { filter: "status = 'closed'", sort: "-created", expand: "cashier,warehouse" }),
  ]);
  const history = shifts.items.length ? `<h2>Закрытые смены</h2>${table(
    `<th>Закрыта</th><th>Кассир</th><th>Склад</th><th class="n">Должно быть</th><th class="n">В кассе</th><th class="n">Разница</th>`,
    shifts.items.map((s) => {
      const diff = cents(s.closing_cash - s.expected_cash);
      return `<tr><td>${new Date(s.closed_at).toLocaleString("ru-RU")}</td><td>${esc(s.expand?.cashier?.name)}</td>
        <td>${esc(s.expand?.warehouse?.name)}</td><td class="n">${money(s.expected_cash)}</td>
        <td class="n">${money(s.closing_cash)}</td><td class="n${diff < 0 ? " low" : ""}">${money(diff)}</td></tr>`;
    }), "")}` : "";

  if (!state.shift) {
    main.innerHTML = `${header("Касса")}<form class="card"><div class="row">
      <label>Склад (магазин)<select name="warehouse" required>${options(warehouses)}</select></label>
      ${field("Наличные в кассе сейчас", "opening_cash", "0", 'type="number" min="0" step="0.01" required')}</div>
      <div class="error"></div><button>Открыть смену</button></form>${history}`;
    onSubmit(main.querySelector("form"), async (v) => {
      await pb.send("/api/sklad/shift/open", { method: "POST", body: v });
      cart = [];
      await kassaPage(main);
    });
    return;
  }

  const t = state.totals;
  const warehouse = state.shift.warehouse;
  const [checks, stock] = await Promise.all([
    list("documents", { filter: pb.filter("shift = {:id}", { id: state.shift.id }), sort: "-created" }),
    list("stock", { filter: pb.filter("warehouse = {:id}", { id: warehouse }) }),
  ]);
  const byId = new Map(products.map((p) => [p.id, p]));
  const left = new Map(stock.map((r) => [r.product, r.qty]));
  const goods = products.filter((p) => !p.archived);
  cart = cart.filter((l) => byId.has(l.product));
  let uid = newUid();
  let category = "";

  main.innerHTML = `${header("Касса · " + esc(warehouses.find((w) => w.id === warehouse)?.name),
      '<button type="button" class="alt" id="clear">Очистить чек</button><button type="button" class="alt" id="toclose">Закрыть смену</button>')}
    <div class="kassa">
      <section>
        <div class="chips" id="chips"></div>
        <label>Поиск или штрихкод<input id="add" autocomplete="off" autofocus></label>
        <div class="tiles" id="tiles"></div>
      </section>
      <form class="card" id="sale">
        <h2>Чек</h2>
        <div id="cart"></div>
        <p class="total"><span>Итого</span><span id="total"></span></p>
        ${field("Получено наличными", "received", "", 'type="number" min="0" step="0.01" placeholder="без сдачи"')}
        ${field("Часть суммы картой / QR", "pay_card", "", 'type="number" min="0" step="0.01"')}
        <p id="change"></p><div class="error"></div>
        <button class="wide" value="cash">Наличными</button>
        <div class="pay"><button class="alt" value="card">Картой / QR</button><button type="button" class="bad" id="debt">В долг</button></div>
      </form>
    </div>
    <div class="card">Чеков: <b>${t.count}</b> · наличными ${money(t.sale_cash)} · картой ${money(t.sale_card)}
      · возвраты ${money(t.return_cash + t.return_card)} · в долг ${money(t.sale_debt)}
      · долги вернули наличными ${money(t.debt_in)} · выдано поставщикам ${money(t.paid_out)} · <b>в кассе должно быть ${money(t.expected_cash)} сом</b></div>
    ${table(`<th>Чек смены</th><th>Время</th><th class="n">Сумма</th>`, checks.map((d) =>
      `<tr data-id="${d.id}"><td>${d.type === "return" ? "Возврат" : "Чек"} № ${d.number}</td>
      <td>${new Date(d.created).toLocaleTimeString("ru-RU")}</td><td class="n">${money(d.type === "return" ? -d.total : d.total)}</td></tr>`), "Чеков пока нет.")}
    <form class="card" id="close"><div class="row">${field("Посчитано наличных в кассе", "closing_cash", "", 'type="number" min="0" step="0.01" required')}</div>
      <div class="error"></div><button class="alt">Закрыть смену</button></form>${history}`;

  const form = main.querySelector("#sale");
  const add = main.querySelector("#add");
  const price = (l) => byId.get(l.product).sale_price;
  const total = () => cents(cart.reduce((sum, l) => sum + cents(l.qty * price(l)), 0));
  const error = (text) => (form.querySelector(".error").textContent = text);
  const sums = () => {
    main.querySelector("#total").textContent = money(total()) + " с";
    const received = form.elements.received.value;
    const change = cents(Number(received) - (total() - Number(form.elements.pay_card.value)));
    main.querySelector("#change").innerHTML = received === "" ? "" : change < 0
      ? `<span class="low">Не хватает ${money(-change)} сом</span>` : `<b>Сдача: ${money(change)} сом</b>`;
  };
  const draw = () => {
    main.querySelector("#cart").innerHTML = cart.map((l, i) => `<div class="cartline">
      <div>${esc(byId.get(l.product).name)}<br><span class="muted">${money(price(l))} за ${esc(byId.get(l.product).unit || "шт")}</span></div>
      <input type="number" aria-label="Количество" min="0.001" step="0.001" value="${l.qty}" data-i="${i}" required>
      <b data-sum="${i}">${money(l.qty * price(l))}</b>
      <button type="button" class="bad" aria-label="Убрать" data-remove="${i}">×</button></div>`).join("")
      || '<p class="muted">Нажмите на товар или отсканируйте штрихкод.</p>';
    sums();
  };
  const put = (p) => {
    const line = cart.find((l) => l.product === p.id);
    if (line) line.qty = Math.round((line.qty + 1) * 1000) / 1000;
    else cart.push({ product: p.id, qty: 1 });
    error("");
    draw();
  };
  const tiles = () => {
    const q = add.value.trim().toLowerCase();
    const found = goods.filter((p) => (!category || p.category === category)
      && `${p.name} ${p.sku} ${p.barcode}`.toLowerCase().includes(q));
    main.querySelector("#tiles").innerHTML = found.slice(0, 60).map((p) => `<button type="button" data-p="${p.id}">
      <span>${esc(p.name)}</span><span><span><b>${money(p.sale_price)} с</b><span class="muted">${num(left.get(p.id))} ${esc(p.unit)}</span></span></span></button>`).join("")
      + (found.length > 60 ? `<p class="muted">Ещё ${found.length - 60}. Уточните поиск.</p>` : "")
      || '<p class="muted">Ничего не найдено.</p>';
  };
  main.querySelector("#tiles").onclick = (e) => {
    const button = e.target.closest("[data-p]");
    if (button) put(byId.get(button.dataset.p));
  };
  add.addEventListener("input", tiles);
  // Сканер штрихкодов вводит код и нажимает Enter.
  add.addEventListener("keydown", (e) => {
    if (e.key !== "Enter") return;
    e.preventDefault();
    if (!add.value.trim()) return;
    const p = findProduct(goods, add.value);
    if (!p) return error("Товар не найден.");
    add.value = "";
    tiles();
    put(p);
  });
  form.addEventListener("input", (e) => {
    const i = e.target.dataset.i;
    if (i !== undefined) {
      cart[i].qty = Number(e.target.value);
      main.querySelector(`[data-sum="${i}"]`).textContent = money(cart[i].qty * price(cart[i]));
    }
    sums();
  });
  main.querySelector("#cart").addEventListener("click", (e) => {
    if (e.target.dataset.remove === undefined) return;
    cart.splice(Number(e.target.dataset.remove), 1);
    draw();
  });
  const sell = async (body) => {
    const { id } = await pb.send("/api/sklad/checks", { method: "POST", body: { ...body, uid, date: today(), lines: cart } });
    cart = [];
    location.hash = `docs/${id}`;
  };
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const v = Object.fromEntries(new FormData(form));
    if (event.submitter?.value === "card") { v.pay_card = total(); v.received = ""; }
    run(form, () => sell(v));
  });
  main.querySelector("#debt").onclick = () => {
    if (!cart.length) return error("Сначала добавьте товар в чек.");
    const dialog = modal("Продажа в долг", `<p class="total"><span>Чек</span><span>${money(total())} с</span></p><form>
      <label>Покупатель<select name="counterparty">${options(customers, "", "Новый покупатель")}</select></label>
      <div class="row">${field("Имя нового", "name")}${field("Телефон", "phone", "", 'type="tel"')}</div>
      ${field("Сейчас заплатил наличными", "paid", "", 'type="number" min="0" step="0.01" placeholder="0"')}
      <div class="error"></div><div class="actions"><button>Записать в долг</button>
      <button type="button" class="alt" data-close>Отмена</button></div></form>`);
    onSubmit(dialog.querySelector("form"), async (v) => {
      const paid = Number(v.paid);
      if (paid >= total()) throw new Error("Оплачено всё, долга нет.");
      let counterparty = v.counterparty;
      if (!counterparty) {
        if (!v.name.trim()) throw new Error("Выберите покупателя или введите имя нового.");
        const created = await pb.collection("counterparties").create(
          { name: v.name.trim(), phone: v.phone, kind: "customer", org: pb.authStore.record.org });
        customers.push(created);
        // Если чек не пройдёт, повторная попытка не создаст второго покупателя.
        dialog.querySelector("select").add(new Option(created.name, created.id, true, true));
        counterparty = created.id;
      }
      await sell({ counterparty, debt: cents(total() - paid) });
      dialog.close();
    });
  };
  main.querySelector("#clear").onclick = () => { cart = []; form.reset(); error(""); draw(); };
  main.querySelector("#toclose").onclick = () => main.querySelector("#close").scrollIntoView({ behavior: "smooth" });
  onSubmit(main.querySelector("#close"), async (v) => {
    if (!confirm("Закрыть смену?")) return;
    await pb.send("/api/sklad/shift/close", { method: "POST", body: v });
    await kassaPage(main);
  });
  main.querySelectorAll("tr[data-id]").forEach((tr) => (tr.onclick = () => (location.hash = `docs/${tr.dataset.id}`)));
  const categories = [...new Set(goods.map((p) => p.category).filter(Boolean))];
  chips(main.querySelector("#chips"), [["", "Все"], ...categories.map((c) => [c, c])],
    (value) => { category = value; tiles(); });
  draw();
}

// Чек или возврат: печать и оформление возврата.
async function checkView(main, doc, lines, products) {
  const [org, returns, cashier, customer] = await Promise.all([
    pb.collection("orgs").getOne(pb.authStore.record.org),
    list("documents", { filter: pb.filter("source = {:id}", { id: doc.id }), expand: "document_lines_via_document" }),
    pb.collection("users").getOne(doc.author),
    doc.counterparty ? pb.collection("counterparties").getOne(doc.counterparty) : null,
  ]);
  const names = new Map(products.map((p) => [p.id, p.name]));
  const isReturn = doc.type === "return";
  const returned = (product) => returns.flatMap((r) => r.expand?.document_lines_via_document || [])
    .filter((l) => l.product === product).reduce((sum, l) => sum + l.qty, 0);
  const left = isReturn ? [] : lines.map((l) => ({ ...l, left: Math.round((l.qty - returned(l.product)) * 1000) / 1000 }))
    .filter((l) => l.left > 0);
  const pay = (label, value) => (value ? `<tr><td>${label}</td><td class="n">${money(value)}</td></tr>` : "");

  main.innerHTML = `<div class="card receipt">
      <h1>${esc(org.name)}</h1>
      <p>${isReturn ? "Возврат" : "Чек"} № ${doc.number} от ${new Date(doc.created).toLocaleString("ru-RU")}<br>Кассир: ${esc(cashier.name)}${customer ? "<br>Покупатель: " + esc(customer.name) : ""}</p>
      <table>${lines.map((l) => `<tr><td>${esc(names.get(l.product))}<br>${num(l.qty)} × ${money(l.price)}</td>
        <td class="n">${money(l.qty * l.price)}</td></tr>`).join("")}
        <tr><th>ИТОГО</th><th class="n">${money(doc.total)}</th></tr>
        ${isReturn ? pay("Возвращено наличными", doc.pay_cash) + pay("Возвращено на карту / QR", doc.pay_card)
            + pay("Списано из долга", -doc.debt)
          : pay("Картой / QR", doc.pay_card) + pay("Наличными", doc.received) + pay("Сдача", cents(doc.received - doc.pay_cash))
            + pay("В долг", doc.debt)}
      </table>
      <p>Товарный чек, не фискальный.</p>
    </div>
    <div class="row noprint"><button id="print">Печать</button><button class="alt" id="next">Новый чек</button></div>
    ${left.length ? `<form class="card noprint"><h2>Возврат</h2>
      ${left.map((l) => `<label>${esc(names.get(l.product))} (можно ${num(l.left)})
        <input type="number" min="0" max="${l.left}" step="0.001" data-product="${l.product}" placeholder="0"></label>`).join("")}
      <label>Вернуть деньги<select name="method">${doc.debt > 0 ? '<option value="debt">Списать из долга</option>' : ""}<option value="cash">Наличными</option><option value="card">На карту / QR</option></select></label>
      <div class="error"></div><button class="bad">Оформить возврат</button></form>` : ""}`;

  main.querySelector("#print").onclick = () => print();
  main.querySelector("#next").onclick = () => (location.hash = "kassa");
  const form = main.querySelector("form");
  const uid = newUid();
  if (form) onSubmit(form, async (v) => {
    const chosen = [...form.querySelectorAll("[data-product]")].filter((i) => Number(i.value) > 0)
      .map((i) => ({ product: i.dataset.product, qty: Number(i.value) }));
    if (!chosen.length) throw new Error("Укажите, сколько вернуть.");
    if (!confirm("Оформить возврат?")) return;
    const { id } = await pb.send(`/api/sklad/checks/${doc.id}/return`,
      { method: "POST", body: { uid, date: today(), method: v.method, lines: chosen } });
    location.hash = `docs/${id}`;
  });
}

// Долги: положительный остаток — должны (покупатель нам, мы поставщику), отрицательный — переплата.
async function debtsPage(main) {
  const [partners, debts] = await Promise.all([list("counterparties", { sort: "name" }), debtTotals()]);
  const owed = (kind) => partners.filter((c) => c.kind === kind).reduce((a, c) => a + Math.max(0, debts.get(c.id)?.left || 0), 0);
  main.innerHTML = `${header("Долги")}<div class="stats">
      <div class="card"><span class="muted">Нам должны</span><big class="good">${money(owed("customer"))} с</big></div>
      <div class="card"><span class="muted">Мы должны</span><big class="low">${money(owed("supplier"))} с</big></div></div>
    <div class="chips" id="chips"></div><div id="out"></div>`;
  chips(main.querySelector("#chips"), [["all", "Все"], ["customer", "Нам должны"], ["supplier", "Мы должны"]], (filter) => {
    const rows = partners.filter((c) => debts.has(c.id) && (filter === "all" || c.kind === filter))
      .sort((a, b) => debts.get(b.id).left - debts.get(a.id).left).map((c) => {
        const d = debts.get(c.id);
        return `<tr data-id="${c.id}"><td>${esc(c.name)}<br><span class="muted">${esc(c.phone)}</span></td><td>${KINDS[c.kind]}</td>
          <td class="n">${money(d.taken)}</td><td class="n">${money(d.paid)}</td>
          <td class="n ${d.left > 0 ? (c.kind === "supplier" ? "low" : "good") : "muted"}">${d.left < 0 ? "переплата " + money(-d.left) : money(d.left)}</td></tr>`;
      });
    main.querySelector("#out").innerHTML = table(
      `<th>Кто</th><th>Вид</th><th class="n">Всего в долг</th><th class="n">Оплачено</th><th class="n">Остаток долга</th>`,
      rows, "Долгов нет. Долг появляется, когда чек, продажу или приход оформляют «в долг».");
    main.querySelectorAll("tr[data-id]").forEach((tr) => (tr.onclick = () => (location.hash = `debts/${tr.dataset.id}`)));
  });
}

async function debtPage(main, id) {
  const [who, docs, payments, state] = await Promise.all([
    pb.collection("counterparties").getOne(id),
    list("documents", { filter: pb.filter("counterparty = {:id} && status = 'posted' && debt != 0", { id }) }),
    list("payments", { filter: pb.filter("counterparty = {:id}", { id }) }),
    pb.send("/api/sklad/shift", {}),
  ]);
  const supplier = who.kind === "supplier";
  const history = [
    ...docs.map((d) => ({ date: d.date, created: d.created, value: d.debt, doc: d.id,
      title: `${d.type === "sale" && d.shift ? "Чек" : TYPES[d.type]} № ${d.number}` })),
    ...payments.map((p) => ({ date: p.date, created: p.created, value: -p.amount, payment: p.id,
      title: `Оплата ${p.method === "cash" ? "наличными" : "картой / QR"}${p.shift ? " через кассу" : ""}${p.note ? ": " + p.note : ""}` })),
  ].sort((a, b) => (a.date + a.created).localeCompare(b.date + b.created));
  let value = 0;
  const rows = history.map((h) => {
    value = cents(value + h.value);
    return `<tr${h.doc ? ` data-id="${h.doc}"` : ""}><td>${day(h.date)}</td><td>${esc(h.title)}</td>
      <td class="n">${h.value > 0 ? "+" : ""}${money(h.value)}</td><td class="n">${money(value)}</td>
      <td>${h.payment && owner() ? `<button class="bad" data-payment="${h.payment}">×</button>` : ""}</td></tr>`;
  }).reverse();
  const uid = newUid();

  main.innerHTML = `${header(esc(who.name) + (who.phone ? " · " + esc(who.phone) : ""))}
    <div class="card"><p class="total">${value < 0 ? "Переплата " + money(-value) : (supplier ? "Мы должны " : "Должен нам ") + money(value)} сом</p></div>
    <form class="card"><div class="row">
      ${field("Сумма оплаты", "amount", value > 0 ? value : "", 'type="number" min="0.01" step="0.01" required')}
      <label>Как<select name="method"><option value="cash">Наличными</option><option value="card">Картой / QR</option></select></label>
      ${field("Дата", "date", today(), 'type="date" required')}</div>
      ${field("Комментарий", "note")}
      ${state.shift ? `<label><input type="checkbox" name="through_shift" checked> Наличные через кассу моей смены</label>` : ""}
      <div class="error"></div><button>${supplier ? "Мы заплатили" : "Нам заплатили"}</button></form>
    <div class="card" hidden></div>
    ${table(`<th>Дата</th><th>Что</th><th class="n">Сумма</th><th class="n">Долг после</th><th></th>`, rows, "Долгов и оплат не было.")}
    <button class="alt" id="back">К долгам</button>`;

  onSubmit(main.querySelector("form"), async (v) => {
    if (Number(v.amount) > Math.max(0, value) && !confirm("Сумма больше долга. Записать переплату?")) return;
    await pb.send("/api/sklad/payments", { method: "POST",
      body: { ...v, uid, counterparty: id, through_shift: v.through_shift === "on" } });
    await debtPage(main, id);
  });
  main.querySelectorAll("[data-payment]").forEach((b) => (b.onclick = (e) => {
    e.stopPropagation();
    if (confirm("Удалить оплату?")) run(main.querySelector("form"), async () => {
      await pb.send(`/api/sklad/payments/${b.dataset.payment}`, { method: "DELETE" });
      await debtPage(main, id);
    });
  }));
  main.querySelectorAll("tr[data-id]").forEach((tr) => (tr.onclick = () => (location.hash = `docs/${tr.dataset.id}`)));
  main.querySelector("#back").onclick = () => (location.hash = "debts");
}


// Страница справочника: форма сверху, список снизу, нажатие на строку открывает запись в форме.
async function directory(main, config) {
  const { title, collection, sort, form, head, row, values, remove } = config;
  const items = await list(collection, { sort });
  const draw = (item) => {
    main.innerHTML = `${header(title)}<form class="card">${form(item || {})}<div class="error"></div>
      <div class="row"><button>${item ? "Сохранить" : "Добавить"}</button>
      ${item ? '<button type="button" class="alt" id="new">Отмена</button>' : ""}
      ${item && remove ? '<button type="button" class="bad" id="del">Удалить</button>' : ""}</div></form>
      ${table(head, items.map((i) => `<tr data-id="${i.id}">${row(i)}</tr>`), "Пока пусто.")}`;
    onSubmit(main.querySelector("form"), async (v) => {
      const data = { ...values(v), org: pb.authStore.record.org };
      if (item) await pb.collection(collection).update(item.id, data);
      else await pb.collection(collection).create(data);
      await directory(main, config);
    });
    main.querySelector("#new")?.addEventListener("click", () => draw());
    main.querySelector("#del")?.addEventListener("click", (e) => confirm("Удалить?") && run(e.target.form, async () => {
      await pb.collection(collection).delete(item.id);
      await directory(main, config);
    }));
    main.querySelectorAll("tr[data-id]").forEach((tr) => (tr.onclick = () => {
      draw(items.find((i) => i.id === tr.dataset.id));
      scrollTo(0, 0);
    }));
  };
  draw();
}

async function productsPage(main) {
  const [products, warehouses, stock] = await Promise.all([
    list("products", { sort: "name" }), list("warehouses", { sort: "name" }), list("stock"),
  ]);
  main.innerHTML = `${header("Товары и остатки",
    '<button id="add">+ Товар</button><a class="button" href="#products/import">Импорт из Excel</a><a class="button" href="#docs/new-receipt">+ Приход</a>')}
    <div class="chips" id="chips"></div>
    <div class="row"><label>Поиск<input id="q" placeholder="Название, артикул, штрихкод"></label>
      <label>Склад<select id="wh">${options(warehouses, "", "Все склады")}</select></label></div>
    <div id="out"></div>`;
  let filter = "all";
  const qtyOf = (p, wh) => stock.filter((r) => r.product === p.id && (!wh || r.warehouse === wh)).reduce((a, r) => a + r.qty, 0);
  // Минимальный остаток задан на все склады вместе.
  const isLow = (p) => p.min_stock && !p.archived && qtyOf(p) < p.min_stock;
  const draw = () => {
    const wh = main.querySelector("#wh").value;
    const q = main.querySelector("#q").value.trim().toLowerCase();
    let sum = 0;
    const rows = products.filter((p) => `${p.name} ${p.sku} ${p.barcode}`.toLowerCase().includes(q))
      .filter((p) => filter === "all" ? !p.archived || qtyOf(p, wh) : filter === "low" ? isLow(p) : p.archived)
      .map((p) => {
        const qty = qtyOf(p, wh);
        sum += qty * p.cost;
        return `<tr data-id="${p.id}"><td>${esc(p.name)}<br><span class="muted">${esc(p.category)}</span></td><td>${esc(p.barcode)}</td>
          <td class="n">${money(p.buy_price)}</td><td class="n">${money(p.sale_price)}</td>
          <td class="n${isLow(p) ? " low" : ""}">${num(qty)} ${esc(p.unit)}</td></tr>`;
      });
    main.querySelector("#out").innerHTML = table(
      `<th>Товар</th><th>Штрихкод</th><th class="n">Закупка</th><th class="n">Продажа</th><th class="n">Остаток</th>`,
      rows, products.length ? "Ничего не найдено." : "Пока нет товаров. Добавьте первый или загрузите из Excel.")
      + `<p class="muted">Товара на складе по себестоимости: <b>${money(sum)} сом</b></p>`;
    main.querySelectorAll("tr[data-id]").forEach((tr) => (tr.onclick = () => open(products.find((p) => p.id === tr.dataset.id))));
  };

  const open = (p) => {
    const item = p || {};
    const price = 'type="number" min="0" step="0.01"';
    const categories = [...new Set(products.map((x) => x.category).filter(Boolean))];
    const info = p ? `<p class="muted">${warehouses.map((w) =>
      `${esc(w.name)}: <b>${num(stock.find((r) => r.product === p.id && r.warehouse === w.id)?.qty)}</b>`).join(" · ")}<br>
      Себестоимость ${money(p.cost)}${p.cost && p.sale_price ? ` · наценка ${Math.round((p.sale_price / p.cost - 1) * 100)}%` : ""}</p>` : "";
    const dialog = modal(p ? esc(p.name) : "Новый товар", `${info}<form>
      ${field("Название", "name", item.name, "required")}
      <div class="row">${field("Категория", "category", item.category, 'list="categories" maxlength="60"')}
        ${field("Единица", "unit", item.unit ?? "шт")}</div>
      <datalist id="categories">${categories.map((c) => `<option value="${esc(c)}">`).join("")}</datalist>
      <div class="row">${field("Штрихкод", "barcode", item.barcode)}${field("Артикул", "sku", item.sku)}</div>
      <div class="row">${field("Цена закупки", "buy_price", item.buy_price, price)}${field("Цена продажи", "sale_price", item.sale_price, price)}</div>
      ${field("Минимальный остаток", "min_stock", item.min_stock, 'type="number" min="0" step="0.001"')}
      ${p ? `<label><input type="checkbox" name="archived"${p.archived ? " checked" : ""}> В архиве (не продаётся)</label>` : ""}
      <div class="error"></div>
      <div class="actions"><button>${p ? "Сохранить" : "Добавить"}</button>
        ${p ? '<button type="button" class="alt" id="income">Оприходовать</button>' : ""}
        <button type="button" class="alt" data-close>Закрыть</button></div></form>`);
    onSubmit(dialog.querySelector("form"), async (v) => {
      const data = { ...v, archived: v.archived === "on", org: pb.authStore.record.org };
      if (p) await pb.collection("products").update(p.id, data);
      else await pb.collection("products").create(data);
      dialog.close();
      await productsPage(main);
    });
    dialog.querySelector("#income")?.addEventListener("click", () => {
      preload = p.id;
      location.hash = "docs/new-receipt";
    });
  };

  main.querySelector("#add").onclick = () => open();
  main.querySelector("#q").oninput = draw;
  main.querySelector("#wh").onchange = draw;
  chips(main.querySelector("#chips"), [["all", "Все"], ["low", "Заканчиваются"], ["archived", "Архив"]],
    (value) => { filter = value; draw(); });
}

async function importPage(main) {
  const warehouses = await list("warehouses", { sort: "name" });
  main.innerHTML = `${header("Импорт товаров из Excel")}
    <div class="card"><p>В файле нужна колонка «Название» или «Наименование». Остальные по желанию: Штрихкод, Артикул,
      Категория, Единица, Цена закупки, Цена продажи, Минимальный остаток, Остаток. Пустые ячейки ничего не меняют.</p>
      <div class="error"></div><button type="button" class="alt" id="template">Скачать шаблон с моими товарами</button></div>
    <div class="card"><label>Файл Excel<input type="file" id="file" accept=".xlsx,.xls"></label>
      <label>Остатки из файла оприходовать на склад<select id="wh">${options(warehouses, warehouses[0]?.id, "Не загружать остатки")}</select></label>
      <div class="error"></div><div id="preview"></div></div>
    <button type="button" class="alt" id="back">К товарам</button>`;
  const file = main.querySelector("#file");
  const warehouse = main.querySelector("#wh");
  const preview = main.querySelector("#preview");
  let version = 0; // ответ на прежний выбор файла или склада не должен заменить новый

  const summary = (r, done) => `<p><b>${done ? "Готово. Добавлено" : "Будет добавлено"}: ${r.created},
      ${done ? "обновлено" : "будет обновлено"}: ${r.updated}</b>${r.stocked ? `, остатки по ${r.stocked} товарам` : ""}</p>
    ${r.noCost ? `<p class="low">У ${r.noCost} товаров с остатком нет цены закупки: себестоимость будет 0, прибыль завышена.</p>` : ""}
    ${r.skippedStock ? `<p class="muted">У ${r.skippedStock} товаров уже есть движения на складе, их остаток не меняется. Для них сделайте инвентаризацию.</p>` : ""}
    ${r.errors.length ? `<p class="low">Строки с ошибками (${r.errors.length}) ${done ? "не загружены" : "не загрузятся"}:</p>
      <ul>${r.errors.slice(0, 50).map((x) => `<li>Строка ${x.line}: ${esc(x.message)}</li>`).join("")}</ul>` : ""}`;

  const check = () => {
    const mine = ++version;
    preview.innerHTML = "";
    if (!file.files[0]) return;
    run(preview, async () => {
      const { rows, found } = await excel.readFile(file.files[0]);
      const body = { rows, warehouse: warehouse.value, date: today() };
      const result = await pb.send("/api/sklad/import", { method: "POST", body: { ...body, dry: true } });
      if (mine !== version) return;
      preview.innerHTML = `<p class="muted">Найдены колонки: ${esc(found.join(", "))}</p>${summary(result)}
        ${result.created + result.updated ? '<button type="button" id="apply">Загрузить</button>' : ""}`;
      preview.querySelector("#apply")?.addEventListener("click", () => run(preview, async () => {
        file.disabled = warehouse.disabled = true;
        try {
          const done = await pb.send("/api/sklad/import", { method: "POST", body });
          preview.innerHTML = summary(done, true);
          file.value = "";
        } finally {
          file.disabled = warehouse.disabled = false;
        }
      }));
    });
  };
  file.onchange = check;
  warehouse.onchange = check;
  main.querySelector("#template").onclick = (e) => run(e.target.parentElement,
    async () => excel.download(await list("products", { sort: "name", filter: "archived = false" })));
  main.querySelector("#back").onclick = () => (location.hash = "products");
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
  main.innerHTML = `${header("Документы", NEW_TYPES
    .map((type) => `<a class="button" href="#docs/new-${type}">+ ${TYPES[type]}</a>`).join(""))}
    <div class="chips" id="chips"></div><div id="out"></div>`;
  const group = (d) => (d.type === "sale" && d.shift ? "check" : d.type);
  chips(main.querySelector("#chips"), [["all", "Все"], ["check", "Чеки"], ...Object.entries(TYPES)], (filter) => {
    main.querySelector("#out").innerHTML = table(
      `<th>Документ</th><th>Дата</th><th>Склад</th><th>Контрагент</th><th class="n">Сумма</th>`,
      docs.filter((d) => filter === "all" || group(d) === filter).map((d) =>
        `<tr data-id="${d.id}"><td>${docTitle(d)}${d.status === "draft" ? ' <span class="muted">(черновик)</span>' : ""}</td>
        <td>${day(d.date)}</td><td>${esc(d.expand?.warehouse?.name)}${d.expand?.to_warehouse ? " → " + esc(d.expand.to_warehouse.name) : ""}</td>
        <td>${esc(d.expand?.counterparty?.name)}</td><td class="n">${money(d.total)}${d.debt > 0 ? `<br><span class="low">в долг ${money(d.debt)}</span>` : ""}</td></tr>`),
      "Документов нет.");
    main.querySelectorAll("tr[data-id]").forEach((tr) => (tr.onclick = () => (location.hash = `docs/${tr.dataset.id}`)));
  });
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
  if (doc.shift) return checkView(main, doc, saved, products);
  const posted = doc.status === "posted";
  const priced = type === "receipt" || type === "sale";
  const lines = saved.map((l) => ({ product: l.product, qty: l.qty, price: l.price }));
  if (isNew && preload) {
    const p = products.find((x) => x.id === preload);
    if (p) lines.push({ product: p.id, qty: 1, price: p.buy_price || 0 });
  }
  preload = null;
  const byId = new Map(products.map((p) => [p.id, p]));
  const lock = posted ? " disabled" : "";

  main.innerHTML = `${header(`${TYPES[type]} ${doc.number ? "№ " + doc.number : "(новый)"}${posted ? " · проведён" : ""}`)}
    <form class="card">
      <div class="row">
        <label>Дата<input type="date" name="date" value="${esc(doc.date.slice(0, 10))}" required${lock}></label>
        <label>${type === "transfer" ? "Откуда" : "Склад"}<select name="warehouse" required${lock}>${options(warehouses, doc.warehouse)}</select></label>
        ${type === "transfer" ? `<label>Куда<select name="to_warehouse" required${lock}>${options(warehouses, doc.to_warehouse, "Выберите")}</select></label>` : ""}
        ${priced ? `<label>${type === "receipt" ? "Поставщик" : "Покупатель"}<select name="counterparty"${lock}>${options(
          partners.filter((c) => c.kind === (type === "receipt" ? "supplier" : "customer")), doc.counterparty, "—")}</select></label>` : ""}
      </div>
      ${priced ? `<div class="row">${field("Из них в долг, сом", "debt", doc.debt || "", 'type="number" min="0" step="0.01"' + lock)}
        ${posted ? "" : '<label><input type="checkbox" name="debt_all"> Вся сумма в долг</label>'}</div>` : ""}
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
  const products = await list("products");
  const names = new Map(products.map((p) => [p.id, p.name]));
  main.innerHTML = `${header("Прибыль по товарам", '<button type="button" class="alt" id="excel">Скачать Excel</button>')}
    <div class="chips" id="chips"></div>
    <div class="row"><label>С<input type="date" id="from"></label><label>По<input type="date" id="to" value="${today()}"></label></div>
    <div id="out"></div><div class="error"></div>`;
  let rows = [], version = 0;
  const draw = async () => {
    const mine = ++version;
    const from = main.querySelector("#from").value, to = main.querySelector("#to").value;
    const moves = (await salesSince(from || "2000-01-01")).filter((m) => m.expand?.document?.date.slice(0, 10) <= to);
    if (mine !== version) return;
    rows = byProduct(moves).map(([id, r]) => [names.get(id), r.qty, cents(r.revenue), cents(r.cost), cents(r.revenue - r.cost)]);
    const sum = (i) => rows.reduce((a, r) => a + r[i], 0);
    main.querySelector("#out").innerHTML = `<div class="stats">
      ${[["Выручка", 2], ["Себестоимость", 3], ["Прибыль", 4]].map(([label, i]) =>
        `<div class="card"><span class="muted">${label}</span><big class="${i === 4 ? "good" : ""}">${money(sum(i))} с</big></div>`).join("")}</div>`
      + table(`<th>Товар</th><th class="n">Продано</th><th class="n">Выручка</th><th class="n">Себестоимость</th><th class="n">Прибыль</th>`,
        rows.map((r) => `<tr><td>${esc(r[0])}</td><td class="n">${num(r[1])}</td><td class="n">${money(r[2])}</td>
          <td class="n">${money(r[3])}</td><td class="n good">${money(r[4])}</td></tr>`), "За эти дни продаж нет.");
  };
  const show = () => run(main, draw);
  main.querySelector("#from").onchange = main.querySelector("#to").onchange = show;
  main.querySelector("#excel").onclick = () => run(main, () => excel.report(
    ["Товар", "Продано", "Выручка", "Себестоимость", "Прибыль"], rows));
  chips(main.querySelector("#chips"), [["0", "Сегодня"], ["6", "Неделя"], ["29", "Месяц"]], (days) => {
    main.querySelector("#from").value = shiftDay(-Number(days));
    main.querySelector("#to").value = today();
    show();
  });
}

function passwordPage(main) {
  const attrs = 'type="password" required';
  main.innerHTML = `${header("Сменить пароль")}<form class="card auth">
    ${field("Старый пароль", "old", "", attrs + ' autocomplete="current-password"')}
    ${field("Новый пароль", "password", "", attrs + ' minlength="8" autocomplete="new-password"')}
    ${field("Новый пароль ещё раз", "repeat", "", attrs + ' minlength="8" autocomplete="new-password"')}
    <div class="error"></div><p id="done"></p><button>Сменить</button></form>`;
  const form = main.querySelector("form");
  onSubmit(form, async (v) => {
    main.querySelector("#done").textContent = "";
    if (v.password !== v.repeat) throw new Error("Новые пароли не совпадают.");
    const { phone } = pb.authStore.record;
    await pb.send("/api/sklad/password", { method: "POST", body: { old: v.old, password: v.password } });
    // Прежний вход больше не действует, входим заново с новым паролем.
    pb.authStore.clear();
    await pb.collection("users").authWithPassword(phone, v.password);
    form.reset();
    main.querySelector("#done").textContent = "Пароль изменён. На других устройствах нужно войти заново.";
  });
}

async function staffPage(main) {
  const [users, shifts, todays] = await Promise.all([
    list("users", { sort: "name" }),
    owner() ? list("shifts", { filter: "status = 'open'", expand: "cashier,warehouse" }) : [],
    list("documents", { filter: pb.filter("type = 'sale' && shift != '' && date >= {:d}", { d: today() + " 00:00:00" }) }),
  ]);
  const staff = users.filter((u) => u.role === "staff");
  const others = shifts.filter((s) => s.cashier !== pb.authStore.record.id);
  main.innerHTML = `${header("Сотрудники")}${owner() ? `<form class="card"><div class="row">${field("Имя", "name", "", "required")}
    ${field("Телефон", "phone", "+996", "required")}${field("Пароль", "password", "", 'type="password" minlength="8" required')}</div>
    <div class="error"></div><button>Добавить</button></form>` : ""}
    ${table('<th>Имя</th><th>Телефон</th><th>Роль</th><th class="n">Чеков сегодня</th><th></th>', users.map((u) =>
      `<tr><td>${esc(u.name)}${u.blocked ? ' <span class="low">(заблокирован)</span>' : ""}</td><td>${esc(u.phone)}</td>
      <td>${u.role === "owner" ? "Владелец" : "Сотрудник"}</td><td class="n">${todays.filter((d) => d.author === u.id).length}</td>
      <td>${owner() && u.role === "staff" ? `<button type="button" class="${u.blocked ? "alt" : "bad"}" data-block="${u.id}">
        ${u.blocked ? "Разблокировать" : "Заблокировать"}</button>` : ""}</td></tr>`), "Пока пусто.")}
    <p class="error" id="listerror"></p>
    ${others.map((s) => `<form class="card" data-shift="${s.id}"><p>Открыта смена: <b>${esc(s.expand?.cashier?.name)}</b>,
      ${esc(s.expand?.warehouse?.name)}, с ${new Date(s.created).toLocaleString("ru-RU")}</p>
      <div class="row">${field("Посчитано наличных в кассе", "closing_cash", "", 'type="number" min="0" step="0.01" required')}</div>
      <div class="error"></div><button class="alt">Закрыть эту смену</button></form>`).join("")}
    ${owner() && staff.length ? `<form class="card" id="reset"><h2>Сотрудник забыл пароль</h2><div class="row">
      <label>Сотрудник<select name="id">${options(staff)}</select></label>
      ${field("Новый пароль", "password", "", 'type="password" minlength="8" required autocomplete="new-password"')}</div>
      <div class="error"></div><p id="done"></p><button class="alt">Задать новый пароль</button></form>` : ""}`;
  const reset = main.querySelector("#reset");
  if (reset) onSubmit(reset, async (v) => {
    reset.querySelector("#done").textContent = "";
    await pb.send(`/api/sklad/staff/${v.id}/password`, { method: "POST", body: { password: v.password } });
    reset.elements.password.value = "";
    reset.querySelector("#done").textContent = "Готово. Передайте сотруднику новый пароль.";
  });
  main.querySelectorAll("[data-block]").forEach((button) => (button.onclick = () => {
    const user = users.find((u) => u.id === button.dataset.block);
    if (!user.blocked && !confirm(`Заблокировать: ${user.name}? Вход закроется на всех устройствах.`)) return;
    run(main, async () => {
      await pb.send(`/api/sklad/staff/${user.id}/block`, { method: "POST", body: { blocked: !user.blocked } });
      await staffPage(main);
    });
  }));
  main.querySelectorAll("form[data-shift]").forEach((shiftForm) => onSubmit(shiftForm, async (v) => {
    if (!confirm("Закрыть смену сотрудника?")) return;
    await pb.send(`/api/sklad/shifts/${shiftForm.dataset.shift}/close`, { method: "POST", body: v });
    await staffPage(main);
  }));
  const form = main.querySelector("form:not(#reset):not([data-shift])");
  if (form) onSubmit(form, async (v) => {
    await pb.send("/api/sklad/staff", { method: "POST", body: v });
    await staffPage(main);
  });
}

addEventListener("hashchange", render);
render();
