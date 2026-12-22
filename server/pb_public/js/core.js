// Общее для всех экранов: связь с сервером, форматы, формы, окна.
import PocketBase from "../vendor/pocketbase.es.mjs";

export const pb = new PocketBase(location.origin);
pb.autoCancellation(false);

// Что делать, когда вход больше не действует; задаёт app.js.
export const session = { expired: () => {} };

export const TYPES = {
  receipt: "Приход", sale: "Продажа", writeoff: "Списание", transfer: "Перемещение", inventory: "Инвентаризация", return: "Возврат",
};
export const KINDS = { supplier: "Поставщик", customer: "Покупатель" };

export const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
export const num = (v) => Number(v || 0).toLocaleString("ru-RU", { maximumFractionDigits: 3 });
export const money = (v) => Number(v || 0).toLocaleString("ru-RU", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const cents = (v) => Math.round(v * 100) / 100;
export const day = (v) => String(v).slice(0, 10).split("-").reverse().join(".");
export const moment = (v) => (v ? new Date(String(v).replace(" ", "T")).toLocaleString("ru-RU", { dateStyle: "short", timeStyle: "short" }) : "");
export const today = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
export const shiftDay = (days) => {
  const d = new Date(today() + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};
export const owner = () => pb.authStore.record?.role === "owner";
export const org = () => pb.authStore.record.org;
export const go = (hash) => (location.hash = hash);

const letters = "abcdefghijklmnopqrstuvwxyz0123456789";
// Идентификатор в формате PocketBase: 15 строчных букв и цифр.
export const newId = () => Array.from(crypto.getRandomValues(new Uint8Array(15)), (b) => letters[b % 36]).join("");

// ---------- Сервер ----------
export const list = (collection, options = {}) => pb.collection(collection).getFullList({ batch: 1000, ...options });
export const get = (path, query) => pb.send("/api/sklad/" + path, { query });
export const post = (path, body = {}) => pb.send("/api/sklad/" + path, { method: "POST", body });
export const remove = (path) => pb.send("/api/sklad/" + path, { method: "DELETE" });

const FIELDS = { name: "Название", barcode: "Штрихкод", phone: "Телефон", sale_price: "Цена продажи", buy_price: "Цена закупки", min_stock: "Минимальный остаток", unit: "Единица", category: "Категория" };
const CODES = { validation_not_unique: "такое уже есть", validation_required: "заполните поле", validation_max_text_constraint: "слишком длинно" };

export function errorText(error) {
  if (error?.status === 0 || error instanceof TypeError) return "Нет связи с сервером. Проверьте интернет и попробуйте ещё раз.";
  if (error?.status === 429) return "Слишком много попыток. Подождите минуту.";
  const response = error?.response || {};
  if (/required relation reference/.test(response.message)) return "Нельзя удалить: запись используется в документах.";
  // Склад и организация проверяются вместе, поэтому повтор названия приходит с полем org.
  const [name, first] = Object.entries(response.data || {})[0] || [];
  if (first?.code === "check_exists") return first.message;
  if (first) return `${FIELDS[name] || (name === "org" ? "Название" : name)}: ${CODES[first.code] || first.message}`;
  return response.message || error.message;
}

// ---------- Разметка ----------
export const options = (items, selected, empty) =>
  (empty ? `<option value="">${esc(empty)}</option>` : "") +
  items.map((i) => `<option value="${esc(i.id)}"${i.id === selected ? " selected" : ""}>${esc(i.name)}</option>`).join("");
export const field = (label, name, value = "", attrs = "") =>
  `<label>${label}<input name="${name}" value="${esc(value)}" ${attrs}></label>`;
export const PRICE = 'type="number" min="0" step="0.01" inputmode="decimal"';
export const QTY = 'type="number" min="0" step="0.001" inputmode="decimal"';
export const table = (head, rows, empty) => rows.length
  ? `<div class="card table scroll"><table><tr>${head}</tr>${rows.join("")}</table></div>`
  : `<div class="card muted">${empty}</div>`;
export const header = (title, actions = "") => `<div class="head"><h1>${title}</h1><div class="actions">${actions}</div></div>`;
export const docTitle = (d) => `${d.type === "sale" && d.shift ? "Чек" : TYPES[d.type]} № ${d.number}`;

// Нажатие на строку таблицы открывает страницу.
export const rowLinks = (box, prefix) => box.querySelectorAll("tr[data-id]")
  .forEach((tr) => (tr.onclick = () => go(prefix + tr.dataset.id)));

// Кнопки-фильтры; значение выбранной передаётся в draw.
export function chips(box, items, draw, selected = items[0][0]) {
  box.innerHTML = items.map(([value, label]) =>
    `<button type="button" class="chip${value === selected ? " on" : ""}" data-chip="${esc(value)}">${esc(label)}</button>`).join("");
  box.querySelectorAll("[data-chip]").forEach((b) => (b.onclick = () => chips(box, items, draw, b.dataset.chip)));
  draw(selected);
}

export function modal(title, html) {
  const dialog = document.createElement("dialog");
  dialog.innerHTML = `<h2>${title}</h2>${html}`;
  dialog.addEventListener("close", () => dialog.remove());
  document.body.append(dialog);
  dialog.querySelectorAll("[data-close]").forEach((b) => (b.onclick = () => dialog.close()));
  dialog.showModal();
  return dialog;
}

let toastTimer;
export function toast(text, bad = false) {
  let box = document.getElementById("toast");
  if (!box) {
    box = document.createElement("div");
    box.id = "toast";
    box.setAttribute("role", "status");
    document.body.append(box);
  }
  box.textContent = text;
  box.className = bad ? "on bad" : "on";
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (box.className = ""), bad ? 5000 : 2500);
}

// ---------- Действия ----------
// Выполнить действие по кнопке или форме и показать ошибку рядом с ней.
export async function run(element, action) {
  const box = element.closest("dialog, .card, main")?.querySelector(".error");
  const buttons = [...(element.querySelectorAll?.("button") || [])].filter((b) => !b.disabled);
  buttons.forEach((b) => (b.disabled = true));
  if (box) box.textContent = "";
  try {
    await action();
  } catch (error) {
    if (error.status === 401) return session.expired();
    if (box?.isConnected) box.textContent = errorText(error); else toast(errorText(error), true);
    return error;
  } finally {
    buttons.forEach((b) => (b.disabled = false));
  }
}
export function onSubmit(form, action) {
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    run(form, () => action(Object.fromEntries(new FormData(form)), event.submitter));
  });
}

