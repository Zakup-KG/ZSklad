/// <reference path="../pb_data/types.d.ts" />

// Долги: часть прихода или продажи, не оплаченная сразу (documents.debt), и оплаты (payments).
migrate((app) => {
  const MEMBER = "@request.auth.id != '' && org = @request.auth.org";
  const id = (name) => app.findCollectionByNameOrId(name).id;
  const relation = (name, collection, required) =>
    ({ type: "relation", name: name, collectionId: id(collection), required: !!required, maxSelect: 1 });

  const documents = app.findCollectionByNameOrId("documents");
  // У возврата «в счёт долга» значение отрицательное.
  documents.fields.add(new NumberField({ name: "debt" }));
  app.save(documents);

  app.save(new Collection({
    type: "base", name: "payments", listRule: MEMBER, viewRule: MEMBER,
    createRule: null, updateRule: null, deleteRule: null,
    fields: [
      relation("org", "orgs", true), relation("counterparty", "counterparties", true),
      relation("shift", "shifts"), relation("author", "users"),
      // supplier: мы платим поставщику, customer: покупатель платит нам
      { type: "select", name: "kind", required: true, maxSelect: 1, values: ["supplier", "customer"] },
      { type: "select", name: "method", required: true, maxSelect: 1, values: ["cash", "card"] },
      { type: "number", name: "amount", required: true }, { type: "date", name: "date", required: true },
      { type: "text", name: "note", max: 500 }, { type: "text", name: "uid", max: 40 },
      { type: "autodate", name: "created", onCreate: true, onUpdate: false },
    ],
    indexes: ["CREATE UNIQUE INDEX idx_payment_uid ON payments (org, uid) WHERE uid != ''"],
  }));
});
