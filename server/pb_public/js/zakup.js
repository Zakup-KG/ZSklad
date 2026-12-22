// Закуп: подключение магазина к Zakup.KG, приёмка доставленных заказов и заказ того, что заканчивается.
import { pb, list, get, post, remove, esc, num, money, cents, day, moment, today, newId, owner, go, options, field, PRICE, QTY, table,
  header, chips, toast, run, onSubmit, rowLinks } from "./core.js";
import { pickProduct } from "./products.js";

const STATUS = { new: "Отправлен поставщику", in_work: "Принят в работу", rejected: "Отклонён", delivered: "Доставлен" };

function stage(o) {
  if (o.status !== "delivered") return `${STATUS[o.status] || o.status}${o.status === "in_work" && o.delivery_date ? ", доставка " + day(o.delivery_date) : ""}${o.reject ? ": " + esc(o.reject) : ""}`;
  if (o.receipt) return o.receipt.status === "posted" ? '<span class="good">На складе</span>' : "Приход отменён, лежит черновиком";
  if (o.waiting) return '<span class="low">Ждёт приёмки</span>';
  return o.skipped ? "Отложен, не принимаем" : "Доставлен до подключения склада";
}

function connectForm(main, state) {
  main.innerHTML = `${header("Закуп")}<div class="card"><h2>${state.broken ? "Войдите в Zakup.KG заново" : "Подключите Zakup.KG"}</h2>
    <p>${state.broken ? "Пароль в Zakup.KG сменили, или вход устарел." : "Доставленные заказы будут приниматься на склад в пару нажатий, а то, что заканчивается, можно сразу заказать у поставщиков."}</p>
    ${owner() ? `<form class="narrow">${field("Телефон в Zakup.KG", "phone", state.phone || pb.authStore.record.phone, 'type="tel" required')}
      ${field("Пароль от Zakup.KG", "password", "", 'type="password" required autocomplete="off"')}
      <p class="muted">Пароль не сохраняется.</p><div class="error"></div><button>Подключить</button></form>`
      : '<p class="muted">Подключить может только владелец.</p>'}</div>`;
  const form = main.querySelector("form");
  if (form) onSubmit(form, async (v) => {
    await post("zakup/connect", v);
    toast("Zakup.KG подключён");
    await zakupPage(main);
  });
}

export async function zakupPage(main) {
  const state = await get("zakup");
  if (!state.configured) {
    main.innerHTML = `${header("Закуп")}<div class="card">Связь с Zakup.KG на этом сервере не настроена. Её включает администратор:
      переменная <b>ZAKUP_URL</b>, подробности в файле server/deploy/README.md.</div>`;
    return;
  }
  if (!state.connected || state.broken) return connectForm(main, state);

  main.innerHTML = `${header("Закуп", `<a class="button" href="#zakup/buy">Заказать, что заканчивается</a>${/^https?:/.test(state.site)
      ? `<a class="button" href="${esc(state.site)}" target="_blank" rel="noopener">Открыть Zakup.KG</a>` : ""}`)}
    <div class="chips" id="chips"></div><div id="out"><p class="muted">Спрашиваем Zakup.KG…</p></div><div class="error"></div>
    <p class="muted">Подключён магазин «${esc(state.company)}», ${esc(state.phone)}. ${owner() ? '<a href="#" id="off">Отключить</a>' : ""}</p>`;
  main.querySelector("#off")?.addEventListener("click", (e) => {
    e.preventDefault();
    if (confirm("Отключить Zakup.KG? Принятые товары и документы останутся.")) run(main, async () => {
      await remove("zakup");
      await zakupPage(main);
    });
  });
  const failed = await run(main, async () => {
    const orders = await get("zakup/orders");
    const draw = (filter) => {
      const found = orders.filter((o) => filter === "all" || (filter === "wait" ? o.waiting || o.pay : o.status === "new" || o.status === "in_work"));
      main.querySelector("#out").innerHTML = table(`<th>Заказ</th><th>Поставщик</th><th>Состояние</th><th class="n">Сумма</th><th></th>`,
        found.map((o) => `<tr data-id="${o.id}"><td>№ ${o.number}<br><span class="muted">${day(o.delivered_at || o.created)}</span></td>
          <td>${esc(o.supplier)}</td><td>${stage(o)}${o.pay ? `<br><span class="low">в Zakup.KG долг погашен</span>` : ""}</td><td class="n">${money(o.total)}</td>
          <td class="n">${o.waiting ? '<button type="button">Принять</button>' : o.pay ? `<button type="button" class="alt" data-pay="${o.id}">Записать оплату</button>` : ""}</td></tr>`),
        filter === "wait" ? "Принимать пока нечего. Заказ появится здесь, когда доставщик отметит его доставленным." : "Заказов нет.");
      rowLinks(main, "zakup/");
      main.querySelectorAll("[data-pay]").forEach((b) => (b.onclick = (e) => {
        e.stopPropagation();
        const o = orders.find((x) => x.id === b.dataset.pay);
        if (confirm(`Записать, что мы заплатили «${o.supplier}» ${money(o.pay)} сом? Касса смены не изменится.`)) run(main, async () => {
          await post("payments", { uid: "zkg-pay:" + o.id, counterparty: o.counterparty, amount: o.pay, method: "cash", date: today(),
            note: "Zakup.KG, заказ № " + o.number });
          toast("Оплата записана");
          await zakupPage(main);
        });
      }));
    };
    const count = orders.filter((o) => o.waiting).length;
    chips(main.querySelector("#chips"), [["wait", "Ждут приёмки" + (count ? ` (${count})` : "")], ["way", "В пути"], ["all", "Все"]], draw,
      count || !orders.some((o) => o.status === "new" || o.status === "in_work") ? "wait" : "way");
  });
  if (failed) {
    main.querySelector("#out").innerHTML = "";
    const now = await get("zakup").catch(() => state);
    if (now.broken) connectForm(main, now);
  }
}

