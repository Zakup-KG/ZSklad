// Запуск демо: настоящий интерфейс (server/pb_public) и серверная логика (server/pb_hooks) без сервера.
import { createBackend } from "./backend.js";
import { createZakup } from "./zakup.js";
import { seed, OWNER, SELLER } from "./seed.js";
import { MIGRATIONS, MODULES, ROUTES } from "./files.js";

const SERVER = "../server/";

const load = async (path) => {
  const response = await fetch(SERVER + path, { cache: "no-cache" });
  if (!response.ok) throw new Error("Не загрузился файл " + path);
  return response.text();
};
const localDay = (offset) => {
  const d = new Date(Date.now() - new Date().getTimezoneOffset() * 60000 + offset * 86400000);
  return d.toISOString().slice(0, 10);
};

// ---------- Хранилище в браузере ----------
const store = (mode, action) => new Promise((resolve, reject) => {
  const open = indexedDB.open("zsklad-demo", 1);
  open.onupgradeneeded = () => open.result.createObjectStore("state");
  open.onerror = () => reject(open.error);
  open.onsuccess = () => {
    const request = action(open.result.transaction("state", mode).objectStore("state"));
    request.onsuccess = () => { open.result.close(); resolve(request.result); };
    request.onerror = () => reject(request.error);
  };
});

async function start() {
  const [SQL, migrations, modules, routes] = await Promise.all([
    initSqlJs({ locateFile: (file) => "vendor/" + file }),
    Promise.all(MIGRATIONS.map((name) => load("pb_migrations/" + name))),
    Promise.all(MODULES.map((name) => load("pb_hooks/" + name))), Promise.all(ROUTES.map((name) => load("pb_hooks/" + name))),
  ]);
  const sources = { migrations, routes, modules: Object.fromEntries(MODULES.map((name, i) => [name, modules[i]])) };
  // Устройство базы изменилось или данным больше суток (графики «сегодня» опустели бы) — начинаем с чистого магазина.
  const version = migrations.join("").length + ":" + localDay(0);
  const saved = await store("readonly", (s) => s.get("demo")).catch(() => null);
  const keep = saved?.version === version;
  const zakup = createZakup(keep ? saved.zakup : null);
  const back = createBackend({ SQL, sources, data: keep ? saved.db : undefined, env: { ZAKUP_URL: "demo" }, send: zakup.send });
  const signIn = (phone) => localStorage.setItem("pocketbase_auth", JSON.stringify(back.login(phone)));
  if (!keep) {
    seed(back, zakup, localDay);
    signIn(OWNER);
    if (!location.hash) location.hash = "home";
  }

  const save = () => store("readwrite", (s) => s.put({ version, db: back.export(), zakup: zakup.state }, "demo")).catch(() => {});
  await save();

  const network = window.fetch.bind(window);
  window.fetch = async (input, options = {}) => {
    const url = new URL(typeof input === "string" ? input : input.url, location.href);
    if (!url.pathname.startsWith("/api/")) return network(input, options);
    const headers = Object.fromEntries(new Headers(options.headers).entries());
    const { status, body } = back.handle(options.method || "GET", url.href, headers, options.body ? JSON.parse(options.body) : null);
    if (back.changed()) await save(); // сразу: страницу могут перезагрузить в любой момент
    return new Response(body === null ? null : JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  };
  await import(SERVER + "pb_public/app.js");

  // ---------- Полоса демо ----------
  const who = document.getElementById("who");
  who.value = JSON.parse(localStorage.getItem("pocketbase_auth") || "{}").record?.phone === SELLER ? "seller" : "owner";
  who.onchange = async () => {
    try { signIn(who.value === "owner" ? OWNER : SELLER); } catch { /* сотрудника удалить нельзя, но на всякий случай */ }
    await save();
    location.reload();
  };
  document.getElementById("reset").onclick = async () => {
    if (!confirm("Стереть всё, что вы сделали в демо, и начать заново?")) return;
    await store("readwrite", (s) => s.clear());
    Object.keys(localStorage).filter((k) => k === "pocketbase_auth" || k.startsWith("check:")).forEach((k) => localStorage.removeItem(k));
    location.hash = "";
    location.reload();
  };
  // Сканер: те же быстрые нажатия клавиш, что присылает настоящий.
  const scan = async (code) => {
    if (!/^#(kassa|products|docs\/new-)/.test(location.hash)) {
      location.hash = "kassa";
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    for (const key of [...code, "Enter"]) document.body.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  };
  document.getElementById("scan").onclick = () => {
    const goods = back.rows("SELECT p.barcode FROM products p JOIN stock s ON s.product = p.id WHERE length(p.barcode) > 7 AND p.archived = 0 AND s.qty > 3");
    scan(goods[Math.floor(Math.random() * goods.length)].barcode);
  };
  document.getElementById("unknown").onclick = () => scan("47099" + String(Math.floor(Math.random() * 1e8)).padStart(8, "0"));
}

start().catch((error) => {
  console.error(error);
  document.getElementById("root").innerHTML = '<p id="start">Демо не запустилось. Обновите страницу или откройте её в свежем Chrome, Safari или Яндекс Браузере.</p>';
});
