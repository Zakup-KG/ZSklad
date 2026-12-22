/// <reference path="../pb_data/types.d.ts" />

// Схема учёта склада. Каждая запись принадлежит организации (org), чужие организации не видны.
migrate((app) => {
  const MEMBER = "@request.auth.id != '' && org = @request.auth.org";
  const CREATE = "@request.auth.id != '' && @request.body.org = @request.auth.org";
  const UPDATE = MEMBER + " && @request.body.org:changed = false";

  const created = { type: "autodate", name: "created", onCreate: true, onUpdate: false };
  const updated = { type: "autodate", name: "updated", onCreate: true, onUpdate: true };
  const rel = (name, c, opts) =>
    Object.assign({ type: "relation", name: name, collectionId: c.id, maxSelect: 1, cascadeDelete: false }, opts || {});
  const text = (name, max, required) => ({ type: "text", name: name, max: max, required: !!required });
  const num = (name, opts) => Object.assign({ type: "number", name: name }, opts || {});

  const save = (name, rules, fields, indexes) => {
    const c = new Collection(Object.assign({
      type: "base", name: name, listRule: MEMBER, viewRule: MEMBER,
      createRule: null, updateRule: null, deleteRule: null,
      fields: fields.concat([created, updated]), indexes: indexes || [],
    }, rules));
    app.save(c);
    return c;
  };
  // Справочники, которые сотрудники меняют напрямую. Остальное меняет только сервер (pb_hooks).
  const editable = { createRule: CREATE, updateRule: UPDATE };

  const orgs = new Collection({
    type: "base", name: "orgs",
    listRule: "id = @request.auth.org", viewRule: "id = @request.auth.org",
    createRule: null, updateRule: null, deleteRule: null,
    fields: [text("name", 120, true), created, updated],
  });
  app.save(orgs);

  const users = app.findCollectionByNameOrId("users");
  users.listRule = MEMBER;
  users.viewRule = MEMBER;
  users.createRule = null;
  users.updateRule = null;
  users.deleteRule = null;
  users.passwordAuth.enabled = true;
  users.passwordAuth.identityFields = ["phone"];
  users.oauth2.enabled = false;
  users.otp.enabled = false;
  users.mfa.enabled = false;
  users.fields.getByName("email").required = false;
  users.fields.add(new TextField({ name: "phone", required: true, pattern: "^\\+?[0-9]{9,15}$" }));
  users.fields.add(new SelectField({ name: "role", required: true, maxSelect: 1, values: ["owner", "staff"] }));
  users.fields.add(new RelationField({ name: "org", required: true, collectionId: orgs.id, maxSelect: 1 }));
  users.addIndex("idx_users_phone", true, "phone", "");
  app.save(users);

  const org = rel("org", orgs, { required: true });

  const warehouses = save("warehouses",
    Object.assign({ deleteRule: MEMBER }, editable),
    [org, text("name", 100, true), text("address", 200)],
    ["CREATE UNIQUE INDEX idx_wh_name ON warehouses (org, name)"]);

  const products = save("products", editable, [
    org, text("name", 200, true), text("sku", 60), text("barcode", 60), text("unit", 20),
    num("buy_price", { min: 0 }), num("sale_price", { min: 0 }), num("min_stock", { min: 0 }),
    num("cost", { min: 0 }), // средняя себестоимость, считает сервер
    { type: "bool", name: "archived" },
  ], ["CREATE UNIQUE INDEX idx_product_barcode ON products (org, barcode) WHERE barcode != ''"]);

  const counterparties = save("counterparties",
    Object.assign({ deleteRule: MEMBER }, editable),
    [org, text("name", 150, true), text("phone", 30), text("note", 500),
      { type: "select", name: "kind", required: true, maxSelect: 1, values: ["supplier", "customer"] }]);

  const documents = save("documents", {}, [
    org,
    { type: "select", name: "type", required: true, maxSelect: 1, values: ["receipt", "sale", "writeoff", "transfer", "inventory"] },
    { type: "select", name: "status", required: true, maxSelect: 1, values: ["draft", "posted"] },
    num("number", { onlyInt: true }), { type: "date", name: "date", required: true },
    rel("warehouse", warehouses, { required: true }), rel("to_warehouse", warehouses),
    rel("counterparty", counterparties), text("note", 500), num("total"),
    num("seq", { onlyInt: true }), // порядок проведения
    rel("author", users),
  ], ["CREATE UNIQUE INDEX idx_doc_number ON documents (org, type, number)"]);

  save("document_lines", {}, [
    org, rel("document", documents, { required: true, cascadeDelete: true }),
    rel("product", products, { required: true }), num("qty", { min: 0 }), num("price", { min: 0 }),
  ]);

  save("stock", {}, [
    org, rel("warehouse", warehouses, { required: true, cascadeDelete: true }),
    rel("product", products, { required: true }), num("qty"),
  ], ["CREATE UNIQUE INDEX idx_stock ON stock (warehouse, product)"]);

  save("stock_moves", {}, [
    org, rel("document", documents, { required: true, cascadeDelete: true }),
    rel("warehouse", warehouses, { required: true }), rel("product", products, { required: true }),
    text("kind", 20, true), num("qty"), num("price"), num("cost"), num("seq", { onlyInt: true }),
  ], ["CREATE INDEX idx_moves_product ON stock_moves (product, seq)", "CREATE INDEX idx_moves_doc ON stock_moves (document)"]);

  // Защита от перебора паролей.
  const s = app.settings();
  s.rateLimits.enabled = true;
  s.rateLimits.excludedIPs = ["127.0.0.1", "::1"];
  s.rateLimits.rules = [
    { label: "*:auth", maxRequests: 10, duration: 60 },
    { label: "POST /api/sklad/register", maxRequests: 5, duration: 60 },
    { label: "/api/", maxRequests: 600, duration: 10 },
  ];
  app.save(s);
});
