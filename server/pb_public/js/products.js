// Товары: список с остатками, карточка, незнакомый штрихкод, импорт из Excel.
import { pb, list, post, esc, num, money, today, org, go, options, field, PRICE, QTY, table, header, chips, modal, toast, run,
  onSubmit, findByCode, matches } from "./core.js";
import * as excel from "./excel.js";
import { onScan, beep } from "./scanner.js";

// Товар, который надо сразу добавить в новый приход.
export const preload = { product: null };

const nameList = (products) => {
  const categories = [...new Set(products.map((x) => x.category).filter(Boolean))].sort();
  return `<datalist id="categories">${categories.map((c) => `<option value="${esc(c)}">`).join("")}</datalist>`;
};

// Карточка товара. warehouse — склад, на который можно сразу записать количество нового товара.
export function productDialog({ product: p, barcode = "", products, info = "", warehouse = "", onSaved }) {
  const item = p || { barcode };
  const dialog = modal(p ? esc(p.name) : "Новый товар", `${info}<form>
    ${field("Название", "name", item.name, `required maxlength="200"${p ? "" : " autofocus"}`)}
    <div class="row">${field("Категория", "category", item.category, 'list="categories" maxlength="60"')}
      ${field("Единица", "unit", item.unit ?? "шт", 'maxlength="20"')}</div>${nameList(products)}
    <div class="row">${field("Штрихкод", "barcode", item.barcode, 'maxlength="60" data-barcode')}${field("Артикул", "sku", item.sku, 'maxlength="60"')}</div>
    <div class="row">${field("Цена закупки", "buy_price", item.buy_price, PRICE)}${field("Цена продажи", "sale_price", item.sale_price, PRICE)}</div>
    <div class="row">${field("Минимальный остаток", "min_stock", item.min_stock, QTY)}
      ${!p && warehouse ? field("Сейчас на складе", "qty", "", QTY) : ""}</div>
    ${p ? field("Другие штрихкоды через пробел", "extra_barcodes", p.extra_barcodes, 'maxlength="1000"')
      + `<label class="check"><input type="checkbox" name="archived"${p.archived ? " checked" : ""}> В архиве (не продаётся)</label>` : ""}
    <div class="error"></div>
    <div class="actions"><button>${p ? "Сохранить" : "Добавить"}</button>
      ${p ? '<button type="button" class="alt" id="income">Оприходовать</button>' : ""}
      <button type="button" class="alt" data-close>Закрыть</button></div></form>`);
  let saved = null; // товар уже создан, а приход количества ещё нет
  onSubmit(dialog.querySelector("form"), async ({ qty, ...v }) => {
    const data = { ...v, archived: v.archived === "on", org: org() };
    if (p || saved) saved = await pb.collection("products").update((p || saved).id, data);
    else saved = await pb.collection("products").create(data);
    if (Number(qty) > 0) {
      await post("documents", {
        uid: "start" + saved.id, type: "receipt", date: today(), warehouse, note: "Начальный остаток", post: true,
        lines: [{ product: saved.id, qty: Number(qty), price: Number(v.buy_price || 0) }],
      });
    }
    dialog.close();
    await onSaved(saved);
  });
  dialog.querySelector("#income")?.addEventListener("click", () => {
    preload.product = p.id;
    go("docs/new-receipt");
  });
  return dialog;
}

// Выбрать товар из списка с поиском. Возвращает товар или null.
export function pickProduct(products, title) {
  return new Promise((resolve) => {
    const dialog = modal(title, `<label>Поиск<input id="pick" autocomplete="off" autofocus></label><div class="picks"></div>
      <div class="actions"><button type="button" class="alt" data-close>Отмена</button></div>`);
    const input = dialog.querySelector("#pick"), box = dialog.querySelector(".picks");
    const draw = () => {
      const found = products.filter((p) => !p.archived && matches(p, input.value));
      box.innerHTML = found.slice(0, 50).map((p) => `<button type="button" class="pick" data-p="${p.id}">${esc(p.name)}
        <span class="muted">${esc(p.barcode)}</span></button>`).join("")
        + (found.length > 50 ? `<p class="muted">Ещё ${found.length - 50}. Уточните поиск.</p>` : "") || '<p class="muted">Ничего не найдено.</p>';
    };
    let result = null;
    input.oninput = draw;
    box.onclick = (e) => {
      const button = e.target.closest("[data-p]");
      if (!button) return;
      result = products.find((p) => p.id === button.dataset.p);
      dialog.close();
    };
    dialog.addEventListener("close", () => resolve(result));
    draw();
  });
}

// Отсканирован незнакомый код: завести товар или добавить код к товару, который уже есть.
export function unknownCode(code, { products, warehouse, onReady }) {
  beep(false);
  const dialog = modal("Незнакомый штрихкод", `<p class="total"><span>${esc(code)}</span></p>
    <div class="error"></div><div class="actions"><button type="button" id="fresh">Новый товар</button>
    <button type="button" class="alt" id="bind">Это товар из списка</button>
    <button type="button" class="alt" data-close>Отмена</button></div>`);
  dialog.querySelector("#fresh").onclick = () => {
    dialog.close();
    productDialog({ barcode: code, products, warehouse, onSaved: onReady });
  };
  dialog.querySelector("#bind").onclick = async () => {
    dialog.close();
    const p = await pickProduct(products, "Какому товару добавить штрихкод?");
    if (!p) return;
    run(document.body, async () => {
      const data = p.barcode ? { extra_barcodes: `${p.extra_barcodes} ${code}`.trim() } : { barcode: code };
      const saved = await pb.collection("products").update(p.id, data);
      toast(`Штрихкод добавлен: ${p.name}`);
      await onReady(saved);
    });
  };
}