// Напечатать только этот кусок страницы (чек, отчёт по смене).
export function printNode(node) {
  document.getElementById("print")?.remove();
  const box = document.createElement("div");
  box.id = "print";
  box.innerHTML = node.outerHTML;
  document.body.append(box);
  document.body.classList.add("printing");
  addEventListener("afterprint", () => { box.remove(); document.body.classList.remove("printing"); }, { once: true });
  print();
}

// ---------- Товары ----------
export const codesOf = (p) => [p.barcode, ...(p.extra_barcodes || "").split(" ")].filter(Boolean);
// Excel и часть сканеров теряют нули в начале кода, поэтому сравниваем без них.
const codeKey = (code) => String(code).trim().toLowerCase().replace(/^0+(?=.)/, "");
export const findByCode = (products, code) => {
  const found = products.filter((p) => codesOf(p).some((c) => codeKey(c) === codeKey(code)));
  return found.find((p) => !p.archived) || found[0];
};
export const findByText = (products, text) => {
  const q = text.trim().toLowerCase();
  return q && (findByCode(products, q) || products.find((p) => !p.archived && [p.sku, p.name].some((v) => v && v.toLowerCase() === q)));
};
export const matches = (p, q) => `${p.name} ${p.sku} ${p.barcode} ${p.extra_barcodes}`.toLowerCase().includes(q.trim().toLowerCase());