// Заказ: просмотр или приёмка на склад.
export async function acceptPage(main, id) {
  main.innerHTML = `${header("Закуп")}<p class="muted">Спрашиваем Zakup.KG…</p>`;
  const [order, products, warehouses, state] = await Promise.all([
    get("zakup/orders/" + id), list("products", { sort: "name" }), list("warehouses", { sort: "name" }), get("shift"),
  ]);
  const back = '<a class="button alt" href="#zakup">К заказам</a>';
  const title = `Заказ № ${order.number} · ${esc(order.supplier)}`;
  if (order.status !== "delivered" || order.receipt) {
    main.innerHTML = `${header(title, (order.receipt ? `<a class="button" href="#docs/${order.receipt.id}">Открыть приход</a>` : "") + back)}
      <p>${stage(order)}</p>${table(`<th>Товар</th><th class="n">Кол-во</th><th class="n">Цена</th><th class="n">Сумма</th>`,
        order.items.map((i) => `<tr><td>${esc(i.name)}</td><td class="n">${num(i.qty)} ${esc(i.unit)}</td><td class="n">${money(i.price)}</td>
          <td class="n">${money(cents(i.qty * i.price))}</td></tr>`), "В заказе нет товаров.")}
      <p class="total"><span>Итого</span><span>${money(order.total)} с</span></p>`;
    return;
  }

  const byId = new Map(products.map((p) => [p.id, p]));
  // Строка приёмки: сколько пришло упаковок, сколько в них штук, какой это товар у нас и почём продаём.
  const lines = order.items.map((i) => ({
    item: i, product: byId.has(i.product) ? i.product : "", qty: i.qty, factor: i.factor || "",
    sale: byId.get(i.product)?.sale_price || "", name: i.name,
  }));
  const defer = order.payment === "defer" && !order.paid;

  main.innerHTML = `${header("Приёмка · " + title, back)}
    <form><div class="card"><div class="row">
      <label>Склад<select name="warehouse" required>${options(warehouses, state.shift?.warehouse || warehouses[0]?.id)}</select></label>
      <label>Дата<input type="date" name="date" value="${today()}" required></label>
      <label>Деньги за заказ<select name="payment"><option value="paid">Уже оплачен, не из кассы</option>
        ${state.shift ? '<option value="shift">Наличными из кассы моей смены</option>' : ""}
        <option value="debt"${defer ? " selected" : ""}>В долг поставщику</option></select></label>
      ${lines.some((l) => !l.sale) ? `<label>Наценка для пустых цен, %<input type="number" id="markup" min="0" step="1" inputmode="numeric" placeholder="например 20"></label>` : ""}</div></div>
      <div id="lines"></div>
      <div class="card"><p class="total"><span>Примем на</span><span id="sum"></span></p><p class="muted" id="diff"></p><div class="error" role="alert"></div>
        <div class="actions"><button>Принять на склад</button><button type="button" class="alt" id="skip">Не принимать</button></div></div></form>`;
  const form = main.querySelector("form");
  const each = (l) => (Number(l.factor) > 0 ? l.item.price / Number(l.factor) : 0);
  const packed = (l) => ["кор", "бл"].includes(l.item.unit) || (l.item.factor && l.item.factor !== 1);
  const details = (l) => {
    const p = byId.get(l.product);
    const count = Math.round(Number(l.qty) * Number(l.factor) * 1000) / 1000;
    const unit = p?.unit || (l.item.unit === "кг" ? "кг" : "шт");
    const cost = each(l);
    const margin = cost && Number(l.sale) ? Math.round((Number(l.sale) / cost - 1) * 100) : null;
    return !cost ? '<span class="low">Укажите, сколько штук в упаковке</span>'
      : `На склад: <b>${num(count)} ${esc(unit)}</b> по ${money(cost)}${p?.cost ? ` (было ${money(p.cost)})` : ""}${margin === null ? ""
        : ` · наценка <span class="${margin < 0 ? "low" : ""}">${margin}%</span>`}`;
  };
  const sums = () => {
    const sum = cents(lines.reduce((a, l) => a + cents(Number(l.qty) * l.item.price), 0));
    main.querySelector("#sum").textContent = money(sum) + " с";
    const diff = cents(sum - order.total);
    main.querySelector("#diff").textContent = diff ? `В заказе было на ${money(order.total)} с, разница ${money(diff)} с. Уточните её с поставщиком.` : "Сходится с заказом.";
  };
  const draw = () => {
    main.querySelector("#lines").innerHTML = lines.map((l, i) => `<div class="card accept" data-i="${i}">
      <div class="head"><div><b>${esc(l.item.name)}</b><br><span class="muted">${num(l.item.qty)} ${esc(l.item.unit)} × ${money(l.item.price)}</span></div>
        <div class="actions">${l.product ? `<span>У нас: <b>${esc(byId.get(l.product).name)}</b></span>` : '<span class="good">Новый товар</span>'}
          <button type="button" class="alt" data-act="pick">${l.product ? "Другой" : "Выбрать из моих"}</button>
          ${l.product ? '<button type="button" class="alt" data-act="new">Новый</button>' : ""}</div></div>
      <div class="row">${l.product ? "" : `<label class="wide">Название у нас<input data-k="name" maxlength="200" value="${esc(l.name)}" required></label>`}
        <label>Пришло, ${esc(l.item.unit)}<input data-k="qty" ${QTY} value="${l.qty}" required></label>
        ${packed(l) ? `<label>Штук в упаковке<input data-k="factor" type="number" min="0.001" step="0.001" inputmode="decimal" value="${l.factor}" required></label>` : ""}
        <label>Цена продажи<input data-k="sale" ${PRICE} value="${l.sale}"></label></div>
      <p class="info">${details(l)}</p></div>`).join("");
    sums();
  };
  main.querySelector("#lines").addEventListener("input", (e) => {
    const card = e.target.closest("[data-i]"), l = lines[card.dataset.i];
    l[e.target.dataset.k] = e.target.value;
    card.querySelector(".info").innerHTML = details(l);
    sums();
  });
  main.querySelector("#lines").addEventListener("click", async (e) => {
    const act = e.target.dataset.act;
    if (!act) return;
    const l = lines[e.target.closest("[data-i]").dataset.i];
    if (act === "new") l.product = "";
    else {
      const p = await pickProduct(products, `«${l.item.name}» — это какой наш товар?`);
      if (!p) return;
      l.product = p.id;
      if (p.sale_price) l.sale = p.sale_price;
    }
    draw();
  });
  main.querySelector("#markup")?.addEventListener("input", (e) => {
    const percent = Number(e.target.value);
    lines.forEach((l) => {
      // Меняем только то, что посчитали сами: цену, введённую руками, не трогаем.
      if ((!l.sale || l.auto === l.sale) && each(l)) l.sale = l.auto = e.target.value === "" ? "" : Math.ceil(each(l) * (1 + percent / 100));
    });
    draw();
  });
  main.querySelector("#skip").onclick = () => confirm("Убрать заказ из списка на приёмку? Товар на склад не попадёт. Вернуть можно в «Все».")
    && run(form, async () => { await post(`zakup/orders/${id}/skip`, { skip: true }); go("zakup"); });
  onSubmit(form, async (v) => {
    const result = await post(`zakup/orders/${id}/accept`, {
      ...v, lines: lines.map((l) => ({ item: l.item.id, product: l.product, name: l.name, qty: l.qty, factor: l.factor, sale_price: l.sale })),
    });
    if (order.skipped) await post(`zakup/orders/${id}/skip`, { skip: false });
    toast("Товар на складе");
    go("docs/" + result.id);
  });
  draw();
}

