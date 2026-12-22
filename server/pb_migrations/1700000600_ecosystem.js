/// <reference path="../pb_data/types.d.ts" />

// Связь с Zakup.KG, несколько штрихкодов у товара, внесение и изъятие денег, индексы и защита за Tailscale.
migrate((app) => {
  const MEMBER = "@request.auth.id != '' && org = @request.auth.org";
  const id = (name) => app.findCollectionByNameOrId(name).id;
  const created = { type: "autodate", name: "created", onCreate: true, onUpdate: false };
  const relation = (name, collection, required, cascade) =>
    ({ type: "relation", name: name, collectionId: id(collection), required: !!required, maxSelect: 1, cascadeDelete: !!cascade });
  const text = (name, max, required) => ({ type: "text", name: name, max: max, required: !!required });

  const products = app.findCollectionByNameOrId("products");
  products.fields.add(new TextField({ name: "extra_barcodes", max: 1000 })); // через пробел
  app.save(products);

  const counterparties = app.findCollectionByNameOrId("counterparties");
  counterparties.fields.add(new TextField({ name: "zakup_id", max: 15 })); // компания в Zakup.KG
  app.save(counterparties);

  // Внесение (плюс) и изъятие (минус) наличных во время смены.
  app.save(new Collection({
    type: "base", name: "cash_moves", listRule: MEMBER, viewRule: MEMBER,
    createRule: null, updateRule: null, deleteRule: null,
    fields: [
      relation("org", "orgs", true), relation("shift", "shifts", true), relation("author", "users"),
      { type: "number", name: "amount", required: true }, text("note", 300), text("uid", 40, true), created,
    ],
    indexes: ["CREATE UNIQUE INDEX idx_cash_uid ON cash_moves (org, uid)", "CREATE INDEX idx_cash_shift ON cash_moves (shift)"],
  }));

  // Подключённый аккаунт магазина в Zakup.KG. Правил доступа нет: ключ входа не отдаётся никому, работает только сервер.
  app.save(new Collection({
    type: "base", name: "zakup_links",
    fields: [
      relation("org", "orgs", true, true), text("company", 15, true), text("company_name", 200), text("phone", 20),
      { type: "text", name: "token", max: 2000, hidden: true }, { type: "date", name: "token_at" },
      { type: "bool", name: "broken" }, { type: "json", name: "skipped", maxSize: 20000 }, created,
    ],
    indexes: ["CREATE UNIQUE INDEX idx_zakup_link_org ON zakup_links (org)"],
  }));

  // Какой товар Zakup.KG какому товару склада соответствует и сколько штук в упаковке.
  app.save(new Collection({
    type: "base", name: "zakup_products", listRule: MEMBER, viewRule: MEMBER,
    fields: [
      relation("org", "orgs", true, true), relation("product", "products", true, true),
      text("zakup_product", 15, true), { type: "number", name: "factor", required: true, min: 0.001 }, created,
    ],
    indexes: [
      "CREATE UNIQUE INDEX idx_zakup_product ON zakup_products (org, zakup_product)",
      "CREATE INDEX idx_zakup_product_local ON zakup_products (product)",
    ],
  }));

  const index = (collection, name, columns) => {
    const c = app.findCollectionByNameOrId(collection);
    c.addIndex(name, false, columns, "");
    app.save(c);
  };
  index("documents", "idx_doc_date", "org, date");
  index("documents", "idx_doc_seq", "org, seq");
  index("documents", "idx_doc_shift", "shift");
  index("documents", "idx_doc_source", "source");
  index("documents", "idx_doc_counterparty", "counterparty");
  index("document_lines", "idx_line_document", "document");
  index("payments", "idx_payment_counterparty", "counterparty");
  index("payments", "idx_payment_shift", "shift");
  index("stock", "idx_stock_product", "product");

  // За Tailscale Funnel все запросы приходят с 127.0.0.1, настоящий адрес прокси дописывает в X-Forwarded-For последним.
  // Без этого ограничение частоты входов из интернета не работало бы.
  const s = app.settings();
  s.trustedProxy.headers = ["X-Forwarded-For"];
  s.trustedProxy.useLeftmostIP = false;
  s.rateLimits.rules.push({ label: "POST /api/sklad/zakup/register", maxRequests: 5, duration: 60 });
  s.rateLimits.rules.push({ label: "POST /api/sklad/zakup/connect", maxRequests: 5, duration: 60 });
  app.save(s);
});
