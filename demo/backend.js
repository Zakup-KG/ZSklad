// Демо без сервера: выполняет настоящие миграции и серверную логику ZSklad (server/pb_migrations, server/pb_hooks)
// прямо в браузере. Здесь только замена той части PocketBase, которой они пользуются, поверх SQLite (sql.js).

const letters = "abcdefghijklmnopqrstuvwxyz0123456789";
export const newId = () => Array.from(crypto.getRandomValues(new Uint8Array(15)), (b) => letters[b % 36]).join("");
const stamp = (d = new Date()) => d.toISOString().replace("T", " ");
const encode = (value) => btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(value))))
  .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const decode = (text) => JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(text.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0))));
// Не защита, а чтобы пароль, введённый в демо, не лежал в браузере открытым текстом.
const scramble = (text, salt) => {
  let a = 2166136261, b = 5381;
  for (const c of salt + text) { a = Math.imul(a ^ c.codePointAt(0), 16777619); b = Math.imul(b, 33) ^ c.codePointAt(0); }
  return (a >>> 0).toString(36) + (b >>> 0).toString(36);
};

class ApiError extends Error {
  constructor(status, message, data = {}) {
    super(message);
    this.status = status;
    this.data = data;
  }
}
const invalid = (field, code, message) => new ApiError(400, "Failed to save record.", { [field]: { code, message } });

// ---------- Коллекции ----------
class FieldList extends Array {
  add(field) {
    const i = this.findIndex((f) => f.name === field.name);
    if (i >= 0) this[i] = field; else this.push(field);
  }
  getByName(name) { return this.find((f) => f.name === name); }
}
const makeFields = (items) => {
  const list = new FieldList();
  items.forEach((f) => list.push({ ...f }));
  return list;
};
class Collection {
  constructor(data) {
    Object.assign(this, { type: "base", listRule: null, viewRule: null, createRule: null, updateRule: null, deleteRule: null }, data);
    this.id = "pbc_" + data.name;
    this.fields = makeFields(data.fields || []);
    this.indexes = [...(data.indexes || [])];
  }
  addIndex(name, unique, columns, where) {
    this.indexes.push(`CREATE ${unique ? "UNIQUE " : ""}INDEX ${name} ON ${this.name} (${columns})${where ? " WHERE " + where : ""}`);
  }
}
const fieldClass = (type) => class { constructor(data) { Object.assign(this, { type }, data); } };

// ---------- Фильтры PocketBase → SQL ----------
function toSql(filter, params = {}) {
  const values = [];
  const add = (v) => { values.push(typeof v === "boolean" ? Number(v) : v); return "?"; };
  const tokens = [...filter.matchAll(/\s*(?:'((?:\\.|[^'\\])*)'|"((?:\\.|[^"\\])*)"|\{:(\w+)\}|(&&|\|\||!~|!=|>=|<=|[=~<>()])|(-?\d+(?:\.\d+)?)|(@?\w+))/gy)];
  let sql = "", like = false;
  for (const [, single, double, param, op, number, word] of tokens) {
    const text = single ?? double;
    if (op) {
      like = op === "~" || op === "!~";
      sql += { "&&": " AND ", "||": " OR ", "~": " LIKE ", "!~": " NOT LIKE " }[op] || ` ${op} `;
      continue;
    }
    if (word && !["true", "false", "null"].includes(word)) { sql += `"${word}"`; continue; }
    const value = text !== undefined ? text.replace(/\\(.)/g, "$1") : param ? params[param] : number !== undefined ? Number(number) : word === "true";
    if (like) sql += add("%" + String(value).replace(/[\\%_]/g, "\\$&") + "%") + " ESCAPE '\\'";
    else sql += add(value ?? "");
    like = false;
  }
  return { sql, values };
}
const orderBy = (sort) => (sort ? " ORDER BY " + sort.split(",").map((part) => {
  const name = part.trim().replace(/^[-+]/, "");
  return (name === "@rowid" ? "rowid" : `"${name.replace(/\W/g, "")}"`) + (part.trim().startsWith("-") ? " DESC" : "");
}).join(", ") : "");

