// Главная и отчёты. Суммы считает сервер.
import { pb, list, get, esc, num, money, cents, day, moment, today, shiftDay, table, header, chips, run, docTitle } from "./core.js";
import { owedBy } from "./debts.js";
import { waitingBanner } from "./zakup.js";
import * as excel from "./excel.js";

export async function homePage(main) {
  const from = shiftDay(-13);
  const [report, products, stock, partners, debts, recent] = await Promise.all([
    get("report", { from, to: today() }), list("products", { sort: "name" }), list("stock"), list("counterparties"), get("debts"),
    pb.collection("documents").getList(1, 6, { filter: "status = 'posted'", sort: "-updated" }),
  ]);
  const byDay = new Map(report.days.map((d) => [d.day, d]));
  const days = Array.from({ length: 14 }, (_, i) => byDay.get(shiftDay(i - 13)) || { day: shiftDay(i - 13), revenue: 0, cost: 0, checks: 0 });
  const now = days[13];
  const have = new Map();
  stock.forEach((r) => have.set(r.product, (have.get(r.product) || 0) + r.qty));
  const low = products.filter((p) => !p.archived && p.min_stock && (have.get(p.id) || 0) < p.min_stock);
  const names = new Map(products.map((p) => [p.id, p.name]));
  const top = report.products.slice(0, 5).map((r) => ({ name: names.get(r.product), sum: cents(r.revenue - r.cost) }));
  const best = Math.max(1, ...top.map((t) => t.sum));
  const max = Math.max(1, ...days.map((d) => d.revenue));
  const stat = (label, value, note, cls = "") =>
    `<div class="card"><span class="muted">${label}</span><big class="${cls}">${money(value)} с</big><span class="muted">${note}</span></div>`;

  main.innerHTML = `${header("Главная", '<a class="button" href="#kassa">Открыть кассу</a><a class="button" href="#docs/new-receipt">+ Приход</a>')}
    <div id="banner"></div>
    <div class="stats">${stat("Выручка сегодня", now.revenue, `чеков и продаж: ${now.checks}`)}
      ${stat("Прибыль сегодня", cents(now.revenue - now.cost), "с учётом себестоимости", "good")}
      ${stat("Нам должны", owedBy(partners, debts, "customer"), "покупатели")}
      ${stat("Мы должны", owedBy(partners, debts, "supplier"), "поставщики", "low")}</div>
    <div class="two">
      <section class="card"><h2>Выручка за 14 дней</h2><div class="bars">${days.map((d) =>
        `<i style="height:${Math.max(0, d.revenue) / max * 100}%" title="${day(d.day)}: ${money(d.revenue)}"></i>`).join("")}</div>
        <div class="line axis muted"><span>${day(days[0].day)}</span><span>сегодня</span></div></section>
      <section class="card"><h2>Заканчивается${low.length ? ": " + low.length : ""}</h2>${low.slice(0, 7).map((p) =>
        `<div class="line"><span>${esc(p.name)}</span><b class="low">${num(have.get(p.id))} ${esc(p.unit)}</b></div>`).join("")
        || '<p class="muted">Всего хватает. Порог задаётся в карточке товара.</p>'}
        ${low.length ? '<p><a class="button" href="#zakup/buy">Заказать в Zakup.KG</a></p>' : ""}</section>
      <section class="card"><h2>Лидеры по прибыли за 14 дней</h2>${top.map((t) =>
        `<div class="line" style="display:block"><div class="line" style="border:0;padding:0"><span>${esc(t.name)}</span><b>${money(t.sum)}</b></div>
        <div class="meter" style="width:${Math.max(0, t.sum) / best * 100}%"></div></div>`).join("") || '<p class="muted">Продаж пока нет.</p>'}</section>
      <section class="card"><h2>Последние операции</h2>${recent.items.map((d) =>
        `<div class="line"><a href="#docs/${d.id}">${docTitle(d)}<br><span class="muted">${moment(d.created)}</span></a>
        <b>${money(d.total)}</b></div>`).join("") || '<p class="muted">Начните с товаров и прихода.</p>'}</section>
    </div>`;
  waitingBanner(main.querySelector("#banner"));
}

export async function reportPage(main) {
  const [products, users] = await Promise.all([list("products"), list("users")]);
  const names = new Map(products.map((p) => [p.id, p.name])), people = new Map(users.map((u) => [u.id, u.name]));
  main.innerHTML = `${header("Прибыль по товарам", '<button type="button" class="alt" id="excel">Скачать Excel</button>')}
    <div class="chips" id="chips"></div>
    <div class="row"><label>С<input type="date" id="from"></label><label>По<input type="date" id="to" value="${today()}"></label></div>
    <div id="out"></div><div class="error"></div>`;
  let rows = [], version = 0;
  const show = () => run(main, async () => {
    const mine = ++version;
    const report = await get("report", { from: main.querySelector("#from").value, to: main.querySelector("#to").value });
    if (mine !== version) return;
    rows = report.products.map((r) => [names.get(r.product), r.qty, r.revenue, r.cost, cents(r.revenue - r.cost)]);
    const sum = (i) => cents(rows.reduce((a, r) => a + r[i], 0));
    main.querySelector("#out").innerHTML = `<div class="stats">
      ${[["Выручка", 2], ["Себестоимость", 3], ["Прибыль", 4]].map(([label, i]) =>
        `<div class="card"><span class="muted">${label}</span><big class="${i === 4 ? "good" : ""}">${money(sum(i))} с</big></div>`).join("")}</div>`
      + table(`<th>Товар</th><th class="n">Продано</th><th class="n">Выручка</th><th class="n">Себестоимость</th><th class="n">Прибыль</th>`,
        rows.map((r) => `<tr><td>${esc(r[0])}</td><td class="n">${num(r[1])}</td><td class="n">${money(r[2])}</td>
          <td class="n">${money(r[3])}</td><td class="n ${r[4] < 0 ? "low" : "good"}">${money(r[4])}</td></tr>`), "За эти дни продаж нет.")
      + (report.cashiers.length ? "<h2>Кассиры</h2>" + table(`<th>Кто</th><th class="n">Чеков</th><th class="n">Продажи минус возвраты</th>`,
        report.cashiers.map((c) => `<tr><td>${esc(people.get(c.author))}</td><td class="n">${c.checks}</td><td class="n">${money(c.sum)}</td></tr>`), "") : "");
  });
  main.querySelector("#from").onchange = main.querySelector("#to").onchange = show;
  main.querySelector("#excel").onclick = () => run(main, () => excel.report(
    ["Товар", "Продано", "Выручка", "Себестоимость", "Прибыль"], rows));
  chips(main.querySelector("#chips"), [["0", "Сегодня"], ["6", "Неделя"], ["29", "Месяц"]], (days) => {
    main.querySelector("#from").value = shiftDay(-Number(days));
    main.querySelector("#to").value = today();
    show();
  });
}
