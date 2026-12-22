/// <reference path="../pb_data/types.d.ts" />

// Ограничить подбор старого пароля при смене.
migrate((app) => {
  const s = app.settings();
  s.rateLimits.rules.push({ label: "POST /api/sklad/password", maxRequests: 5, duration: 60 });
  app.save(s);
});
