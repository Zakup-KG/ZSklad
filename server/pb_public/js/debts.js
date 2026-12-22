// Долги покупателей и поставщикам.
import { pb, list, get, post, remove, KINDS, esc, money, cents, day, today, newId, owner, go, field, table, header, chips, run,
  onSubmit, rowLinks, docTitle } from "./core.js";

export const owedBy = (partners, debts, kind) => {
  const left = new Map(debts.map((d) => [d.id, d.left]));
  return partners.filter((c) => c.kind === kind).reduce((a, c) => a + Math.max(0, left.get(c.id) || 0), 0);
};

export async function debtsPage(main) {
  const [partners, rows] = await Promise.all([list("counterparties", { sort: "name" }), get("debts")]);
  const debts = new Map(rows.map((r) => [r.id, r]));
  main.innerHTML = `${header("Долги")}<div class="stats">
      <div class="card"><span class="muted">Нам должны</span><big class="good">${money(owedBy(partners, rows, "customer"))} с</big></div>
      <div class="card"><span class="muted">Мы должны</span><big class="low">${money(owedBy(partners, rows, "supplier"))} с</big></div></div>
    <div class="chips" id="chips"></div><div id="out"></div>`;
  chips(main.querySelector("#chips"), [["all", "Все"], ["customer", "Нам должны"], ["supplier", "Мы должны"]], (filter) => {
    main.querySelector("#out").innerHTML = table(
      `<th>Кто</th><th>Вид</th><th class="n">Всего в долг</th><th class="n">Оплачено</th><th class="n">Остаток долга</th>`,
      partners.filter((c) => debts.has(c.id) && (filter === "all" || c.kind === filter))
        .sort((a, b) => debts.get(b.id).left - debts.get(a.id).left).map((c) => {
          const d = debts.get(c.id);
          return `<tr data-id="${c.id}"><td>${esc(c.name)}<br><span class="muted">${esc(c.phone)}</span></td><td>${KINDS[c.kind]}</td>
            <td class="n">${money(d.taken)}</td><td class="n">${money(d.paid)}</td>
            <td class="n ${d.left > 0 ? (c.kind === "supplier" ? "low" : "good") : "muted"}">${d.left < 0 ? "переплата " + money(-d.left) : money(d.left)}</td></tr>`;
        }), "Долгов нет. Долг появляется, когда чек, продажу или приход оформляют «в долг».");
    rowLinks(main, "debts/");
  });
}

export async function debtPage(main, id) {
  const [who, docs, payments, state] = await Promise.all([
    pb.collection("counterparties").getOne(id),
    list("documents", { filter: pb.filter("counterparty = {:id} && status = 'posted' && debt != 0", { id }) }),
    list("payments", { filter: pb.filter("counterparty = {:id}", { id }) }),
    get("shift"),
  ]);
  const supplier = who.kind === "supplier";
  const history = [
    ...docs.map((d) => ({ date: d.date, created: d.created, value: d.debt, doc: d.id, title: docTitle(d) + (d.note ? " · " + d.note : "") })),
    ...payments.map((p) => ({ date: p.date, created: p.created, value: -p.amount, payment: p.id,
      title: `Оплата ${p.method === "cash" ? "наличными" : "картой / QR"}${p.shift ? " через кассу" : ""}${p.note ? ": " + p.note : ""}` })),
  ].sort((a, b) => (a.date + a.created).localeCompare(b.date + b.created));
  let value = 0;
  const rows = history.map((h) => {
    value = cents(value + h.value);
    return `<tr${h.doc ? ` data-id="${h.doc}"` : ""}><td>${day(h.date)}</td><td>${esc(h.title)}</td>
      <td class="n">${h.value > 0 ? "+" : ""}${money(h.value)}</td><td class="n">${money(value)}</td>
      <td>${h.payment && owner() ? `<button class="bad" aria-label="Удалить оплату" data-payment="${h.payment}">×</button>` : ""}</td></tr>`;
  }).reverse();
  const uid = newId();

  main.innerHTML = `${header(esc(who.name) + (who.phone ? " · " + esc(who.phone) : ""))}
    <div class="card"><p class="total">${value < 0 ? "Переплата " + money(-value) : (supplier ? "Мы должны " : "Должен нам ") + money(value)} сом</p></div>
    <form class="card"><div class="row">
      ${field("Сумма оплаты", "amount", value > 0 ? value : "", 'type="number" min="0.01" step="0.01" inputmode="decimal" required')}
      <label>Как<select name="method"><option value="cash">Наличными</option><option value="card">Картой / QR</option></select></label>
      ${field("Дата", "date", today(), 'type="date" required')}</div>
      ${field("Комментарий", "note", "", 'maxlength="500"')}
      ${state.shift ? `<label class="check"><input type="checkbox" name="through_shift" checked> Наличные через кассу моей смены</label>` : ""}
      <div class="error"></div><button>${supplier ? "Мы заплатили" : "Нам заплатили"}</button></form>
    ${table(`<th>Дата</th><th>Что</th><th class="n">Сумма</th><th class="n">Долг после</th><th></th>`, rows, "Долгов и оплат не было.")}
    <button class="alt" id="back">К долгам</button>`;

  onSubmit(main.querySelector("form"), async (v) => {
    if (Number(v.amount) > Math.max(0, value) && !confirm("Сумма больше долга. Записать переплату?")) return;
    await post("payments", { ...v, uid, counterparty: id, through_shift: v.through_shift === "on" });
    await debtPage(main, id);
  });
  rowLinks(main, "docs/");
  main.querySelectorAll("[data-payment]").forEach((b) => (b.onclick = (e) => {
    e.stopPropagation();
    if (confirm("Удалить оплату?")) run(main.querySelector("form"), async () => {
      await remove("payments/" + b.dataset.payment);
      await debtPage(main, id);
    });
  }));
  main.querySelector("#back").onclick = () => go("debts");
}
