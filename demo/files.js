// Файлы сервера, на которых работает демо. Полноту списка проверяет server/tests/demo.mjs.
export const MIGRATIONS = ["1700000000_schema.js", "1700000100_kassa.js", "1700000200_debts.js", "1700000300_password_limit.js",
  "1700000400_blocked.js", "1700000500_category.js", "1700000600_ecosystem.js"];
export const MODULES = ["lib.js", "kassa.js", "import.js", "reports.js", "zakup.js"];
export const ROUTES = ["sklad.pb.js", "zakup.pb.js"];
