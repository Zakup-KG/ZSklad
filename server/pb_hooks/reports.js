// Отчёты считает база: браузеру не нужно скачивать все движения.
const lib = require(`${__hooks}/lib.js`);
const { fail, query, round } = lib;

const DAY = /^\d{4}-\d{2}-\d{2}$/;

// Продажи минус возвраты за период (включая обе даты): по дням, товарам и кассирам.
function sales(app, orgId, from, to) {
  if (!DAY.test(String(from || "")) || !DAY.test(String(to || ""))) fail("Укажите период.");
  const params = { org: orgId, from: from + " 00:00:00.000Z", to: to + " 23:59:59.999Z" };
  const rows = "FROM stock_moves m JOIN documents d ON d.id = m.document "
    + "WHERE d.org = {:org} AND d.date >= {:from} AND d.date <= {:to} AND d.type IN ('sale', 'return') AND d.status = 'posted'";
  const sums = "SUM(ROUND(-m.qty * m.price, 2)) revenue, SUM(-m.qty * m.cost) cost";
  const money = (r) => Object.assign(r, { revenue: round(r.revenue, 2), cost: round(r.cost, 2) });
  return {
    days: query(app, { day: "", revenue: -0, cost: -0, checks: 0 },
      `SELECT substr(d.date, 1, 10) day, ${sums}, COUNT(DISTINCT CASE WHEN d.type = 'sale' THEN d.id END) checks
        ${rows} GROUP BY 1 ORDER BY 1`, params).map(money),
    products: query(app, { product: "", qty: -0, revenue: -0, cost: -0 },
      `SELECT m.product, SUM(-m.qty) qty, ${sums} ${rows} GROUP BY 1`, params)
      .map((r) => Object.assign(money(r), { qty: round(r.qty, 3) }))
      .sort((a, b) => (b.revenue - b.cost) - (a.revenue - a.cost)),
    cashiers: query(app, { author: "", checks: 0, sum: -0 },
      `SELECT author, SUM(type = 'sale') checks, SUM(CASE WHEN type = 'sale' THEN total ELSE -total END) sum FROM documents
        WHERE org = {:org} AND date >= {:from} AND date <= {:to} AND shift != '' AND status = 'posted'
        GROUP BY 1 ORDER BY 3 DESC`, params).map((r) => Object.assign(r, { sum: round(r.sum, 2) })),
  };
}

// Долги по контрагентам: взято, оплачено, осталось.
function debts(app, orgId) {
  return query(app, { id: "", taken: -0, paid: -0 }, `SELECT c.id,
      COALESCE((SELECT SUM(debt) FROM documents WHERE counterparty = c.id AND status = 'posted'), 0) taken,
      COALESCE((SELECT SUM(amount) FROM payments WHERE counterparty = c.id), 0) paid
    FROM counterparties c WHERE c.org = {:org}`, { org: orgId })
    .map((r) => ({ id: r.id, taken: round(r.taken, 2), paid: round(r.paid, 2), left: round(r.taken - r.paid, 2) }))
    .filter((r) => r.taken || r.paid);
}

module.exports = { sales, debts };
