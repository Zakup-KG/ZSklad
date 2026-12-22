/// <reference path="../pb_data/types.d.ts" />

// Категория товара: по ней фильтруются плитки в кассе.
migrate((app) => {
  const products = app.findCollectionByNameOrId("products");
  products.fields.add(new TextField({ name: "category", max: 60 }));
  app.save(products);
});
