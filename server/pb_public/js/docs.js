// Документы: список и редактор прихода, продажи, списания, перемещения, инвентаризации.
import { pb, list, post, remove, TYPES, esc, money, cents, day, today, newId, owner, go, options, field, PRICE, header, table, chips,
  toast, run, rowLinks, docTitle, findByCode, findByText, codesOf } from "./core.js";
import { onScan, beep } from "./scanner.js";
import { checkView } from "./kassa.js";
import { preload, unknownCode } from "./products.js";

const NEW_TYPES = ["receipt", "sale", "writeoff", "transfer", "inventory"];
const PAGE = 50;

export async function docsPage(main) {
  main.innerHTML = `${header("Документы", NEW_TYPES
    .map((type) => `<a class="button" href="#docs/new-${type}">+ ${TYPES[type]}</a>`).join(""))}
    <div class="chips" id="chips"></div><div id="out"></div><div class="error"></div>`;
  let version = 0;
  chips(main.querySelector("#chips"), [["all", "Все"], ["check", "Чеки"], ...Object.entries(TYPES)], (kind) => {
    const mine = ++version;
    const filter = kind === "all" ? "" : kind === "check" ? "type = 'sale' && shift != ''"
      : kind === "sale" ? "type = 'sale' && shift = ''" : `type = '${kind}'`;
    const docs = [];
    const load = (page) => run(main, async () => {
      const result = await pb.collection("documents").getList(page, PAGE,
        { sort: "-date,-created", filter, expand: "warehouse,to_warehouse,counterparty" });
      if (mine !== version) return;
      docs.push(...result.items);
      main.querySelector("#out").innerHTML = table(
        `<th>Документ</th><th>Дата</th><th>Склад</th><th>Контрагент</th><th class="n">Сумма</th>`, docs.map((d) =>
          `<tr data-id="${d.id}"><td>${docTitle(d)}${d.status === "draft" ? ' <span class="muted">(черновик)</span>' : ""}</td>
          <td>${day(d.date)}</td><td>${esc(d.expand?.warehouse?.name)}${d.expand?.to_warehouse ? " → " + esc(d.expand.to_warehouse.name) : ""}</td>
          <td>${esc(d.expand?.counterparty?.name)}</td><td class="n">${money(d.total)}${d.debt > 0 ? `<br><span class="low">в долг ${money(d.debt)}</span>` : ""}</td></tr>`),
        "Документов нет.") + (docs.length < result.totalItems
        ? `<button type="button" class="alt" id="more">Показать ещё (${result.totalItems - docs.length})</button>` : "");
      rowLinks(main, "docs/");
      main.querySelector("#more")?.addEventListener("click", () => load(page + 1));
    });
    load(1);
  });
}