export function createBackend({ SQL, sources, data, send, env = {} }) {
  const collections = {};
  const settings = { rateLimits: { rules: [] }, trustedProxy: {} };

  // ---------- Записи ----------
  const normal = (field, value) => {
    switch (field?.type) {
      case "number": return Number(value) || 0;
      case "bool": return value === true || value === 1 || value === "true";
      case "json": return typeof value === "string" ? value : JSON.stringify(value ?? null);
      case "date": case "autodate": return !value ? "" : /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\.\d{3}Z$/.test(value) ? value : stamp(new Date(value));
      default: return value === undefined || value === null ? "" : String(value);
    }
  };
  class Record {
    constructor(collection, row) {
      this._c = collection;
      this._new = !row;
      this._d = { id: row ? row.id : newId() };
      collection.fields.forEach((f) => { this._d[f.name] = normal(f, row ? row[f.name] : f.type === "json" ? null : ""); });
      this._o = { ...this._d };
    }
    get id() { return this._d.id; }
    collection() { return this._c; }
    get(name) { return this._d[name]; }
    getString(name) { return String(this._d[name] ?? ""); }
    getInt(name) { return Math.trunc(Number(this._d[name]) || 0); }
    getFloat(name) { return Number(this._d[name]) || 0; }
    getBool(name) { return !!this._d[name]; }
    set(name, value) {
      if (name === "id") this._d.id = String(value);
      else if (this._c.fields.getByName(name)) this._d[name] = normal(this._c.fields.getByName(name), value);
    }
    original() { return new Record(this._c, this._o); }
    setPassword(password) { this._d.password = scramble(password, this.id); this.refreshTokenKey(); }
    validatePassword(password) { return this._d.password === scramble(password, this.id); }
    refreshTokenKey() { this._d.tokenKey = newId(); }
    toJSON() {
      const out = { collectionId: this._c.id, collectionName: this._c.name, id: this.id };
      this._c.fields.forEach((f) => {
        if (!f.hidden) out[f.name] = f.type === "json" ? JSON.parse(this._d[f.name] || "null") : this._d[f.name];
      });
      if (this._expand) out.expand = this._expand;
      return out;
    }
  }

  // ---------- База ----------
  let db;
  const rows = (sql, values) => {
    const statement = db.prepare(sql);
    try {
      statement.bind(values);
      const out = [];
      while (statement.step()) out.push(statement.getAsObject());
      return out;
    } finally { statement.free(); }
  };
  const find = (name, filter, sort, limit = 0, offset = 0, params = {}) => {
    const { sql, values } = filter ? toSql(filter, params) : { sql: "1", values: [] };
    return rows(`SELECT * FROM ${name} WHERE ${sql}${orderBy(sort)}${limit > 0 ? ` LIMIT ${limit} OFFSET ${offset}` : ""}`, values)
      .map((row) => new Record(collections[name], row));
  };

  function validate(record) {
    record._c.fields.forEach((f) => {
      const v = record._d[f.name];
      const empty = v === "" || v === 0 || v === undefined;
      if (f.type === "autodate") return;
      if (f.required && empty) throw invalid(f.name, "validation_required", "Cannot be blank.");
      if (empty) return;
      if (f.type === "text" && f.max && v.length > f.max) throw invalid(f.name, "validation_max_text_constraint", `Must be no more than ${f.max} character(s).`);
      if (f.type === "text" && f.pattern && !new RegExp(f.pattern).test(v)) throw invalid(f.name, "validation_invalid_format", "Invalid value format.");
      if (f.type === "number" && f.min !== undefined && v < f.min) throw invalid(f.name, "validation_min_number_constraint", `Must be larger than ${f.min}`);
      if (f.type === "select" && !f.values.includes(v)) throw invalid(f.name, "validation_invalid_value", "Invalid value " + v);
      if (f.type === "relation" && !rows(`SELECT id FROM ${target(f).name} WHERE id = ?`, [v]).length) {
        throw invalid(f.name, "validation_missing_rel_records", "Failed to find all relation records with the provided ids");
      }
    });
  }
  const target = (field) => Object.values(collections).find((c) => c.id === field.collectionId);

  const app = {
    findCollectionByNameOrId: (name) => collections[name] || Object.values(collections).find((c) => c.id === name),
    settings: () => settings,
    logger: () => console,
    save(item) {
      if (item instanceof Collection) { collections[item.name] = item; return; }
      if (!(item instanceof Record)) return;
      const now = stamp();
      item._c.fields.forEach((f) => { if (f.type === "autodate" && (f.onUpdate || (item._new && f.onCreate))) item._d[f.name] = now; });
      validate(item);
      const names = Object.keys(item._d), values = names.map((n) => (typeof item._d[n] === "boolean" ? Number(item._d[n]) : item._d[n]));
      try {
        if (item._new) db.run(`INSERT INTO ${item._c.name} (${names.map((n) => `"${n}"`)}) VALUES (${names.map(() => "?")})`, values);
        else db.run(`UPDATE ${item._c.name} SET ${names.map((n) => `"${n}" = ?`)} WHERE id = ?`, [...values, item.id]);
      } catch (e) {
        const unique = /UNIQUE constraint failed: (.*)/.exec(e.message);
        if (!unique) throw e;
        throw new ApiError(400, "Failed to save record.", Object.fromEntries(unique[1].split(", ")
          .map((c) => [c.split(".")[1], { code: "validation_not_unique", message: "Value must be unique." }])));
      }
      item._new = false;
      item._o = { ...item._d };
      dirty = true;
    },
    delete(record) {
      Object.values(collections).forEach((c) => c.fields.filter((f) => f.type === "relation" && f.collectionId === record._c.id).forEach((f) => {
        find(c.name, `${f.name} = {:id}`, "", 0, 0, { id: record.id }).forEach((other) => {
          if (f.cascadeDelete) app.delete(other);
          else if (f.required) throw new ApiError(400, "Failed to delete record. Make sure that the record is not part of a required relation reference.");
          else { other.set(f.name, ""); app.save(other); }
        });
      }));
      db.run(`DELETE FROM ${record._c.name} WHERE id = ?`, [record.id]);
      dirty = true;
    },
    findRecordById(name, id) {
      const [record] = find(app.findCollectionByNameOrId(name).name, "id = {:id}", "", 1, 0, { id });
      if (!record) throw new ApiError(404, "The requested resource wasn't found.");
      return record;
    },
    findRecordsByFilter: (name, filter, sort, limit, offset, params) => find(name, filter, sort, limit, offset, params),
    runInTransaction(action) {
      const point = "t" + newId();
      db.run("SAVEPOINT " + point);
      try {
        action(app);
        db.run("RELEASE " + point);
      } catch (e) {
        db.run(`ROLLBACK TO ${point}`);
        db.run(`RELEASE ${point}`);
        throw e;
      }
    },
    db: () => ({
      newQuery(sql) {
        let bound = {};
        const query = {
          bind(params) { bound = params; return query; },
          all(out) {
            const used = {};
            const text = sql.replace(/\{:(\w+)\}/g, (_, n) => { used["$" + n] = bound[n]; return "$" + n; });
            rows(text, used).forEach((r) => out.push(r));
          },
        };
        return query;
      },
    }),
  };

  // ---------- Среда для серверных файлов ----------
  const routes = [], hooks = [];
  const hook = (event) => (handler, ...names) => hooks.push({ event, handler, names });
  const modules = {};
  const globals = {
    Record, Collection, app, $app: app, __hooks: "",
    TextField: fieldClass("text"), NumberField: fieldClass("number"), BoolField: fieldClass("bool"),
    SelectField: fieldClass("select"), RelationField: fieldClass("relation"),
    BadRequestError: class extends ApiError { constructor(m, d) { super(400, m, d); } },
    ForbiddenError: class extends ApiError { constructor(m, d) { super(403, m, d); } },
    NotFoundError: class extends ApiError { constructor(m, d) { super(404, m, d); } },
    ValidationError: class { constructor(code, message) { Object.assign(this, { code, message }); } },
    DynamicModel: class { constructor(shape) { Object.assign(this, shape); } },
    arrayOf: () => [],
    migrate: (up) => up(app),
    routerAdd: (method, path, handler, ...middlewares) => routes.push({
      method, handler, auth: middlewares.length > 0, names: [...path.matchAll(/\{(\w+)\}/g)].map((m) => m[1]),
      pattern: new RegExp("^" + path.replace(/\{\w+\}/g, "([^/]+)") + "$"),
    }),
    routerUse: () => {}, cronAdd: () => {},
    onRecordCreateRequest: hook("create"), onRecordUpdateRequest: hook("update"), onRecordDeleteRequest: hook("delete"),
    $apis: { requireAuth: () => true }, $os: { getenv: (name) => env[name] || "" },
    $http: { send: ({ url, method, body, headers }) => send(method, url, body ? JSON.parse(body) : null, headers) },
    require: (path) => {
      const name = path.replace(/^\//, "");
      if (!modules[name]) {
        modules[name] = { exports: {} };
        execute(sources.modules[name], { module: modules[name] });
      }
      return modules[name].exports;
    },
  };
  function execute(text, extra = {}) {
    const scope = { ...globals, ...extra };
    new Function(...Object.keys(scope), text)(...Object.values(scope));
  }

  collections.users = new Collection({
    name: "users", type: "auth",
    fields: [
      { type: "password", name: "password", hidden: true }, { type: "text", name: "tokenKey", hidden: true },
      { type: "email", name: "email", hidden: true }, { type: "bool", name: "verified", hidden: true }, { type: "text", name: "name", max: 255 },
      { type: "autodate", name: "created", onCreate: true }, { type: "autodate", name: "updated", onCreate: true, onUpdate: true },
    ],
  });
  Object.assign(collections.users, { passwordAuth: {}, oauth2: {}, otp: {}, mfa: {} });
  sources.migrations.forEach((text) => execute(text));
  sources.routes.forEach((text) => execute(text));

  db = new SQL.Database(data);
  if (!data) {
    Object.values(collections).forEach((c) => {
      db.run(`CREATE TABLE ${c.name} (id TEXT PRIMARY KEY, ${c.fields.map((f) =>
        `"${f.name}" ${f.type === "number" || f.type === "bool" ? "NUMERIC DEFAULT 0" : "TEXT DEFAULT ''"} NOT NULL`)})`);
      c.indexes.forEach((sql) => db.run(sql));
    });
  }
  let dirty = false;

  // ---------- Запросы ----------
  function authOf(headers) {
    try {
      const { id, key } = decode((headers.Authorization || headers.authorization).replace(/^Bearer /, "").split(".")[1]);
      const user = app.findRecordById("users", id);
      return user.getString("tokenKey") === key && !user.getBool("blocked") ? user : null;
    } catch { return null; }
  }
  const tokenOf = (user) => [encode({ alg: "none" }),
    encode({ id: user.id, key: user.getString("tokenKey"), type: "auth", collectionId: user._c.id, exp: Math.floor(Date.now() / 1000) + 30 * 86400 }), "demo"].join(".");
  const login = (user) => ({ token: tokenOf(user), record: user });

  function expand(records, list) {
    list.split(",").filter(Boolean).forEach((name) => records.forEach((record) => {
      const back = /^(\w+)_via_(\w+)$/.exec(name);
      const field = record._c.fields.getByName(name);
      let value;
      if (back) value = find(back[1], `${back[2]} = {:id}`, "@rowid", 0, 0, { id: record.id });
      else if (field && record.get(name)) [value] = find(target(field).name, "id = {:id}", "", 1, 0, { id: record.get(name) });
      if (value && (!back || value.length)) (record._expand ||= {})[name] = value;
    }));
    return records;
  }

  function runHooks(event, record, auth, action) {
    const chain = hooks.filter((h) => h.event === event && h.names.includes(record._c.name));
    const step = (i) => {
      if (i === chain.length) return action();
      chain[i].handler({ app, record, auth, hasSuperuserAuth: () => false, next: () => step(i + 1) });
    };
    app.runInTransaction(() => step(0));
  }

  function collectionRequest(method, name, id, query, body, auth) {
    const c = collections[name];
    if (!c) throw new ApiError(404, "Missing collection context.");
    const rule = { GET: c.listRule, POST: c.createRule, PATCH: c.updateRule, DELETE: c.deleteRule }[method];
    if (rule === null || rule === undefined) throw new ApiError(403, "Only superusers can perform this action.");
    const scope = name === "orgs" ? "id" : "org", orgId = auth ? auth.getString("org") : "";
    if (method === "POST") {
      if (!auth || body.org !== orgId) throw new ApiError(400, "Failed to create record.");
      const record = new Record(c);
      for (const key in body) if (key !== "id") record.set(key, body[key]);
      runHooks("create", record, auth, () => app.save(record));
      return record;
    }
    if (id) {
      const [record] = auth ? find(name, `id = {:id} && ${scope} = {:org}`, "", 1, 0, { id, org: orgId }) : [];
      if (!record || (method === "PATCH" && body.org !== undefined && body.org !== orgId)) throw new ApiError(404, "The requested resource wasn't found.");
      if (method === "GET") return expand([record], query.expand || "")[0];
      if (method === "DELETE") { runHooks("delete", record, auth, () => app.delete(record)); return null; }
      for (const key in body) if (key !== "id") record.set(key, body[key]);
      runHooks("update", record, auth, () => app.save(record));
      return record;
    }
    const perPage = Math.min(Number(query.perPage) || 30, 1000), page = Number(query.page) || 1;
    const filter = `${scope} = {:__org}${query.filter ? ` && (${query.filter})` : ""}`;
    const { sql, values } = toSql(filter, { __org: orgId });
    const totalItems = auth ? rows(`SELECT COUNT(*) n FROM ${name} WHERE ${sql}`, values)[0].n : 0;
    const items = auth ? expand(find(name, filter, query.sort, perPage, (page - 1) * perPage, { __org: orgId }), query.expand || "") : [];
    return { page, perPage, totalItems, totalPages: Math.ceil(totalItems / perPage), items };
  }

  function respond(method, path, query, body, auth) {
    if (path === "/api/collections/users/auth-with-password") {
      const [user] = find("users", "phone = {:phone}", "", 1, 0, { phone: String(body.identity) });
      if (!user || !user.validatePassword(String(body.password))) throw new ApiError(400, "Failed to authenticate.");
      if (user.getBool("blocked")) throw new ApiError(403, "Failed to authenticate.");
      return login(user);
    }
    const record = /^\/api\/collections\/(\w+)\/records(?:\/(\w+))?$/.exec(path);
    if (record) return collectionRequest(method, record[1], record[2], query, body, auth);
    for (const route of routes) {
      const match = route.method === method && route.pattern.exec(path);
      if (!match) continue;
      if (route.auth && !auth) throw new ApiError(401, "The request requires valid record authorization token.");
      return route.handler({
        app, auth, requestInfo: () => ({ body, query }), json: (status, value) => value,
        request: { pathValue: (name) => decodeURIComponent(match[1 + route.names.indexOf(name)]) },
      });
    }
    throw new ApiError(404, "The requested resource wasn't found.");
  }

  return {
    // Выполнить запрос к /api/… и вернуть { status, body }.
    handle(method, url, headers = {}, body = null) {
      const { pathname, searchParams } = new URL(url, "http://demo");
      try {
        const result = respond(method, pathname, Object.fromEntries(searchParams), body || {}, authOf(headers));
        return { status: result === null ? 204 : 200, body: result === null ? null : JSON.parse(JSON.stringify(result)) };
      } catch (e) {
        if (!(e instanceof ApiError)) console.error("Демо:", method, pathname, e);
        const status = e.status || 400;
        const message = e.status ? e.message : "Something went wrong while processing your request.";
        return { status, body: { status, message, data: JSON.parse(JSON.stringify(e.data || {})) } };
      }
    },
    login: (phone) => JSON.parse(JSON.stringify(login(find("users", "phone = {:phone}", "", 1, 0, { phone })[0]))),
    run: (sql, values) => db.run(sql, values),
    rows,
    export: () => db.export(),
    changed() { const was = dirty; dirty = false; return was; },
  };
}
