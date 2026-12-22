// Сотрудники, контрагенты, склады, пароль.
import { pb, list, get, post, KINDS, esc, moment, today, owner, org, options, field, PRICE, table, header, run, onSubmit } from "./core.js";

// Страница справочника: форма сверху, список снизу, нажатие на строку открывает запись в форме.
async function directory(main, config) {
  const { title, collection, form, head, row } = config;
  const items = await list(collection, { sort: "name" });
  const draw = (item) => {
    main.innerHTML = `${header(title)}<form class="card">${form(item || {})}<div class="error"></div>
      <div class="actions"><button>${item ? "Сохранить" : "Добавить"}</button>
      ${item ? '<button type="button" class="alt" id="new">Отмена</button><button type="button" class="bad" id="del">Удалить</button>' : ""}</div></form>
      ${table(head, items.map((i) => `<tr data-id="${i.id}">${row(i)}</tr>`), "Пока пусто.")}`;
    onSubmit(main.querySelector("form"), async (v) => {
      const data = { ...v, org: org() };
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

export const partnersPage = (main) => directory(main, {
  title: "Контрагенты", collection: "counterparties",
  form: (c) => `<div class="row">${field("Название", "name", c.name, 'required maxlength="150"')}
    <label>Кто это<select name="kind">${options(Object.entries(KINDS).map(([id, name]) => ({ id, name })), c.kind)}</select></label>
    ${field("Телефон", "phone", c.phone, 'maxlength="30"')}</div>${field("Заметка", "note", c.note, 'maxlength="500"')}`,
  head: "<th>Название</th><th>Кто это</th><th>Телефон</th>",
  row: (c) => `<td>${esc(c.name)}${c.zakup_id ? ' <span class="muted">(Zakup.KG)</span>' : ""}</td><td>${KINDS[c.kind]}</td><td>${esc(c.phone)}</td>`,
});

export const warehousesPage = (main) => directory(main, {
  title: "Склады и магазины", collection: "warehouses",
  form: (w) => `<div class="row">${field("Название", "name", w.name, 'required maxlength="100"')}${field("Адрес", "address", w.address, 'maxlength="200"')}</div>`,
  head: "<th>Название</th><th>Адрес</th>",
  row: (w) => `<td>${esc(w.name)}</td><td>${esc(w.address)}</td>`,
});

export function passwordPage(main) {
  const attrs = 'type="password" required';
  main.innerHTML = `${header("Сменить пароль")}<form class="card narrow">
    ${field("Старый пароль", "old", "", attrs + ' autocomplete="current-password"')}
    ${field("Новый пароль", "password", "", attrs + ' minlength="8" autocomplete="new-password"')}
    ${field("Новый пароль ещё раз", "repeat", "", attrs + ' minlength="8" autocomplete="new-password"')}
    <div class="error"></div><p id="done"></p><button>Сменить</button></form>`;
  const form = main.querySelector("form");
  onSubmit(form, async (v) => {
    main.querySelector("#done").textContent = "";
    if (v.password !== v.repeat) throw new Error("Новые пароли не совпадают.");
    const { phone } = pb.authStore.record;
    await post("password", { old: v.old, password: v.password });
    // Прежний вход больше не действует, входим заново с новым паролем.
    pb.authStore.clear();
    await pb.collection("users").authWithPassword(phone, v.password);
    form.reset();
    main.querySelector("#done").textContent = "Пароль изменён. На других устройствах нужно войти заново.";
  });
}

export async function staffPage(main) {
  const [users, shifts, report] = await Promise.all([
    list("users", { sort: "name" }),
    owner() ? list("shifts", { filter: "status = 'open'", expand: "cashier,warehouse" }) : [],
    get("report", { from: today(), to: today() }),
  ]);
  const checks = new Map(report.cashiers.map((c) => [c.author, c.checks]));
  const staff = users.filter((u) => u.role === "staff");
  const others = shifts.filter((s) => s.cashier !== pb.authStore.record.id);
  main.innerHTML = `${header("Сотрудники")}${owner() ? `<form class="card" id="new"><div class="row">${field("Имя", "name", "", "required")}
    ${field("Телефон", "phone", "+996", 'type="tel" required')}${field("Пароль", "password", "", 'type="password" minlength="8" required autocomplete="new-password"')}</div>
    <div class="error"></div><button>Добавить</button></form>` : ""}
    ${table('<th>Имя</th><th>Телефон</th><th>Роль</th><th class="n">Чеков сегодня</th><th></th>', users.map((u) =>
      `<tr><td>${esc(u.name)}${u.blocked ? ' <span class="low">(заблокирован)</span>' : ""}</td><td>${esc(u.phone)}</td>
      <td>${u.role === "owner" ? "Владелец" : "Сотрудник"}</td><td class="n">${checks.get(u.id) || 0}</td>
      <td>${owner() && u.role === "staff" ? `<button type="button" class="${u.blocked ? "alt" : "bad"}" data-block="${u.id}">
        ${u.blocked ? "Разблокировать" : "Заблокировать"}</button>` : ""}</td></tr>`), "Пока пусто.")}
    ${others.map((s) => `<form class="card" data-shift="${s.id}"><p>Открыта смена: <b>${esc(s.expand?.cashier?.name)}</b>,
      ${esc(s.expand?.warehouse?.name)}, с ${moment(s.created)}</p>
      <div class="row">${field("Посчитано наличных в кассе", "closing_cash", "", PRICE + " required")}</div>
      <div class="error"></div><button class="alt">Закрыть эту смену</button></form>`).join("")}
    ${owner() && staff.length ? `<form class="card" id="reset"><h2>Сотрудник забыл пароль</h2><div class="row">
      <label>Сотрудник<select name="id">${options(staff)}</select></label>
      ${field("Новый пароль", "password", "", 'type="password" minlength="8" required autocomplete="new-password"')}</div>
      <div class="error"></div><p id="done"></p><button class="alt">Задать новый пароль</button></form>` : ""}`;
  const reload = () => staffPage(main);
  const add = main.querySelector("#new"), reset = main.querySelector("#reset");
  if (add) onSubmit(add, async (v) => { await post("staff", v); await reload(); });
  if (reset) onSubmit(reset, async (v) => {
    reset.querySelector("#done").textContent = "";
    await post(`staff/${v.id}/password`, { password: v.password });
    reset.elements.password.value = "";
    reset.querySelector("#done").textContent = "Готово. Передайте сотруднику новый пароль.";
  });
  main.querySelectorAll("[data-block]").forEach((button) => (button.onclick = () => {
    const user = users.find((u) => u.id === button.dataset.block);
    if (!user.blocked && !confirm(`Заблокировать: ${user.name}? Вход закроется на всех устройствах.`)) return;
    run(button.closest(".table"), async () => { await post(`staff/${user.id}/block`, { blocked: !user.blocked }); await reload(); });
  }));
  main.querySelectorAll("form[data-shift]").forEach((form) => onSubmit(form, async (v) => {
    if (!confirm("Закрыть смену сотрудника?")) return;
    await post(`shifts/${form.dataset.shift}/close`, v);
    await reload();
  }));
}
