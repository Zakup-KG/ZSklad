// Вход, меню и переходы между экранами. Сами экраны — в папке js/.
import { pb, session, get, post, field, errorText, esc, onSubmit } from "./js/core.js";
import { homePage, reportPage } from "./js/reports.js";
import { kassaPage } from "./js/kassa.js";
import { productsPage, importPage } from "./js/products.js";
import { zakupPage, acceptPage, buyPage } from "./js/zakup.js";
import { docsPage, docPage } from "./js/docs.js";
import { debtsPage, debtPage } from "./js/debts.js";
import { staffPage, partnersPage, warehousesPage, passwordPage } from "./js/settings.js";

const root = document.getElementById("root");
const pages = {
  home: ["Главная", homePage], kassa: ["Касса", kassaPage], products: ["Товары", productsPage], zakup: ["Закуп", zakupPage],
  docs: ["Документы", docsPage], debts: ["Долги", debtsPage], report: ["Отчёты", reportPage], staff: ["Сотрудники", staffPage],
  partners: ["Контрагенты", partnersPage], warehouses: ["Склады", warehousesPage], password: ["Пароль", passwordPage],
};
// Страницы второго уровня: #раздел/что-то
const inner = {
  products: (main, id) => (id === "import" ? importPage(main) : productsPage(main)),
  zakup: (main, id) => (id === "buy" ? buyPage(main) : acceptPage(main, id)),
  docs: docPage, debts: debtPage,
};

const phoneOf = (v) => v.replace(/[\s()-]/g, "");
async function signIn(phone, password) {
  try {
    await pb.collection("users").authWithPassword(phone, password);
  } catch (error) {
    if (error.status === 400 || error.status === 403) throw new Error("Неверный телефон или пароль, либо доступ закрыт владельцем.");
    throw error;
  }
  render();
}

// mode: login — вход, new — новый склад, zakup — новый склад по аккаунту Zakup.KG.
async function authScreen(mode = "login") {
  const titles = { login: "Вход", new: "Новый склад", zakup: "Вход через Zakup.KG" };
  const fields = field("Телефон", "phone", "+996", 'type="tel" required autocomplete="username"')
    + field("Пароль", "password", "", `type="password" minlength="8" required autocomplete="${mode === "new" ? "new-password" : "current-password"}"`);
  root.innerHTML = `<main class="center"><form class="card auth"><p class="brand">Zakup Склад</p><h1>${titles[mode]}</h1>
    ${mode === "new" ? field("Название магазина или склада", "org", "", 'required maxlength="120"') + field("Ваше имя", "name", "", "required") : ""}
    ${mode === "zakup" ? '<p class="muted">Введите телефон и пароль магазина в Zakup.KG. Создадим склад с тем же названием и сразу подключим заказы.</p>' : ""}
    ${fields}<div class="error" role="alert"></div>
    <button class="wide">${mode === "login" ? "Войти" : "Создать склад"}</button>
    <div class="actions" id="other"></div></form></main>`;
  const other = root.querySelector("#other");
  const link = (to, text) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "alt";
    button.textContent = text;
    button.onclick = () => authScreen(to);
    other.append(button);
  };
  if (mode === "login") link("new", "Создать новый склад"); else link("login", "У меня есть склад");
  onSubmit(root.querySelector("form"), async (v) => {
    const phone = phoneOf(v.phone);
    if (mode === "new") await post("register", { ...v, phone });
    if (mode === "zakup") return signIn((await post("zakup/register", { phone, password: v.password })).phone, v.password);
    await signIn(phone, v.password);
  });
  if (mode === "login") {
    const info = await get("info").catch(() => ({}));
    if (info.zakup && other.isConnected) link("zakup", "У меня магазин в Zakup.KG");
  }
}

async function render() {
  document.querySelectorAll("dialog").forEach((d) => d.close());
  if (!pb.authStore.isValid) return authScreen();
  const [name, id] = location.hash.slice(1).split("/");
  const page = pages[name] ? name : "home";
  const menu = Object.entries(pages).map(([key, [title]]) =>
    `${key === "partners" ? "<hr>" : ""}<a href="#${key}"${key === page ? ' class="on" aria-current="page"' : ""}>${title}</a>`).join("");
  const scroll = root.querySelector("nav")?.scrollLeft || 0;
  root.innerHTML = `<div class="shell"><nav><b>Zakup Склад</b>${menu}<a href="#" id="exit">Выйти</a></nav>
    <main><div class="muted">Загрузка…</div></main></div>`;
  // На телефоне меню прокручивается вбок: оставляем открытый раздел на виду.
  const nav = root.querySelector("nav");
  nav.scrollLeft = scroll;
  if (nav.scrollWidth > nav.clientWidth) nav.querySelector(".on")?.scrollIntoView({ inline: "center", block: "nearest" });
  root.querySelector("#exit").onclick = (e) => {
    e.preventDefault();
    pb.authStore.clear();
    history.replaceState(null, "", location.pathname);
    render();
  };
  const main = root.querySelector("main");
  try {
    // Заблокированный или сменивший пароль на другом устройстве сразу попадает на экран входа.
    await get("me");
    if (!main.isConnected) return; // уже открыли другой раздел
    if (id && inner[page]) await inner[page](main, id);
    else await pages[page][1](main);
  } catch (error) {
    if (error.status === 401) return session.expired();
    main.innerHTML = `<div class="card"><p class="error">${esc(error.status === 404 ? "Такой записи нет." : errorText(error))}</p>
      <button type="button" id="again">Повторить</button></div>`;
    main.querySelector("#again").onclick = render;
  }
}

session.expired = () => {
  pb.authStore.clear();
  render();
};
addEventListener("hashchange", render);
render();
