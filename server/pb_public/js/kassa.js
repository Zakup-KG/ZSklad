// Касса: смена, чек, продажа в долг, внесение и изъятие, отчёт по смене, просмотр чека и возврат.
import { pb, list, get, post, esc, num, money, cents, moment, today, newId, org, owner, go, options, field, PRICE, table, header, chips,
  modal, toast, run, onSubmit, printNode, rowLinks, findByCode, findByText, matches } from "./core.js";
import { onScan, beep } from "./scanner.js";
import { unknownCode } from "./products.js";

// Набранный чек хранится в браузере: не пропадёт при перезагрузке. uid не даёт пробить его дважды, если связь
// оборвалась в момент продажи.
const key = () => "check:" + pb.authStore.record.id;
const freshCheck = () => ({ uid: newId(), lines: [] });
function loadCheck() {
  try {
    const saved = JSON.parse(localStorage.getItem(key()));
    if (saved?.uid && Array.isArray(saved.lines)) return saved;
  } catch { /* испорченная запись */ }
  return freshCheck();
}
const saveCheck = (check) => localStorage.setItem(key(), JSON.stringify(check));

const shiftLines = (s, t) => [
  ["Чеков", t.count, true], ["Было в кассе на начало", s.opening_cash], ["Продажи наличными", t.sale_cash],
  ["Продажи картой / QR", t.sale_card], ["Продажи в долг", t.sale_debt], ["Возвраты наличными", -t.return_cash],
  ["Возвраты на карту / QR", -t.return_card], ["Вернули долги наличными", t.debt_in], ["Заплатили поставщикам", -t.paid_out],
  ["Внесли в кассу", t.cash_in], ["Изъяли из кассы", -t.cash_out],
].filter(([, value], i) => value || i < 4)
  .map(([label, value, count]) => `<tr><td>${label}</td><td class="n">${count ? value : money(value)}</td></tr>`).join("");

// Отчёт по закрытой смене.
async function shiftReport(id) {
  const [{ shift: s, totals: t }, company] = await Promise.all([get("shifts/" + id), pb.collection("orgs").getOne(org())]);
  const cashier = await pb.collection("users").getOne(s.cashier).catch(() => null);
  const dialog = modal("Отчёт по смене", `<div class="receipt"><p><b>${esc(company.name)}</b><br>Кассир: ${esc(cashier?.name)}<br>
      ${moment(s.created)} — ${moment(s.closed_at)}</p><table>${shiftLines(s, t)}
      <tr><th>Должно быть</th><th class="n">${money(s.expected_cash)}</th></tr>
      <tr><th>Посчитано</th><th class="n">${money(s.closing_cash)}</th></tr>
      <tr><th>Разница</th><th class="n">${money(s.closing_cash - s.expected_cash)}</th></tr></table></div>
    <div class="actions"><button type="button" id="print">Печать</button><button type="button" class="alt" data-close>Закрыть</button></div>`);
  dialog.querySelector("#print").onclick = () => printNode(dialog.querySelector(".receipt"));
}

