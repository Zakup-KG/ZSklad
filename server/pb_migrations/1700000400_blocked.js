/// <reference path="../pb_data/types.d.ts" />

// Блокировка сотрудника: заблокированный не может войти и обновить вход.
migrate((app) => {
  const users = app.findCollectionByNameOrId("users");
  users.fields.add(new BoolField({ name: "blocked" }));
  users.authRule = "blocked != true";
  app.save(users);
});