export async function docPage(main, id) {
  const isNew = id.startsWith("new-");
  if (isNew && !NEW_TYPES.includes(id.slice(4))) return go("docs");
  const [products, warehouses, partners, doc, saved] = await Promise.all([
    list("products", { sort: "name" }), list("warehouses", { sort: "name" }), list("counterparties", { sort: "name" }),
    isNew ? { type: id.slice(4), status: "draft", date: today() } : pb.collection("documents").getOne(id),
    isNew ? [] : list("document_lines", { filter: pb.filter("document = {:id}", { id }), sort: "@rowid" }),
  ]);
  const type = doc.type;
  if (doc.shift) return checkView(main, doc, saved, products);
  const posted = doc.status === "posted";
  const priced = type === "receipt" || type === "sale";
  const lines = saved.map((l) => ({ product: l.product, qty: l.qty, price: l.price }));
  if (isNew && preload.product) {
    const p = products.find((x) => x.id === preload.product);
    if (p) lines.push({ product: p.id, qty: 1, price: p.buy_price || 0 });
  }
  preload.product = null;
  let byId = new Map(products.map((p) => [p.id, p]));
  const lock = posted ? " disabled" : "";
  const uid = newId();

  main.innerHTML = `${header(`${TYPES[type]} ${doc.number ? "№ " + doc.number : "(новый)"}${posted ? " · проведён" : ""}`)}
    <form class="card">
      <div class="row">
        <label>Дата<input type="date" name="date" value="${esc(doc.date.slice(0, 10))}" required${lock}></label>
        <label>${type === "transfer" ? "Откуда" : "Склад"}<select name="warehouse" required${lock}>${options(warehouses, doc.warehouse)}</select></label>
        ${type === "transfer" ? `<label>Куда<select name="to_warehouse" required${lock}>${options(warehouses, doc.to_warehouse, "Выберите")}</select></label>` : ""}
        ${priced ? `<label>${type === "receipt" ? "Поставщик" : "Покупатель"}<select name="counterparty"${lock}>${options(
          partners.filter((c) => c.kind === (type === "receipt" ? "supplier" : "customer")), doc.counterparty, "—")}</select></label>` : ""}
      </div>
      ${priced ? `<div class="row">${field("Из них в долг, сом", "debt", doc.debt || "", PRICE + lock)}
        ${posted ? "" : '<label class="check"><input type="checkbox" name="debt_all"> Вся сумма в долг</label>'}</div>` : ""}
      <label>Комментарий<input name="note" maxlength="500" value="${esc(doc.note)}"${lock}></label>
      ${posted ? "" : `<label>Добавить товар: сканер, штрихкод или название<input id="add" list="goods" autocomplete="off"></label>
        <datalist id="goods">${products.filter((p) => !p.archived).map((p) => `<option value="${esc(p.name)}">${esc(codesOf(p)[0] || p.sku)}</option>`).join("")}</datalist>`}
      ${type === "inventory" && !posted ? '<p class="muted">Сканируйте всё подряд: каждый скан прибавляет одну штуку. Остаток станет равен тому, что посчитали. Товары, которых нет в списке, не меняются.</p>' : ""}
      <div class="scroll" id="lines"></div>
      <div class="error" role="alert"></div>
      <div class="row">
        ${posted ? (owner() ? '<button type="button" class="bad" id="cancel">Отменить проведение</button>' : "")
          : `<button name="post" value="1">Провести</button><button class="alt">Сохранить черновик</button>
             ${isNew ? "" : '<button type="button" class="bad" id="del">Удалить</button>'}`}
        <button type="button" class="alt" id="back">К списку</button>
      </div>
    </form>`;

  const form = main.querySelector("form");
  const error = (text) => (form.querySelector(".error").textContent = text);
  const sumOf = (l) => cents(l.qty * l.price);
  const total = () => cents(lines.reduce((a, l) => a + sumOf(l), 0));
  const draw = () => {
    main.querySelector("#lines").innerHTML = lines.length ? `<table><tr><th>Товар</th>
      <th class="n">${type === "inventory" ? "Факт" : "Кол-во"}</th>${priced ? '<th class="n">Цена</th><th class="n">Сумма</th>' : ""}<th></th></tr>
      ${lines.map((l, i) => `<tr><td>${esc(byId.get(l.product)?.name)}</td>
        <td class="n"><input type="number" step="0.001" min="${type === "inventory" ? 0 : 0.001}" inputmode="decimal" aria-label="Количество" data-i="${i}" data-k="qty" value="${l.qty}" required${lock}></td>
        ${priced ? `<td class="n"><input type="number" step="${type === "receipt" ? "any" : "0.01"}" min="0" inputmode="decimal" aria-label="Цена" data-i="${i}" data-k="price" value="${l.price}"${lock}></td>
        <td class="n" data-sum="${i}">${money(sumOf(l))}</td>` : ""}
        <td>${posted ? "" : `<button type="button" class="bad" aria-label="Убрать" data-remove="${i}">×</button>`}</td></tr>`).join("")}
      </table>${priced ? `<p><b>Итого: <span id="total">${money(total())}</span> сом</b></p>` : ""}` : '<p class="muted">Товаров пока нет.</p>';
  };
  draw();

  main.querySelector("#lines").addEventListener("input", (e) => {
    const { i, k } = e.target.dataset;
    if (i === undefined) return;
    lines[i][k] = Number(e.target.value);
    if (priced) {
      main.querySelector(`[data-sum="${i}"]`).textContent = money(sumOf(lines[i]));
      main.querySelector("#total").textContent = money(total());
    }
  });
  main.querySelector("#lines").addEventListener("click", (e) => {
    if (e.target.dataset.remove === undefined) return;
    lines.splice(Number(e.target.dataset.remove), 1);
    draw();
  });

  const put = (p) => {
    error("");
    const line = lines.find((l) => l.product === p.id);
    if (line) line.qty = Math.round((line.qty + 1) * 1000) / 1000;
    else lines.push({ product: p.id, qty: 1, price: (type === "receipt" ? p.buy_price : type === "sale" ? p.sale_price : 0) || 0 });
    draw();
  };
  const add = main.querySelector("#add");
  const addTyped = () => {
    const p = findByText(products, add.value);
    if (!p) return false;
    add.value = "";
    put(p);
    return true;
  };
  add?.addEventListener("change", addTyped);
  add?.addEventListener("keydown", (e) => {
    if (e.key !== "Enter") return;
    e.preventDefault();
    if (add.value.trim() && !addTyped()) error("Товар не найден.");
  });
  if (!posted) {
    onScan(main, (code) => {
      const p = findByCode(products, code);
      if (p) {
        beep();
        toast(p.name);
        return put(p);
      }
      unknownCode(code, { products, onReady: (fresh) => {
        const i = products.findIndex((x) => x.id === fresh.id);
        if (i >= 0) products[i] = fresh; else products.push(fresh);
        byId = new Map(products.map((x) => [x.id, x]));
        put(fresh);
      } });
    });
  }

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const body = { ...Object.fromEntries(new FormData(form)), id: isNew ? "" : id, uid, type, lines, post: event.submitter?.value === "1" };
    run(form, async () => {
      await post("documents", body);
      toast(body.post ? "Документ проведён" : "Черновик сохранён");
      go("docs");
    });
  });
  main.querySelector("#back").onclick = () => go("docs");
  main.querySelector("#cancel")?.addEventListener("click", () => confirm("Отменить проведение? Остатки пересчитаются.") &&
    run(form, async () => { await post(`documents/${id}/cancel`); await docPage(main, id); }));
  main.querySelector("#del")?.addEventListener("click", () => confirm("Удалить черновик?") &&
    run(form, async () => { await remove("documents/" + id); go("docs"); }));
}
