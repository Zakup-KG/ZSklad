/// <reference path="../pb_data/types.d.ts" />

// Касса: смены, чеки (продажа со сменой) и возвраты по чекам.
migrate((app) => {
  const MEMBER = "@request.auth.id != '' && org = @request.auth.org";
  const id = (name) => app.findCollectionByNameOrId(name).id;
  const num = (name) => new NumberField({ name: name });
  const rel = (name, collection, required) =>
    new RelationField({ name: name, collectionId: collection, required: !!required, maxSelect: 1 });

  const shifts = new Collection({
    type: "base", name: "shifts", listRule: MEMBER, viewRule: MEMBER,
    createRule: null, updateRule: null, deleteRule: null,
    fields: [
      { type: "relation", name: "org", collectionId: id("orgs"), required: true, maxSelect: 1 },
      { type: "relation", name: "warehouse", collectionId: id("warehouses"), required: true, maxSelect: 1 },
      { type: "relation", name: "cashier", collectionId: id("users"), required: true, maxSelect: 1 },
      { type: "select", name: "status", required: true, maxSelect: 1, values: ["open", "closed"] },
      { type: "number", name: "opening_cash" }, { type: "number", name: "closing_cash" },
      { type: "number", name: "expected_cash" }, { type: "date", name: "closed_at" },
      { type: "autodate", name: "created", onCreate: true, onUpdate: false },
    ],
    // У кассира не больше одной открытой смены.
    indexes: ["CREATE UNIQUE INDEX idx_shift_open ON shifts (cashier) WHERE status = 'open'"],
  });
  app.save(shifts);

  const documents = app.findCollectionByNameOrId("documents");
  documents.fields.getByName("type").values = ["receipt", "sale", "writeoff", "transfer", "inventory", "return"];
  documents.fields.add(rel("shift", shifts.id));
  documents.fields.add(rel("source", documents.id)); // чек, по которому сделан возврат
  documents.fields.add(num("pay_cash"));
  documents.fields.add(num("pay_card"));
  documents.fields.add(num("received")); // сколько наличных дал покупатель
  documents.fields.add(new TextField({ name: "uid", max: 40 })); // защита от повторной отправки
  documents.addIndex("idx_doc_uid", true, "org, uid", "uid != ''");
  app.save(documents);
});