// Заказать у поставщиков Zakup.KG то, что заканчивается.
export async function buyPage(main) {
  main.innerHTML = `${header("Заказать, что заканчивается")}<p class="muted">Ищем товары в Zakup.KG…</p>`;
  const [products, stock] = await Promise.all([list("products", { sort: "name", filter: "archived = false" }), list("stock")]);
  const have = new Map();
  stock.forEach((r) => have.set(r.product, (have.get(r.product) || 0) + r.qty));
  const byId = new Map(products.map((p) => [p.id, p]));
  const low = products.filter((p) => p.min_stock && (have.get(p.id) || 0) < p.min_stock).slice(0, 200);
  const found = low.length ? await post("zakup/offers", { products: low.map((p) => p.id) }) : {};

  const rows = [], missing = [];
  // Предлагаем столько, чтобы стало два минимальных остатка.
  const suggest = (p, offer) => {
    const need = Math.max((p.min_stock || 0) * 2 - (have.get(p.id) || 0), offer.factor);
    return offer.unit === "кг" ? Math.ceil(need * 10) / 10 : Math.ceil(need / offer.factor);
  };
  const addRow = (p, offers) => {
    if (!offers.length) return missing.push(p);
    rows.push({ product: p, offers, pick: offers[0], qty: suggest(p, offers[0]) });
  };
  low.forEach((p) => addRow(p, found[p.id] || []));
  const ids = {}; // номер заказа на поставщика: повторная отправка не создаст второй

  main.innerHTML = `${header("Заказать, что заканчивается", '<button type="button" class="alt" id="more">+ Товар</button><a class="button" href="#zakup">К заказам</a>')}
    <div id="out"></div><div id="missing"></div>
    <form class="card" id="send"><div id="totals"></div>
      <label class="narrow">Оплата<select name="payment"><option value="now">Сразу, при получении</option><option value="defer">В отсрочку</option></select></label>
      <div class="error" role="alert"></div><button>Отправить поставщикам</button></form>`;
  const groups = () => {
    const result = new Map();
    rows.filter((r) => Number(r.qty) > 0).forEach((r) => {
      const g = result.get(r.pick.supplier) || { name: r.pick.supplier_name, rows: [], sum: 0 };
      g.rows.push(r);
      g.sum = cents(g.sum + cents(r.qty * r.pick.price));
      result.set(r.pick.supplier, g);
    });
    return result;
  };
  const totals = () => {
    const all = [...groups().values()];
    main.querySelector("#totals").innerHTML = all.map((g) => `<div class="line"><span>${esc(g.name)}, товаров: ${g.rows.length}</span><b>${money(g.sum)}</b></div>`).join("")
      + `<p class="total"><span>Итого</span><span>${money(all.reduce((a, g) => a + g.sum, 0))} с</span></p>`;
    main.querySelector("#send").hidden = !all.length;
  };
  const draw = () => {
    main.querySelector("#out").innerHTML = table(`<th>Товар</th><th class="n">Есть / минимум</th><th>Поставщик и цена</th><th class="n">Заказать</th><th class="n">Сумма</th><th></th>`,
      rows.map((r, i) => `<tr data-i="${i}"><td>${esc(r.product.name)}</td>
        <td class="n">${num(have.get(r.product.id))} / ${num(r.product.min_stock)} ${esc(r.product.unit)}</td>
        <td><select data-k="pick" aria-label="Поставщик">${r.offers.map((o) => `<option value="${o.id}"${o === r.pick ? " selected" : ""}>${esc(o.supplier_name)}: ${money(o.price)} за ${esc(o.unit)}${o.factor !== 1
          ? ` (${num(o.factor)} шт, ${money(o.each)}/шт)` : ""} · ${esc(o.name)}</option>`).join("")}</select></td>
        <td class="n"><input data-k="qty" type="number" min="0" step="${r.pick.unit === "кг" ? "0.001" : "1"}" inputmode="decimal" aria-label="Количество" value="${r.qty}"> ${esc(r.pick.unit)}</td>
        <td class="n" data-sum>${money(cents(r.qty * r.pick.price))}</td>
        <td><button type="button" class="bad" aria-label="Убрать" data-remove>×</button></td></tr>`),
      low.length ? "Подходящих предложений нет." : "Всё в порядке: ничего не заканчивается. Порог задаётся в карточке товара, поле «Минимальный остаток».");
    main.querySelector("#missing").innerHTML = missing.length ? `<div class="card muted">Нет в наличии у поставщиков Zakup.KG или не совпал штрихкод:
      ${missing.map((p) => esc(p.name)).join(", ")}</div>` : "";
    totals();
  };
  const out = main.querySelector("#out");
  out.addEventListener("input", (e) => {
    const tr = e.target.closest("[data-i]"), r = rows[tr?.dataset.i];
    if (!r) return;
    if (e.target.dataset.k === "pick") {
      r.pick = r.offers.find((o) => o.id === e.target.value);
      r.qty = suggest(r.product, r.pick);
      return draw();
    }
    r.qty = e.target.value;
    tr.querySelector("[data-sum]").textContent = money(cents(r.qty * r.pick.price));
    totals();
  });
  out.addEventListener("click", (e) => {
    if (e.target.dataset.remove === undefined) return;
    rows.splice(Number(e.target.closest("[data-i]").dataset.i), 1);
    draw();
  });
  main.querySelector("#more").onclick = async () => {
    const p = await pickProduct(products.filter((x) => !rows.some((r) => r.product === x)), "Что заказать?");
    if (!p) return;
    run(main.querySelector("#send"), async () => {
      const offers = (await post("zakup/offers", { products: [p.id] }))[p.id];
      if (!offers.length) return toast(`«${p.name}»: в Zakup.KG сейчас нет`, true);
      addRow(byId.get(p.id), offers);
      draw();
    });
  };
  onSubmit(main.querySelector("#send"), async (v) => {
    if (!owner()) throw new Error("Отправить заказ может только владелец.");
    const all = groups();
    if (!confirm(`Отправить заказы поставщикам (${all.size})?`)) return;
    const sent = [];
    for (const [supplier, g] of all) {
      ids[supplier] ||= newId();
      const { number } = await post("zakup/orders", {
        id: ids[supplier], supplier, payment: v.payment, items: g.rows.map((r) => ({ product: r.pick.id, qty: Number(r.qty) })),
      });
      sent.push(number);
      // Отправленное убираем сразу: если следующий поставщик откажет, этот заказ не уйдёт второй раз.
      g.rows.forEach((r) => rows.splice(rows.indexOf(r), 1));
      delete ids[supplier];
      draw();
    }
    toast("Отправлено: № " + sent.join(", № "));
    go("zakup");
  });
  draw();
}

// Для главной: сколько поставок ждут приёмки. Не мешает, если Zakup.KG недоступен.
export async function waitingBanner(box) {
  try {
    const state = await get("zakup");
    if (!state.connected || !state.configured) return;
    if (state.broken) {
      box.innerHTML = '<a class="banner" href="#zakup">Zakup.KG отключился. Войдите заново →</a>';
      return;
    }
    const waiting = (await get("zakup/orders")).filter((o) => o.waiting);
    if (waiting.length && box.isConnected) {
      box.innerHTML = `<a class="banner" href="#zakup">Из Zakup.KG приехало заказов: ${waiting.length} на ${money(waiting.reduce((a, o) => a + o.total, 0))} сом. Принять на склад →</a>`;
    }
  } catch { /* главная работает и без Zakup.KG */ }
}