export async function kassaPage(main) {
  const [state, products, warehouses, customers, shifts] = await Promise.all([
    get("shift"), list("products", { sort: "name" }), list("warehouses", { sort: "name" }),
    list("counterparties", { sort: "name", filter: "kind = 'customer'" }),
    pb.collection("shifts").getList(1, 10, { filter: "status = 'closed'", sort: "-created", expand: "cashier,warehouse" }),
  ]);
  const history = shifts.items.length ? `<h2>Закрытые смены</h2>${table(
    `<th>Закрыта</th><th>Кассир</th><th>Склад</th><th class="n">Должно быть</th><th class="n">В кассе</th><th class="n">Разница</th>`,
    shifts.items.map((s) => {
      const diff = cents(s.closing_cash - s.expected_cash);
      return `<tr data-id="${s.id}" data-shift><td>${moment(s.closed_at)}</td><td>${esc(s.expand?.cashier?.name)}</td>
        <td>${esc(s.expand?.warehouse?.name)}</td><td class="n">${money(s.expected_cash)}</td>
        <td class="n">${money(s.closing_cash)}</td><td class="n${diff < 0 ? " low" : ""}">${money(diff)}</td></tr>`;
    }), "")}` : "";
  const bindHistory = () => main.querySelectorAll("tr[data-shift]")
    .forEach((tr) => (tr.onclick = () => run(main, () => shiftReport(tr.dataset.id))));

  if (!state.shift) {
    main.innerHTML = `${header("Касса")}<form class="card"><div class="row">
      <label>Склад (магазин)<select name="warehouse" required>${options(warehouses)}</select></label>
      ${field("Наличные в кассе сейчас", "opening_cash", "0", PRICE + " required")}</div>
      <div class="error"></div><button>Открыть смену</button></form>${history}`;
    onSubmit(main.querySelector("form"), async (v) => {
      await post("shift/open", v);
      await kassaPage(main);
    });
    bindHistory();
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
  let check = loadCheck();
  check.lines = check.lines.filter((l) => byId.has(l.product) && !byId.get(l.product).archived);
  let category = "";

  main.innerHTML = `${header("Касса · " + esc(warehouses.find((w) => w.id === warehouse)?.name),
      '<button type="button" class="alt" id="clear">Очистить чек</button><button type="button" class="alt" id="cash">Внести / изъять</button><button type="button" class="alt" id="close">Закрыть смену</button>')}
    <div class="kassa">
      <section>
        <div class="chips" id="chips"></div>
        <label>Поиск<input id="add" autocomplete="off" placeholder="Название, артикул или штрихкод"></label>
        <div class="tiles" id="tiles"></div>
      </section>
      <form class="card" id="sale">
        <h2>Чек</h2>
        <div id="cart"></div>
        <p class="total"><span>Итого</span><span id="total"></span></p>
        <div class="row">${field("Получено наличными", "received", "", PRICE + ' placeholder="без сдачи"')}
          ${field("Часть картой / QR", "pay_card", "", PRICE)}</div>
        <p id="change"></p><div class="error" role="alert"></div>
        <button class="wide" value="cash">Наличными</button>
        <div class="pay"><button class="alt" value="card">Картой / QR</button><button type="button" class="bad" id="debt">В долг</button></div>
      </form>
    </div>
    <div class="card">Чеков: <b>${t.count}</b> · наличными ${money(t.sale_cash)} · картой ${money(t.sale_card)} · в долг ${money(t.sale_debt)}
      · <b>в кассе должно быть ${money(t.expected_cash)} сом</b></div>
    ${table(`<th>Чек смены</th><th>Время</th><th class="n">Сумма</th>`, checks.map((d) =>
      `<tr data-id="${d.id}"><td>${d.type === "return" ? "Возврат" : "Чек"} № ${d.number}</td>
      <td>${new Date(d.created).toLocaleTimeString("ru-RU")}</td><td class="n">${money(d.type === "return" ? -d.total : d.total)}</td></tr>`), "Чеков пока нет.")}
    ${history}`;

  const form = main.querySelector("#sale");
  const add = main.querySelector("#add");
  const price = (l) => byId.get(l.product).sale_price;
  const sumOf = (l) => cents(l.qty * price(l));
  const total = () => cents(check.lines.reduce((sum, l) => sum + sumOf(l), 0));
  const error = (text) => (form.querySelector(".error").textContent = text);
  const sums = () => {
    main.querySelector("#total").textContent = money(total()) + " с";
    const received = form.elements.received.value;
    const change = cents(Number(received) - (total() - Number(form.elements.pay_card.value)));
    main.querySelector("#change").innerHTML = received === "" ? "" : change < 0
      ? `<span class="low">Не хватает ${money(-change)} сом</span>` : `<b>Сдача: ${money(change)} сом</b>`;
  };
  const draw = () => {
    saveCheck(check);
    main.querySelector("#cart").innerHTML = check.lines.map((l, i) => {
      const p = byId.get(l.product);
      return `<div class="cartline"><div>${esc(p.name)}<br><span class="muted">${money(price(l))} за ${esc(p.unit || "шт")}</span>
        ${l.qty > (left.get(p.id) || 0) ? `<br><span class="low">на складе ${num(left.get(p.id))}</span>` : ""}</div>
      <span class="step"><button type="button" class="alt" aria-label="Меньше" data-step="-1" data-i="${i}">−</button>
      <input type="number" aria-label="Количество" min="0.001" step="0.001" inputmode="decimal" value="${l.qty}" data-i="${i}" required>
      <button type="button" class="alt" aria-label="Больше" data-step="1" data-i="${i}">+</button></span>
      <b data-sum="${i}">${money(sumOf(l))}</b></div>`;
    }).join("") || '<p class="muted">Отсканируйте товар или нажмите на него слева.</p>';
    sums();
  };
  const change = (i, step) => {
    const line = check.lines[i];
    line.qty = Math.round((line.qty + step) * 1000) / 1000;
    if (line.qty <= 0) check.lines.splice(i, 1);
    draw();
  };
  const put = (p) => {
    error("");
    if (!p.sale_price) {
      beep(false);
      return error(`У товара «${p.name}» нет цены продажи. Укажите её в разделе «Товары».`);
    }
    const i = check.lines.findIndex((l) => l.product === p.id);
    if (i >= 0) return change(i, 1);
    check.lines.push({ product: p.id, qty: 1 });
    draw();
  };
  const tiles = () => {
    const found = goods.filter((p) => (!category || p.category === category) && matches(p, add.value));
    main.querySelector("#tiles").innerHTML = found.slice(0, 60).map((p) => `<button type="button" data-p="${p.id}">
      <span>${esc(p.name)}</span><span><span><b>${p.sale_price ? money(p.sale_price) + " с" : "нет цены"}</b><span class="${left.get(p.id) > 0 ? "muted" : "low"}">${num(left.get(p.id))} ${esc(p.unit)}</span></span></span></button>`).join("")
      + (found.length > 60 ? `<p class="muted">Ещё ${found.length - 60}. Уточните поиск.</p>` : "")
      || `<p class="muted">${goods.length ? "Ничего не найдено." : "Сначала добавьте товары."}</p>`;
  };
  main.querySelector("#tiles").onclick = (e) => {
    const button = e.target.closest("[data-p]");
    if (button) put(byId.get(button.dataset.p));
  };
  add.addEventListener("input", tiles);
  add.addEventListener("keydown", (e) => {
    if (e.key !== "Enter") return;
    e.preventDefault();
    if (!add.value.trim()) return;
    const p = findByText(goods, add.value);
    if (!p) return error("Товар не найден.");
    add.value = "";
    tiles();
    put(p);
  });
  // После нового товара или кода экран обновляется, а чек остаётся.
  const ready = async (p) => {
    if (p.sale_price) {
      const line = check.lines.find((l) => l.product === p.id);
      if (line) line.qty += 1; else check.lines.push({ product: p.id, qty: 1 });
      saveCheck(check);
    }
    await kassaPage(main);
  };
  onScan(main, (code) => {
    const p = findByCode(products, code);
    if (!p) return unknownCode(code, { products, warehouse, onReady: ready });
    if (p.archived) { beep(false); return error(`Товар «${p.name}» в архиве.`); }
    if (p.sale_price) { beep(); toast(p.name); }
    put(p);
  });
  form.addEventListener("input", (e) => {
    const i = e.target.dataset.i;
    if (i !== undefined) {
      check.lines[i].qty = Number(e.target.value);
      main.querySelector(`[data-sum="${i}"]`).textContent = money(sumOf(check.lines[i]));
      saveCheck(check);
    }
    sums();
  });
  main.querySelector("#cart").addEventListener("click", (e) => {
    const { step, i } = e.target.dataset;
    if (step) change(Number(i), Number(step));
  });

  const sell = async (body) => {
    try {
      const { id } = await post("checks", { ...body, uid: check.uid, total: total(), date: today(), lines: check.lines });
      saveCheck(freshCheck());
      go("docs/" + id);
    } catch (e) {
      if (e.response?.data?.uid?.code === "check_exists") {
        check.uid = newId();
        saveCheck(check);
      }
      throw e;
    }
  };
  onSubmit(form, async (v, button) => {
    if (!check.lines.length) throw new Error("Сначала добавьте товар в чек.");
    const card = button?.value === "card";
    await sell({ received: card ? "" : v.received, pay_card: card ? total() : v.pay_card });
  });
  main.querySelector("#debt").onclick = () => {
    if (!check.lines.length) return error("Сначала добавьте товар в чек.");
    const dialog = modal("Продажа в долг", `<p class="total"><span>Чек</span><span>${money(total())} с</span></p><form>
      <label>Покупатель<select name="counterparty">${options(customers, "", "Новый покупатель")}</select></label>
      <div class="row">${field("Имя нового", "name", "", 'maxlength="150"')}${field("Телефон", "phone", "", 'type="tel" maxlength="30"')}</div>
      ${field("Сейчас заплатил наличными", "paid", "", PRICE + ' placeholder="0"')}
      <div class="error"></div><div class="actions"><button>Записать в долг</button>
      <button type="button" class="alt" data-close>Отмена</button></div></form>`);
    onSubmit(dialog.querySelector("form"), async (v) => {
      const paid = Number(v.paid);
      if (paid >= total()) throw new Error("Оплачено всё, долга нет.");
      let counterparty = v.counterparty;
      if (!counterparty) {
        if (!v.name.trim()) throw new Error("Выберите покупателя или введите имя нового.");
        const created = await pb.collection("counterparties").create({ name: v.name.trim(), phone: v.phone, kind: "customer", org: org() });
        customers.push(created);
        // Если чек не пройдёт, повторная попытка не создаст второго покупателя.
        dialog.querySelector("select").add(new Option(created.name, created.id, true, true));
        counterparty = created.id;
      }
      await sell({ counterparty, debt: cents(total() - paid) });
      dialog.close();
    });
  };
  main.querySelector("#clear").onclick = () => {
    check = freshCheck();
    form.reset();
    error("");
    draw();
  };
  main.querySelector("#cash").onclick = () => {
    const uid = newId();
    const dialog = modal("Наличные в кассе", `<p class="muted">Должно быть: ${money(t.expected_cash)} сом</p><form>
      <label>Что делаем<select name="kind"><option value="out">Изъять из кассы</option><option value="in">Внести в кассу</option></select></label>
      ${field("Сумма", "amount", "", PRICE + " required")}${field("Комментарий", "note", "", 'maxlength="300" placeholder="Например: сдача, выручка в банк"')}
      <div class="error"></div><div class="actions"><button>Записать</button><button type="button" class="alt" data-close>Отмена</button></div></form>`);
    onSubmit(dialog.querySelector("form"), async (v) => {
      await post("shift/cash", { ...v, uid });
      dialog.close();
      await kassaPage(main);
    });
  };
  main.querySelector("#close").onclick = () => run(main, async () => {
    const now = await get("shift");
    if (!now.shift) return kassaPage(main);
    const dialog = modal("Закрыть смену", `<table>${shiftLines(now.shift, now.totals)}
      <tr><th>Должно быть в кассе</th><th class="n">${money(now.totals.expected_cash)}</th></tr></table><form>
      ${field("Посчитано наличных в кассе", "closing_cash", "", PRICE + " required")}
      <div class="error"></div><div class="actions"><button>Закрыть смену</button><button type="button" class="alt" data-close>Отмена</button></div></form>`);
    onSubmit(dialog.querySelector("form"), async (v) => {
      const closed = await post("shift/close", v);
      dialog.close();
      await kassaPage(main);
      await shiftReport(closed.id);
    });
  });
  rowLinks(main, "docs/");
  bindHistory();
  const categories = [...new Set(goods.map((p) => p.category).filter(Boolean))].sort();
  chips(main.querySelector("#chips"), [["", "Все"], ...categories.map((c) => [c, c])],
    (value) => { category = value; tiles(); });
  draw();
}

// Чек или возврат: печать и оформление возврата.
export async function checkView(main, doc, lines, products) {
  const [company, returns, cashier, customer] = await Promise.all([
    pb.collection("orgs").getOne(org()),
    list("documents", { filter: pb.filter("source = {:id}", { id: doc.id }), expand: "document_lines_via_document" }),
    pb.collection("users").getOne(doc.author).catch(() => null),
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
      <h2>${esc(company.name)}</h2>
      <p>${isReturn ? "Возврат" : "Чек"} № ${doc.number} от ${moment(doc.created)}<br>Кассир: ${esc(cashier?.name)}${customer ? "<br>Покупатель: " + esc(customer.name) : ""}</p>
      <table>${lines.map((l) => `<tr><td>${esc(names.get(l.product))}<br>${num(l.qty)} × ${money(l.price)}</td>
        <td class="n">${money(cents(l.qty * l.price))}</td></tr>`).join("")}
        <tr><th>ИТОГО</th><th class="n">${money(doc.total)}</th></tr>
        ${isReturn ? pay("Возвращено наличными", doc.pay_cash) + pay("Возвращено на карту / QR", doc.pay_card)
            + pay("Списано из долга", -doc.debt)
          : pay("Картой / QR", doc.pay_card) + pay("Наличными", doc.received) + pay("Сдача", cents(doc.received - doc.pay_cash))
            + pay("В долг", doc.debt)}
      </table>
      <p>Товарный чек, не фискальный.</p>
    </div>
    <div class="row"><button id="next">Новый чек</button><button class="alt" id="print">Печать</button>
      ${left.length ? '<button class="bad" id="back">Возврат</button>' : ""}</div>
    ${returns.length ? `<p class="muted">Возвраты: ${returns.map((r) => `<a href="#docs/${r.id}">№ ${r.number} на ${money(r.total)}</a>`).join(", ")}</p>` : ""}`;

  main.querySelector("#print").onclick = () => printNode(main.querySelector(".receipt"));
  main.querySelector("#next").onclick = () => go("kassa");
  main.querySelector("#back")?.addEventListener("click", () => {
    const uid = newId();
    const dialog = modal("Возврат по чеку № " + doc.number, `<form>
      ${left.map((l) => `<label>${esc(names.get(l.product))} (можно ${num(l.left)})
        <input type="number" min="0" max="${l.left}" step="0.001" inputmode="decimal" data-product="${l.product}" placeholder="0"></label>`).join("")}
      <label>Вернуть деньги<select name="method">${doc.debt > 0 ? '<option value="debt">Списать из долга</option>' : ""}<option value="cash">Наличными</option><option value="card">На карту / QR</option></select></label>
      <div class="error"></div><div class="actions"><button class="bad">Оформить возврат</button>
      <button type="button" class="alt" data-close>Отмена</button></div></form>`);
    const form = dialog.querySelector("form");
    onSubmit(form, async (v) => {
      const chosen = [...form.querySelectorAll("[data-product]")].filter((i) => Number(i.value) > 0)
        .map((i) => ({ product: i.dataset.product, qty: Number(i.value) }));
      if (!chosen.length) throw new Error("Укажите, сколько вернуть.");
      const { id } = await post(`checks/${doc.id}/return`, { uid, date: today(), method: v.method, lines: chosen });
      dialog.close();
      go("docs/" + id);
    });
  });
  // Отсканировали следующий товар, не нажав «Новый чек».
  onScan(main, (code) => {
    const p = findByCode(products, code);
    if (p && !p.archived && p.sale_price) {
      const check = loadCheck();
      const line = check.lines.find((l) => l.product === p.id);
      if (line) line.qty += 1; else check.lines.push({ product: p.id, qty: 1 });
      saveCheck(check);
      beep();
    } else beep(false);
    go("kassa");
  });
}