export async function productsPage(main) {
  const [products, warehouses, stock] = await Promise.all([
    list("products", { sort: "name" }), list("warehouses", { sort: "name" }), list("stock"),
  ]);
  const totals = new Map(), byWarehouse = new Map();
  stock.forEach((r) => {
    totals.set(r.product, (totals.get(r.product) || 0) + r.qty);
    byWarehouse.set(r.warehouse + r.product, r.qty);
  });
  const qtyOf = (p, wh) => (wh ? byWarehouse.get(wh + p.id) : totals.get(p.id)) || 0;
  // Минимальный остаток задан на все склады вместе.
  const isLow = (p) => p.min_stock && !p.archived && qtyOf(p) < p.min_stock;

  main.innerHTML = `${header("Товары и остатки",
    '<button id="add">+ Товар</button><a class="button" href="#products/import">Импорт из Excel</a><a class="button" href="#docs/new-receipt">+ Приход</a>')}
    <div class="chips" id="chips"></div>
    <div class="row"><label>Поиск<input id="q" placeholder="Название, артикул, штрихкод или сканер"></label>
      <label>Склад<select id="wh">${options(warehouses, "", "Все склады")}</select></label></div>
    <div id="out"></div>`;
  let filter = "all", limit = 200;
  const draw = () => {
    const wh = main.querySelector("#wh").value;
    const q = main.querySelector("#q").value;
    const found = products.filter((p) => matches(p, q))
      .filter((p) => filter === "all" ? !p.archived || qtyOf(p, wh) : filter === "low" ? isLow(p) : p.archived);
    const sum = found.reduce((a, p) => a + qtyOf(p, wh) * p.cost, 0);
    main.querySelector("#out").innerHTML = table(
      `<th>Товар</th><th>Штрихкод</th><th class="n">Закупка</th><th class="n">Продажа</th><th class="n">Остаток</th>`,
      found.slice(0, limit).map((p) => `<tr data-id="${p.id}"><td>${esc(p.name)}<br><span class="muted">${esc(p.category)}</span></td>
        <td>${esc(p.barcode)}</td><td class="n">${money(p.buy_price)}</td>
        <td class="n">${p.sale_price ? money(p.sale_price) : '<span class="low">нет цены</span>'}</td>
        <td class="n${isLow(p) ? " low" : ""}">${num(qtyOf(p, wh))} ${esc(p.unit)}</td></tr>`),
      products.length ? "Ничего не найдено." : "Пока нет товаров. Добавьте первый, загрузите из Excel или отсканируйте.")
      + (found.length > limit ? `<button type="button" class="alt" id="more">Показать ещё (${found.length - limit})</button>` : "")
      + `<p class="muted">Товаров: ${found.length}. На складе по себестоимости: <b>${money(sum)} сом</b></p>`;
    main.querySelectorAll("tr[data-id]").forEach((tr) => (tr.onclick = () => open(products.find((p) => p.id === tr.dataset.id))));
    main.querySelector("#more")?.addEventListener("click", () => { limit += 200; draw(); });
  };
  const reload = () => productsPage(main);
  const open = (p) => productDialog({
    product: p, products, onSaved: reload,
    info: `<p class="muted">${warehouses.map((w) => `${esc(w.name)}: <b>${num(byWarehouse.get(w.id + p.id))}</b>`).join(" · ")}<br>
      Себестоимость ${money(p.cost)}${p.cost && p.sale_price ? ` · наценка ${Math.round((p.sale_price / p.cost - 1) * 100)}%` : ""}</p>`,
  });
  const warehouse = () => main.querySelector("#wh").value || warehouses[0]?.id;

  main.querySelector("#add").onclick = () => productDialog({ products, warehouse: warehouse(), onSaved: reload });
  main.querySelector("#q").oninput = () => { limit = 200; draw(); };
  main.querySelector("#wh").onchange = draw;
  chips(main.querySelector("#chips"), [["all", "Все"], ["low", "Заканчиваются"], ["archived", "Архив"]],
    (value) => { filter = value; limit = 200; draw(); });
  onScan(main, (code) => {
    const p = findByCode(products, code);
    if (!p) return unknownCode(code, { products, warehouse: warehouse(), onReady: reload });
    beep();
    open(p);
  });
}

export async function importPage(main) {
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
    ${r.noCost ? `<p class="low">Без цены закупки, но с остатком: ${r.noCost}. Себестоимость будет 0, прибыль завышена.</p>` : ""}
    ${r.skippedStock ? `<p class="muted">Уже есть движения на складе: ${r.skippedStock}. Остаток этих товаров не меняется, для них сделайте инвентаризацию.</p>` : ""}
    ${r.errors.length ? `<p class="low">Строки с ошибками (${r.errors.length}) ${done ? "не загружены" : "не загрузятся"}:</p>
      <ul>${r.errors.slice(0, 50).map((x) => `<li>Строка ${x.line}: ${esc(x.message)}</li>`).join("")}</ul>` : ""}`;

  const check = () => {
    const mine = ++version;
    preview.innerHTML = "";
    if (!file.files[0]) return;
    run(preview, async () => {
      const { rows, found } = await excel.readFile(file.files[0]);
      const body = { rows, warehouse: warehouse.value, date: today() };
      const result = await post("import", { ...body, dry: true });
      if (mine !== version) return;
      preview.innerHTML = `<p class="muted">Найдены колонки: ${esc(found.join(", "))}</p>${summary(result)}
        ${result.created + result.updated ? '<button type="button" id="apply">Загрузить</button>' : ""}`;
      preview.querySelector("#apply")?.addEventListener("click", () => run(preview, async () => {
        file.disabled = warehouse.disabled = true;
        try {
          preview.innerHTML = summary(await post("import", body), true);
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
  main.querySelector("#back").onclick = () => go("products");
}
