const http = require("http");
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const dns = require("dns");
const { Mailer } = require("./mail");
const hh = require("./hh");

const PORT = Number(process.env.PORT) || 8787;
const ROOT = __dirname;
const DATA_FILE = path.join(ROOT, "data", "db.json");
const MAIL_FILE = path.join(ROOT, "data", "mail.json");
const HH_FILE = path.join(ROOT, "data", "hh.json");
const HH_CALLBACK = "/api/hh/callback";
const FORMATS = ["Офис", "Удалённо", "Гибрид"];
const STATUSES = ["draft", "sent", "wait", "interview", "offer", "reject"];

const SCHEMA = [
    "create table if not exists users (id text primary key, name text not null, email text not null unique, email_verified boolean not null default false, salt text not null, hash text not null, created_at timestamptz not null, hh jsonb)",
    "create table if not exists sessions (token text primary key, user_id text not null references users(id) on delete cascade, expires bigint not null)",
    "create table if not exists applications (id text primary key, user_id text not null references users(id) on delete cascade, company text not null, role text not null, direction text not null default '', format text not null, city text not null default '', link text not null default '', applied_at text not null default '', next_at text not null default '', status text not null, note text not null default '', hh_id text not null default '')",
    "create unique index if not exists applications_user_hh on applications (user_id, hh_id) where hh_id <> ''",
    "create table if not exists resets (hash text primary key, email text not null, expires bigint not null, sent_at bigint not null)",
    "create table if not exists confirms (hash text primary key, email text not null, expires bigint not null, sent_at bigint not null)",
    "create table if not exists oauth_states (state text primary key, user_id text not null references users(id) on delete cascade, expires bigint not null)"
];

class Store {
    constructor() {
        this.pool = null;
        this.writeChain = Promise.resolve();
        this.data = { users: [], sessions: [], applications: [], resets: [], confirms: [], states: [] };
    }

    normalize() {
        this.data.users = this.data.users || [];
        this.data.sessions = this.data.sessions || [];
        this.data.applications = this.data.applications || [];
        this.data.resets = this.data.resets || [];
        this.data.confirms = this.data.confirms || [];
        this.data.states = this.data.states || [];
    }

    async open(url) {
        const { Pool } = require("pg");
        const remote = url.indexOf("localhost") === -1 && url.indexOf("127.0.0.1") === -1;
        this.pool = new Pool({
            connectionString: url,
            ssl: remote ? { rejectUnauthorized: false } : false
        });
        for (const statement of SCHEMA) {
            await this.pool.query(statement);
        }
        await this.load();
        await this.importFileIfEmpty();
    }

    async load() {
        const users = await this.pool.query("select * from users order by created_at");
        const sessions = await this.pool.query("select * from sessions");
        const applications = await this.pool.query("select * from applications");
        const resets = await this.pool.query("select * from resets");
        const confirms = await this.pool.query("select * from confirms");
        const states = await this.pool.query("select * from oauth_states");
        this.data.users = users.rows.map(function (row) {
            const user = {
                id: row.id,
                name: row.name,
                email: row.email,
                emailVerified: row.email_verified,
                salt: row.salt,
                hash: row.hash,
                createdAt: new Date(row.created_at).toISOString()
            };
            if (row.hh) {
                user.hh = row.hh;
            }
            return user;
        });
        this.data.sessions = sessions.rows.map(function (row) {
            return { token: row.token, userId: row.user_id, expires: Number(row.expires) };
        });
        this.data.applications = applications.rows.map(function (row) {
            return {
                id: row.id,
                userId: row.user_id,
                company: row.company,
                role: row.role,
                direction: row.direction,
                format: row.format,
                city: row.city,
                link: row.link,
                appliedAt: row.applied_at,
                nextAt: row.next_at,
                status: row.status,
                note: row.note,
                hhId: row.hh_id || ""
            };
        });
        this.data.resets = resets.rows.map(function (row) {
            return { email: row.email, hash: row.hash, expires: Number(row.expires), sentAt: Number(row.sent_at) };
        });
        this.data.confirms = confirms.rows.map(function (row) {
            return { email: row.email, hash: row.hash, expires: Number(row.expires), sentAt: Number(row.sent_at) };
        });
        this.data.states = states.rows.map(function (row) {
            return { state: row.state, userId: row.user_id, expires: Number(row.expires) };
        });
        this.normalize();
    }

    async importFileIfEmpty() {
        if (this.data.users.length || !fs.existsSync(DATA_FILE)) {
            return;
        }
        let parsed;
        try {
            parsed = JSON.parse(fs.readFileSync(DATA_FILE, "utf8"));
        } catch (error) {
            return;
        }
        this.data = parsed;
        this.normalize();
        await this.writeAll(JSON.parse(JSON.stringify(this.data)));
        fs.renameSync(DATA_FILE, DATA_FILE + ".imported");
    }

    async writeAll(snapshot) {
        const client = await this.pool.connect();
        try {
            await client.query("begin");
            await client.query("delete from oauth_states");
            await client.query("delete from confirms");
            await client.query("delete from resets");
            await client.query("delete from sessions");
            await client.query("delete from applications");
            await client.query("delete from users");
            for (const user of snapshot.users) {
                await client.query(
                    "insert into users (id, name, email, email_verified, salt, hash, created_at, hh) values ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)",
                    [
                        user.id,
                        user.name,
                        user.email,
                        user.emailVerified !== false,
                        user.salt,
                        user.hash,
                        user.createdAt,
                        user.hh ? JSON.stringify(user.hh) : null
                    ]
                );
            }
            for (const row of snapshot.sessions) {
                await client.query(
                    "insert into sessions (token, user_id, expires) values ($1, $2, $3)",
                    [row.token, row.userId, row.expires]
                );
            }
            for (const row of snapshot.applications) {
                await client.query(
                    "insert into applications (id, user_id, company, role, direction, format, city, link, applied_at, next_at, status, note, hh_id) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)",
                    [
                        row.id,
                        row.userId,
                        row.company,
                        row.role,
                        row.direction || "",
                        row.format,
                        row.city || "",
                        row.link || "",
                        row.appliedAt || "",
                        row.nextAt || "",
                        row.status,
                        row.note || "",
                        row.hhId || ""
                    ]
                );
            }
            for (const row of snapshot.resets) {
                await client.query(
                    "insert into resets (hash, email, expires, sent_at) values ($1, $2, $3, $4)",
                    [row.hash, row.email, row.expires, row.sentAt]
                );
            }
            for (const row of snapshot.confirms) {
                await client.query(
                    "insert into confirms (hash, email, expires, sent_at) values ($1, $2, $3, $4)",
                    [row.hash, row.email, row.expires, row.sentAt]
                );
            }
            for (const row of snapshot.states) {
                await client.query(
                    "insert into oauth_states (state, user_id, expires) values ($1, $2, $3)",
                    [row.state, row.userId, row.expires]
                );
            }
            await client.query("commit");
        } catch (error) {
            await client.query("rollback");
            throw error;
        } finally {
            client.release();
        }
    }

    save() {
        const snapshot = JSON.parse(JSON.stringify(this.data));
        this.writeChain = this.writeChain.then(() => {
            return this.writeAll(snapshot);
        }).catch(function (error) {
            console.log("db", error.message);
        });
    }

    persist() {
        this.save();
        return this.writeChain;
    }
}

class PasswordHasher {
    static create(password) {
        const salt = crypto.randomBytes(16).toString("hex");
        const hash = crypto.scryptSync(password, salt, 32).toString("hex");
        return { salt, hash };
    }

    static verify(password, salt, hash) {
        const next = crypto.scryptSync(String(password), String(salt), 32);
        const prev = Buffer.from(String(hash), "hex");
        if (next.length !== prev.length) {
            return false;
        }
        return crypto.timingSafeEqual(next, prev);
    }
}

class AccountBook {
    constructor(store) {
        this.store = store;
        this.dummy = PasswordHasher.create("otklik-dummy-password");
    }

    findByEmail(email) {
        return this.store.data.users.find(function (user) {
            return user.email === email;
        }) || null;
    }

    findByName(name) {
        const key = String(name || "").toLocaleLowerCase("ru");
        return this.store.data.users.find(function (user) {
            return String(user.name || "").toLocaleLowerCase("ru") === key;
        }) || null;
    }

    publicUser(user) {
        return { id: user.id, name: user.name, email: user.email };
    }

    register(input) {
        const nameError = nameProblem(input.name);
        const name = cleanName(input.name);
        const email = cleanEmail(input.email);
        const password = String(input.password || "");
        if (nameError) {
            throw httpError(400, nameError);
        }
        if (!email) {
            throw httpError(400, "Почта записана не так");
        }
        if (password.length < 8) {
            throw httpError(400, "Пароль короче 8 символов");
        }
        if (password.length > 72) {
            throw httpError(400, "Пароль слишком длинный");
        }
        const existing = this.findByEmail(email);
        if (existing && existing.emailVerified !== false) {
            throw httpError(409, "Такая почта уже есть");
        }
        const named = this.findByName(name);
        if (named && (!existing || named.id !== existing.id)) {
            throw httpError(409, "Такое имя уже занято");
        }
        const secret = PasswordHasher.create(password);
        if (existing) {
            existing.name = name;
            existing.salt = secret.salt;
            existing.hash = secret.hash;
            this.store.save();
            return this.publicUser(existing);
        }
        const user = {
            id: createId(),
            name: name,
            email: email,
            emailVerified: false,
            salt: secret.salt,
            hash: secret.hash,
            createdAt: new Date().toISOString()
        };
        this.store.data.users.push(user);
        this.store.save();
        return this.publicUser(user);
    }

    login(input) {
        const email = cleanEmail(input.email);
        const password = String(input.password || "");
        const user = email ? this.findByEmail(email) : null;
        const salt = user ? user.salt : this.dummy.salt;
        const hash = user ? user.hash : this.dummy.hash;
        const ok = PasswordHasher.verify(password, salt, hash);
        if (!user || !ok) {
            throw httpError(401, "Неверная почта или пароль");
        }
        if (user.emailVerified === false) {
            throw httpError(403, "Сначала подтверди почту. Письмо уже отправлено.");
        }
        return this.publicUser(user);
    }
}

class SessionBook {
    constructor(store) {
        this.store = store;
    }

    open(userId) {
        const token = crypto.randomBytes(24).toString("hex");
        this.store.data.sessions.push({
            token: token,
            userId: userId,
            expires: Date.now() + 30 * 24 * 60 * 60 * 1000
        });
        this.store.save();
        return token;
    }

    userId(token) {
        if (!token) {
            return "";
        }
        const row = this.store.data.sessions.find(function (item) {
            return item.token === token;
        });
        if (!row) {
            return "";
        }
        if (row.expires < Date.now()) {
            this.close(token);
            return "";
        }
        return row.userId;
    }

    close(token) {
        this.store.data.sessions = this.store.data.sessions.filter(function (item) {
            return item.token !== token;
        });
        this.store.save();
    }
}

class ApplicationBook {
    constructor(store) {
        this.store = store;
    }

    list(userId) {
        return this.store.data.applications.filter(function (item) {
            return item.userId === userId;
        }).map(publicApplication);
    }

    create(userId, input) {
        const item = cleanApplication(input, null);
        if (item.hhId && this.byHh(userId, item.hhId)) {
            throw httpError(409, "Эта вакансия уже есть в списке");
        }
        item.userId = userId;
        this.store.data.applications.push(item);
        this.store.save();
        return publicApplication(item);
    }

    update(userId, id, input) {
        const current = this.owned(userId, id);
        const next = cleanApplication(input, current);
        const other = next.hhId ? this.byHh(userId, next.hhId) : null;
        if (other && other.id !== id) {
            throw httpError(409, "Эта вакансия уже есть в списке");
        }
        next.userId = userId;
        const index = this.store.data.applications.findIndex(function (item) {
            return item.id === id && item.userId === userId;
        });
        this.store.data.applications[index] = next;
        this.store.save();
        return publicApplication(next);
    }

    remove(userId, id) {
        const before = this.store.data.applications.length;
        this.store.data.applications = this.store.data.applications.filter(function (item) {
            return !(item.id === id && item.userId === userId);
        });
        if (this.store.data.applications.length === before) {
            throw httpError(404, "Отклик не найден");
        }
        this.store.save();
    }

    byHh(userId, hhId) {
        return this.store.data.applications.find(function (item) {
            return item.userId === userId && item.hhId === hhId;
        }) || null;
    }

    owned(userId, id) {
        const item = this.store.data.applications.find(function (row) {
            return row.id === id && row.userId === userId;
        });
        if (!item) {
            throw httpError(404, "Отклик не найден");
        }
        return item;
    }
}

function httpError(status, message) {
    const error = new Error(message);
    error.status = status;
    return error;
}

function createId() {
    return Date.now().toString(36) + crypto.randomBytes(3).toString("hex");
}

function cleanEmail(value) {
    const email = String(value || "").trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return "";
    }
    return email;
}

function nameProblem(value) {
    const name = String(value || "").trim().replace(/\s+/g, " ");
    if (name.length < 2) {
        return "Напиши имя";
    }
    if (name.length > 40) {
        return "Имя слишком длинное";
    }
    if (!/^[\p{L}\p{N}](?:[\p{L}\p{N} .'_-]*[\p{L}\p{N}])?$/u.test(name)) {
        return "Имя записано не так";
    }
    return "";
}

function cleanName(value) {
    if (nameProblem(value)) {
        return "";
    }
    return String(value || "").trim().replace(/\s+/g, " ");
}

function withTimeout(promise, ms, message) {
    return new Promise(function (resolve, reject) {
        const timer = setTimeout(function () {
            reject(httpError(502, message));
        }, ms);
        promise.then(function (value) {
            clearTimeout(timer);
            resolve(value);
        }, function (error) {
            clearTimeout(timer);
            reject(error);
        });
    });
}

function publicAddress(ip) {
    if (/^(127\.|0\.|10\.|192\.168\.|169\.254\.|198\.1[89]\.)/.test(ip)) {
        return false;
    }
    if (/^172\.(1[6-9]|2\d|3[0-1])\./.test(ip)) {
        return false;
    }
    if (ip === "::1" || ip.indexOf("fc") === 0 || ip.indexOf("fd") === 0 || ip.indexOf("fe80") === 0) {
        return false;
    }
    return true;
}

async function domainAcceptsMail(domain) {
    const host = String(domain || "").toLowerCase();
    if (!host || host === "localhost" || host.endsWith(".local") || host.endsWith(".invalid") || host.endsWith(".test")) {
        return false;
    }
    try {
        const mx = await withTimeout(dns.promises.resolveMx(host), 8000, "Не получилось проверить почту. Попробуй ещё раз.");
        const exchange = (mx || []).some(function (row) {
            return String(row.exchange || "").replace(/\.$/, "").length > 0;
        });
        if (exchange) {
            return true;
        }
    } catch (error) {
        if (error.status) {
            throw error;
        }
        if (error.code !== "ENODATA" && error.code !== "ENOTFOUND") {
            throw httpError(502, "Не получилось проверить почту. Попробуй ещё раз.");
        }
    }
    try {
        const addresses = await withTimeout(dns.promises.resolve4(host), 8000, "Не получилось проверить почту. Попробуй ещё раз.");
        if ((addresses || []).some(publicAddress)) {
            return true;
        }
    } catch (error) {
        if (error.status) {
            throw error;
        }
    }
    try {
        const addresses = await withTimeout(dns.promises.resolve6(host), 8000, "Не получилось проверить почту. Попробуй ещё раз.");
        return (addresses || []).some(publicAddress);
    } catch (error) {
        if (error.status) {
            throw error;
        }
        return false;
    }
}

function cleanDate(value) {
    const text = String(value || "");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) {
        return "";
    }
    return text;
}

function cleanApplication(input, previous) {
    const data = input || {};
    const company = String(data.company || "").trim().slice(0, 80);
    const role = String(data.role || "").trim().slice(0, 80);
    if (!company || !role) {
        throw httpError(400, "Нужны компания и должность");
    }
    const appliedAt = cleanDate(data.appliedAt);
    const nextAt = cleanDate(data.nextAt);
    if (appliedAt && nextAt && nextAt < appliedAt) {
        throw httpError(400, "Следующий шаг не может быть раньше даты отклика");
    }
    return {
        id: previous ? previous.id : createId(),
        company: company,
        role: role,
        direction: String(data.direction || "").trim().slice(0, 60),
        format: FORMATS.indexOf(data.format) === -1 ? "Офис" : data.format,
        city: String(data.city || "").trim().slice(0, 40),
        link: String(data.link || "").trim().slice(0, 400),
        appliedAt: appliedAt,
        nextAt: nextAt,
        status: STATUSES.indexOf(data.status) === -1 ? "draft" : data.status,
        note: String(data.note || "").trim().slice(0, 400),
        hhId: cleanHhId(data.hhId || (previous && previous.hhId) || "")
    };
}

function publicApplication(item) {
    return {
        id: item.id,
        company: item.company,
        role: item.role,
        direction: item.direction,
        format: item.format,
        city: item.city,
        link: item.link,
        appliedAt: item.appliedAt,
        nextAt: item.nextAt,
        status: item.status,
        note: item.note,
        hhId: item.hhId || ""
    };
}

function cookies(req) {
    const out = {};
    String(req.headers.cookie || "").split(";").forEach(function (part) {
        const pair = part.split("=");
        const key = (pair[0] || "").trim();
        if (!key) {
            return;
        }
        out[key] = decodeURIComponent((pair.slice(1).join("=") || "").trim());
    });
    return out;
}

function readBody(req) {
    return new Promise(function (resolve, reject) {
        const chunks = [];
        let size = 0;
        req.on("data", function (chunk) {
            size += chunk.length;
            if (size > 1000000) {
                reject(httpError(400, "Слишком большой запрос"));
                req.destroy();
                return;
            }
            chunks.push(chunk);
        });
        req.on("end", function () {
            if (!chunks.length) {
                resolve({});
                return;
            }
            try {
                resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
            } catch (error) {
                reject(httpError(400, "Не понял запрос"));
            }
        });
        req.on("error", reject);
    });
}

function send(res, status, body, headers) {
    const payload = JSON.stringify(body || {});
    res.writeHead(status, Object.assign({
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
        "Content-Length": Buffer.byteLength(payload)
    }, headers || {}));
    res.end(payload);
}

function sessionCookie(token) {
    return "otklik=" + token + "; HttpOnly; Path=/; SameSite=Lax; Max-Age=2592000";
}

function clearCookie() {
    return "otklik=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0";
}

function requestBase(req) {
    if (process.env.PUBLIC_URL) {
        return String(process.env.PUBLIC_URL).replace(/\/$/, "");
    }
    const forwarded = req && req.headers ? req.headers["x-forwarded-host"] : "";
    const host = forwarded || (req && req.headers && req.headers.host) || ("127.0.0.1:" + PORT);
    let proto = (req && req.headers && req.headers["x-forwarded-proto"]) || "http";
    proto = String(proto).split(",")[0].trim();
    return proto + "://" + String(host).split(",")[0].trim();
}

function lanAddress() {
    const nets = os.networkInterfaces();
    const list = [];
    Object.keys(nets).forEach(function (name) {
        (nets[name] || []).forEach(function (net) {
            const ip4 = net.family === "IPv4" || net.family === 4;
            const ip = net.address || "";
            const home = ip.indexOf("192.168.") === 0 || ip.indexOf("10.") === 0 || /^172\.(1[6-9]|2\d|3[0-1])\./.test(ip);
            if (!ip4 || net.internal || !home) {
                return;
            }
            if (/vethernet|wsl|hyper-v|virtual|vmware|vbox|docker|loopback|bluetooth|radmin|meta/i.test(name)) {
                return;
            }
            list.push({ name: name, address: ip });
        });
    });
    const wifi = list.find(function (item) {
        return /wi-?fi|wlan|wireless|беспровод/i.test(item.name);
    });
    return (wifi || list[0] || { address: "127.0.0.1" }).address;
}

function cleanHhId(value) {
    const text = String(value || "").replace(/\D/g, "");
    return text.length >= 5 ? text.slice(0, 12) : "";
}

function isLocal(req) {
    const ip = req.socket.remoteAddress || "";
    return ip === "127.0.0.1" || ip === "::1" || ip === "::ffff:127.0.0.1";
}

function readJsonFile(file) {
    try {
        return JSON.parse(fs.readFileSync(file, "utf8"));
    } catch (error) {
        return null;
    }
}

function writeJsonFile(file, data) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = file + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
    fs.renameSync(tmp, file);
}

function hhKeys() {
    const fromEnvId = String(process.env.HH_CLIENT_ID || "").trim();
    const fromEnvSecret = String(process.env.HH_CLIENT_SECRET || "").trim();
    if (fromEnvId && fromEnvSecret) {
        return { clientId: fromEnvId, clientSecret: fromEnvSecret };
    }
    const data = readJsonFile(HH_FILE);
    if (!data || !data.clientId || !data.clientSecret) {
        return null;
    }
    return {
        clientId: String(data.clientId).trim(),
        clientSecret: String(data.clientSecret).trim()
    };
}

function hhRedirect(req) {
    if (process.env.HH_REDIRECT) {
        return String(process.env.HH_REDIRECT).replace(/\/$/, "");
    }
    return requestBase(req) + HH_CALLBACK;
}

function issueResetLink(email) {
    const token = crypto.randomBytes(24).toString("hex");
    const hash = crypto.createHash("sha256").update(token).digest("hex");
    const now = Date.now();
    store.data.resets = (store.data.resets || []).filter(function (row) {
        return row.email !== email && row.expires > now;
    });
    store.data.resets.push({
        email: email,
        hash: hash,
        expires: now + 24 * 60 * 60 * 1000,
        sentAt: now
    });
    store.save();
    return token;
}

function recentReset(email) {
    const row = (store.data.resets || []).find(function (item) {
        return item.email === email;
    });
    if (!row) {
        return false;
    }
    return Date.now() - row.sentAt < 60000;
}

function takeReset(token) {
    const hash = crypto.createHash("sha256").update(String(token || "")).digest("hex");
    const row = (store.data.resets || []).find(function (item) {
        return item.hash.length === hash.length && crypto.timingSafeEqual(Buffer.from(item.hash), Buffer.from(hash));
    });
    if (!row || row.expires < Date.now()) {
        throw httpError(400, "Ссылка устарела. Запроси новую.");
    }
    store.data.resets = store.data.resets.filter(function (item) {
        return item.hash !== row.hash;
    });
    store.save();
    return row.email;
}

function resetLetter(name, link) {
    const who = String(name || "").replace(/[<>&"]/g, "");
    const hello = who ? "Здравствуйте, " + who + "." : "Здравствуйте.";
    return [
        "<!DOCTYPE html><html><body style=\"margin:0;background:#f3f5f8;font-family:Arial,sans-serif;\">",
        "<table role=\"presentation\" width=\"100%\" cellpadding=\"0\" cellspacing=\"0\" style=\"background:#f3f5f8;padding:32px 12px;\">",
        "<tr><td align=\"center\">",
        "<table role=\"presentation\" width=\"560\" cellpadding=\"0\" cellspacing=\"0\" style=\"max-width:560px;background:#ffffff;border-radius:16px;padding:40px 36px;\">",
        "<tr><td align=\"center\" style=\"font-size:22px;font-weight:700;color:#1d4ed8;letter-spacing:-0.03em;\">Отклик</td></tr>",
        "<tr><td align=\"center\" style=\"padding-top:28px;font-size:26px;line-height:1.25;font-weight:700;color:#101828;\">Можно задать новый пароль</td></tr>",
        "<tr><td align=\"center\" style=\"padding-top:16px;font-size:16px;line-height:1.5;color:#344054;\">" + hello + " Мы получили запрос на смену пароля. Нажмите кнопку и задайте новый.</td></tr>",
        "<tr><td align=\"center\" style=\"padding-top:28px;\">",
        "<a href=\"" + link + "\" style=\"display:inline-block;background:#1d4ed8;color:#ffffff;text-decoration:none;font-size:16px;font-weight:700;padding:14px 28px;border-radius:8px;\">Задать новый пароль</a>",
        "</td></tr>",
        "<tr><td align=\"center\" style=\"padding-top:22px;font-size:13px;line-height:1.5;color:#667085;\">Если это были не вы, ничего не делайте. Пароль не изменится.<br>Ссылка действует сутки.</td></tr>",
        "</table></td></tr></table></body></html>"
    ].join("");
}

async function sendResetLink(email, name, link) {
    if (!mailer.configured()) {
        throw httpError(503, "Для ящика otklik-rabot@mail.ru ещё нет пароля отправки.");
    }
    await mailer.send(email, "Сброс пароля в Отклике", resetLetter(name, link));
}

function issueConfirm(email) {
    const token = crypto.randomBytes(24).toString("hex");
    const hash = crypto.createHash("sha256").update(token).digest("hex");
    const now = Date.now();
    store.data.confirms = (store.data.confirms || []).filter(function (row) {
        return row.email !== email && row.expires > now;
    });
    store.data.confirms.push({
        email: email,
        hash: hash,
        expires: now + 24 * 60 * 60 * 1000,
        sentAt: now
    });
    store.save();
    return token;
}

function recentConfirm(email) {
    const row = (store.data.confirms || []).find(function (item) {
        return item.email === email;
    });
    if (!row) {
        return false;
    }
    return Date.now() - row.sentAt < 60000;
}

function takeConfirm(token) {
    const hash = crypto.createHash("sha256").update(String(token || "")).digest("hex");
    const row = (store.data.confirms || []).find(function (item) {
        return item.hash.length === hash.length && crypto.timingSafeEqual(Buffer.from(item.hash), Buffer.from(hash));
    });
    if (!row || row.expires < Date.now()) {
        throw httpError(400, "Ссылка устарела. Зарегистрируйся ещё раз.");
    }
    store.data.confirms = store.data.confirms.filter(function (item) {
        return item.hash !== row.hash;
    });
    store.save();
    return row.email;
}

function confirmLetter(name, link) {
    const who = String(name || "").replace(/[<>&"]/g, "");
    const hello = who ? "Здравствуйте, " + who + "." : "Здравствуйте.";
    return [
        "<!DOCTYPE html><html><body style=\"margin:0;background:#f3f5f8;font-family:Arial,sans-serif;\">",
        "<table role=\"presentation\" width=\"100%\" cellpadding=\"0\" cellspacing=\"0\" style=\"background:#f3f5f8;padding:32px 12px;\">",
        "<tr><td align=\"center\">",
        "<table role=\"presentation\" width=\"560\" cellpadding=\"0\" cellspacing=\"0\" style=\"max-width:560px;background:#ffffff;border-radius:16px;padding:40px 36px;\">",
        "<tr><td align=\"center\" style=\"font-size:22px;font-weight:700;color:#1d4ed8;letter-spacing:-0.03em;\">Отклик</td></tr>",
        "<tr><td align=\"center\" style=\"padding-top:28px;font-size:26px;line-height:1.25;font-weight:700;color:#101828;\">Подтвердите почту</td></tr>",
        "<tr><td align=\"center\" style=\"padding-top:16px;font-size:16px;line-height:1.5;color:#344054;\">" + hello + " Нажмите кнопку, и аккаунт заработает. Без этого войти не получится.</td></tr>",
        "<tr><td align=\"center\" style=\"padding-top:28px;\">",
        "<a href=\"" + link + "\" style=\"display:inline-block;background:#1d4ed8;color:#ffffff;text-decoration:none;font-size:16px;font-weight:700;padding:14px 28px;border-radius:8px;\">Подтвердить почту</a>",
        "</td></tr>",
        "<tr><td align=\"center\" style=\"padding-top:22px;font-size:13px;line-height:1.5;color:#667085;\">Если это были не вы, ничего не делайте.<br>Ссылка действует сутки.</td></tr>",
        "</table></td></tr></table></body></html>"
    ].join("");
}

async function sendConfirmLink(email, name, link) {
    if (!mailer.configured()) {
        throw httpError(503, "Для ящика otklik-rabot@mail.ru ещё нет пароля отправки.");
    }
    await mailer.send(email, "Подтверди почту в Отклике", confirmLetter(name, link));
}

function userById(id) {
    return store.data.users.find(function (item) {
        return item.id === id;
    }) || null;
}

function saveHhTokens(user, token) {
    user.hh = {
        accessToken: token.access_token,
        refreshToken: token.refresh_token || (user.hh && user.hh.refreshToken) || "",
        expires: Date.now() + Number(token.expires_in || 3600) * 1000
    };
    store.save();
}

async function negotiationsFor(user) {
    const keys = hhKeys();
    if (!keys || !user.hh || !user.hh.accessToken) {
        throw httpError(400, "Сначала подключи hh.ru");
    }
    try {
        return await hh.listNegotiations(user.hh.accessToken);
    } catch (error) {
        if (error.status !== 401 && error.status !== 403) {
            throw error;
        }
        if (!user.hh.refreshToken) {
            throw httpError(401, "hh.ru попросил войти ещё раз");
        }
        const refreshed = await hh.refreshToken(keys, user.hh.refreshToken);
        if (refreshed.status !== 200 || !refreshed.data.access_token) {
            throw httpError(401, "hh.ru попросил войти ещё раз");
        }
        saveHhTokens(user, refreshed.data);
        return hh.listNegotiations(user.hh.accessToken);
    }
}

function staticPath(urlPath) {
    let raw = urlPath.split("?")[0];
    try {
        raw = decodeURIComponent(raw);
    } catch (error) {
        return "";
    }
    const requestPath = raw === "/" ? "/index.html" : raw;
    const root = path.resolve(ROOT);
    const resolved = path.resolve(root, "." + requestPath);
    if (resolved !== root && !resolved.startsWith(root + path.sep)) {
        return "";
    }
    const relative = path.relative(root, resolved);
    const blocked = {
        "server.js": true,
        "mail.js": true,
        "hh.js": true,
        "start.bat": true,
        "keep.bat": true,
        "start-hidden.vbs": true
    };
    if (blocked[path.basename(resolved).toLowerCase()] || relative.startsWith("data" + path.sep)) {
        return "";
    }
    return resolved;
}

const types = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".json": "application/json; charset=utf-8",
    ".woff2": "font/woff2"
};

const store = new Store();

const GLYPHS = {
    A: ["01110", "10001", "10001", "11111", "10001", "10001", "10001"],
    B: ["11110", "10001", "10001", "11110", "10001", "10001", "11110"],
    C: ["01111", "10000", "10000", "10000", "10000", "10000", "01111"],
    D: ["11110", "10001", "10001", "10001", "10001", "10001", "11110"],
    E: ["11111", "10000", "10000", "11110", "10000", "10000", "11111"],
    F: ["11111", "10000", "10000", "11110", "10000", "10000", "10000"],
    G: ["01111", "10000", "10000", "10111", "10001", "10001", "01111"],
    H: ["10001", "10001", "10001", "11111", "10001", "10001", "10001"],
    J: ["00111", "00010", "00010", "00010", "00010", "10010", "01100"],
    K: ["10001", "10010", "10100", "11000", "10100", "10010", "10001"],
    L: ["10000", "10000", "10000", "10000", "10000", "10000", "11111"],
    M: ["10001", "11011", "10101", "10101", "10001", "10001", "10001"],
    N: ["10001", "11001", "10101", "10011", "10001", "10001", "10001"],
    P: ["11110", "10001", "10001", "11110", "10000", "10000", "10000"],
    R: ["11110", "10001", "10001", "11110", "10100", "10010", "10001"],
    S: ["01111", "10000", "10000", "01110", "00001", "00001", "11110"],
    T: ["11111", "00100", "00100", "00100", "00100", "00100", "00100"],
    U: ["10001", "10001", "10001", "10001", "10001", "10001", "01110"],
    V: ["10001", "10001", "10001", "10001", "10001", "01010", "00100"],
    W: ["10001", "10001", "10001", "10101", "10101", "10101", "01010"],
    X: ["10001", "10001", "01010", "00100", "01010", "10001", "10001"],
    Y: ["10001", "10001", "01010", "00100", "00100", "00100", "00100"],
    Z: ["11111", "00001", "00010", "00100", "01000", "10000", "11111"],
    "2": ["01110", "10001", "00001", "00010", "00100", "01000", "11111"],
    "3": ["11110", "00001", "00001", "01110", "00001", "00001", "11110"],
    "4": ["00010", "00110", "01010", "10010", "11111", "00010", "00010"],
    "5": ["11111", "10000", "10000", "11110", "00001", "00001", "11110"],
    "6": ["01110", "10000", "10000", "11110", "10001", "10001", "01110"],
    "7": ["11111", "00001", "00010", "00100", "01000", "01000", "01000"],
    "8": ["01110", "10001", "10001", "01110", "10001", "10001", "01110"],
    "9": ["01110", "10001", "10001", "01111", "00001", "00001", "01110"]
};

const captchaBook = new Map();
const rateBook = new Map();

function clientIp(req) {
    return String(req.socket.remoteAddress || "local");
}

function rateLimit(req, name, limit, windowMs) {
    const key = name + ":" + clientIp(req);
    const now = Date.now();
    const hits = (rateBook.get(key) || []).filter(function (time) {
        return now - time < windowMs;
    });
    if (hits.length >= limit) {
        throw httpError(429, "Слишком много попыток. Подожди пару минут.");
    }
    hits.push(now);
    rateBook.set(key, hits);
}

function drawCaptcha(text) {
    const scale = 4;
    const gap = 8;
    const width = 16 + text.length * (5 * scale + gap);
    const height = 56;
    const parts = [
        '<svg xmlns="http://www.w3.org/2000/svg" width="' + width + '" height="' + height + '" viewBox="0 0 ' + width + " " + height + '">',
        '<rect width="100%" height="100%" fill="#eef2f6"/>'
    ];
    for (let n = 0; n < 7; n++) {
        const y1 = 4 + (n * 7) % 40;
        const y2 = 18 + ((n * 11) % 34);
        parts.push('<line x1="0" y1="' + y1 + '" x2="' + width + '" y2="' + y2 + '" stroke="#c5ced8" stroke-width="1"/>');
    }
    for (let i = 0; i < text.length; i++) {
        const rows = GLYPHS[text[i]];
        const left = 10 + i * (5 * scale + gap);
        rows.forEach(function (row, y) {
            for (let x = 0; x < row.length; x++) {
                if (row[x] !== "1") {
                    continue;
                }
                parts.push('<rect x="' + (left + x * scale) + '" y="' + (12 + y * scale) + '" width="' + scale + '" height="' + scale + '" fill="#172033"/>');
            }
        });
    }
    parts.push("</svg>");
    return parts.join("");
}

function issueCaptcha() {
    const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    let text = "";
    const now = Date.now();
    captchaBook.forEach(function (row, id) {
        if (row.expires < now) {
            captchaBook.delete(id);
        }
    });
    for (let i = 0; i < 5; i++) {
        text += alphabet[crypto.randomInt(alphabet.length)];
    }
    const id = crypto.randomBytes(16).toString("hex");
    captchaBook.set(id, { answer: text, expires: now + 5 * 60 * 1000 });
    return { id: id, svg: drawCaptcha(text) };
}

function takeCaptcha(id, answer) {
    const row = captchaBook.get(String(id || ""));
    if (row) {
        captchaBook.delete(String(id));
    }
    const given = String(answer || "").trim().toUpperCase();
    if (!row || row.expires < Date.now() || given !== row.answer) {
        throw httpError(400, "Символы с картинки не те");
    }
}
const accounts = new AccountBook(store);
const sessions = new SessionBook(store);
const applications = new ApplicationBook(store);
const mailer = new Mailer(MAIL_FILE);

const server = http.createServer(async function (req, res) {
    try {
        const url = new URL(req.url, "http://127.0.0.1");
        const pathname = url.pathname;
        const token = cookies(req).otklik || "";
        const userId = sessions.userId(token);

        if (pathname === "/api/health" && req.method === "GET") {
            send(res, 200, { ok: true });
            return;
        }
        if (pathname === "/api/me" && req.method === "GET") {
            const user = store.data.users.find(function (item) { return item.id === userId; });
            if (!user) {
                send(res, 401, { error: "Нужно войти" });
                return;
            }
            send(res, 200, { user: accounts.publicUser(user) });
            return;
        }
        if (pathname === "/api/captcha" && req.method === "GET") {
            rateLimit(req, "captcha", 30, 10 * 60 * 1000);
            send(res, 200, issueCaptcha());
            return;
        }
        if (pathname === "/api/register" && req.method === "POST") {
            rateLimit(req, "register", 5, 15 * 60 * 1000);
            const body = await readBody(req);
            takeCaptcha(body.captchaId, body.captcha);
            const nameError = nameProblem(body.name);
            if (nameError) {
                throw httpError(400, nameError);
            }
            const email = cleanEmail(body.email);
            if (!email) {
                throw httpError(400, "Почта записана не так");
            }
            const password = String(body.password || "");
            if (password.length < 8) {
                throw httpError(400, "Пароль короче 8 символов");
            }
            if (password.length > 72) {
                throw httpError(400, "Пароль слишком длинный");
            }
            const named = accounts.findByName(cleanName(body.name));
            const waiting = accounts.findByEmail(email);
            if (named && (!waiting || named.id !== waiting.id)) {
                throw httpError(409, "Такое имя уже занято");
            }
            if (waiting && waiting.emailVerified !== false) {
                throw httpError(409, "Такая почта уже есть");
            }
            if (!(await domainAcceptsMail(email.split("@")[1]))) {
                throw httpError(400, "Такой почты нет");
            }
            if (waiting && waiting.emailVerified === false && recentConfirm(email)) {
                send(res, 200, { ok: true, pending: true });
                return;
            }
            const before = accounts.findByEmail(email);
            const user = accounts.register(body);
            const token = issueConfirm(email);
            const link = requestBase(req) + "/?confirm=" + token;
            try {
                await sendConfirmLink(email, user.name, link);
            } catch (error) {
                store.data.confirms = (store.data.confirms || []).filter(function (row) {
                    return row.email !== email;
                });
                if (!before || before.emailVerified !== false) {
                    store.data.users = store.data.users.filter(function (item) {
                        return item.id !== user.id;
                    });
                }
                store.save();
                if (/получател/.test(String(error.message || ""))) {
                    throw httpError(400, "Такой почты нет");
                }
                throw error.status ? error : httpError(502, error.message || "Письмо не ушло");
            }
            send(res, 200, { ok: true, pending: true });
            return;
        }
        if (pathname === "/api/email/confirm" && req.method === "POST") {
            const body = await readBody(req);
            const email = takeConfirm(body.token);
            const user = accounts.findByEmail(email);
            if (!user) {
                throw httpError(400, "Ссылка устарела. Зарегистрируйся ещё раз.");
            }
            user.emailVerified = true;
            store.save();
            send(res, 200, { ok: true });
            return;
        }
        if (pathname === "/api/login" && req.method === "POST") {
            rateLimit(req, "login", 8, 15 * 60 * 1000);
            const body = await readBody(req);
            const user = accounts.login(body);
            const next = sessions.open(user.id);
            send(res, 200, { user: user }, { "Set-Cookie": sessionCookie(next) });
            return;
        }
        if (pathname === "/api/password/forgot" && req.method === "POST") {
            rateLimit(req, "forgot", 5, 60 * 60 * 1000);
            const body = await readBody(req);
            const email = cleanEmail(body.email);
            if (!email) {
                throw httpError(400, "Почта записана не так");
            }
            const user = accounts.findByEmail(email);
            if (user && !recentReset(email)) {
                const token = issueResetLink(email);
                const link = requestBase(req) + "/?reset=" + token;
                try {
                    await sendResetLink(email, user.name, link);
                } catch (error) {
                    store.data.resets = (store.data.resets || []).filter(function (row) {
                        return row.email !== email;
                    });
                    store.save();
                    throw error.status ? error : httpError(502, error.message || "Письмо не ушло");
                }
            }
            send(res, 200, { ok: true });
            return;
        }
        if (pathname === "/api/password/reset" && req.method === "POST") {
            rateLimit(req, "reset", 8, 15 * 60 * 1000);
            const body = await readBody(req);
            const password = String(body.password || "");
            if (password.length < 8) {
                throw httpError(400, "Пароль короче 8 символов");
            }
            if (password.length > 72) {
                throw httpError(400, "Пароль слишком длинный");
            }
            const email = takeReset(body.token);
            const user = accounts.findByEmail(email);
            if (!user) {
                throw httpError(400, "Ссылка устарела. Запроси новую.");
            }
            const secret = PasswordHasher.create(password);
            user.salt = secret.salt;
            user.hash = secret.hash;
            store.data.sessions = store.data.sessions.filter(function (item) {
                return item.userId !== user.id;
            });
            store.save();
            send(res, 200, { ok: true });
            return;
        }
        if (pathname === "/api/hh/status" && req.method === "GET") {
            if (!userId) {
                send(res, 401, { error: "Нужно войти" });
                return;
            }
            const user = userById(userId);
            send(res, 200, {
                configured: !!hhKeys(),
                connected: !!(user && user.hh && user.hh.accessToken),
                redirect: hhRedirect(req)
            });
            return;
        }
        if (pathname === "/api/hh/keys" && req.method === "POST") {
            if (!userId || !isLocal(req)) {
                send(res, 403, { error: "Ключи hh.ru сохраняются только на этом компьютере" });
                return;
            }
            const body = await readBody(req);
            const clientId = String(body.clientId || "").trim();
            const clientSecret = String(body.clientSecret || "").trim();
            if (clientId.length < 8 || clientSecret.length < 8 || clientId.length > 200 || clientSecret.length > 200) {
                throw httpError(400, "Client ID и секрет выглядят не так");
            }
            writeJsonFile(HH_FILE, { clientId: clientId, clientSecret: clientSecret });
            send(res, 200, { ok: true });
            return;
        }
        if (pathname === "/api/hh/import" && req.method === "POST") {
            if (!userId) {
                send(res, 401, { error: "Нужно войти" });
                return;
            }
            const body = await readBody(req);
            const vacancy = await hh.readVacancy(body.url);
            send(res, 200, { item: vacancy });
            return;
        }
        if (pathname === "/api/hh/connect" && req.method === "GET") {
            if (!userId) {
                send(res, 401, { error: "Нужно войти" });
                return;
            }
            const keys = hhKeys();
            if (!keys) {
                send(res, 400, { error: "Сначала сохрани Client ID приложения hh.ru" });
                return;
            }
            const state = crypto.randomBytes(16).toString("hex");
            const now = Date.now();
            store.data.states = (store.data.states || []).filter(function (item) {
                return item.expires > now;
            });
            store.data.states.push({ state: state, userId: userId, expires: now + 10 * 60 * 1000 });
            store.save();
            const redirect = "https://hh.ru/oauth/authorize?response_type=code&role=applicant&client_id="
                + encodeURIComponent(keys.clientId)
                + "&state=" + state
                + "&redirect_uri=" + encodeURIComponent(hhRedirect(req));
            res.writeHead(302, { Location: redirect });
            res.end();
            return;
        }
        if (pathname === "/api/hh/callback" && req.method === "GET") {
            const code = url.searchParams.get("code") || "";
            const state = url.searchParams.get("state") || "";
            const keys = hhKeys();
            const saved = (store.data.states || []).find(function (item) {
                return item.state === state && item.expires > Date.now();
            });
            store.data.states = (store.data.states || []).filter(function (item) {
                return item.state !== state;
            });
            store.save();
            if (!keys || !saved || !code) {
                res.writeHead(302, { Location: "/?hh=error" });
                res.end();
                return;
            }
            const token = await hh.exchangeCode(keys, code, hhRedirect(req));
            const user = userById(saved.userId);
            if (!user || token.status !== 200 || !token.data.access_token) {
                res.writeHead(302, { Location: "/?hh=error" });
                res.end();
                return;
            }
            saveHhTokens(user, token.data);
            res.writeHead(302, { Location: "/?hh=connected" });
            res.end();
            return;
        }
        if (pathname === "/api/hh/sync" && req.method === "POST") {
            if (!userId) {
                send(res, 401, { error: "Нужно войти" });
                return;
            }
            const user = userById(userId);
            const rows = await negotiationsFor(user);
            let added = 0;
            let updated = 0;
            rows.forEach(function (row) {
                const current = applications.byHh(userId, row.hhId);
                if (!current) {
                    applications.create(userId, row);
                    added += 1;
                    return;
                }
                applications.update(userId, current.id, {
                    company: row.company,
                    role: row.role,
                    direction: current.direction,
                    format: row.format,
                    city: row.city || current.city,
                    link: row.link,
                    appliedAt: current.appliedAt || row.appliedAt,
                    nextAt: current.nextAt,
                    status: row.status,
                    note: current.note,
                    hhId: row.hhId
                });
                updated += 1;
            });
            send(res, 200, { added: added, updated: updated });
            return;
        }
        if (pathname === "/api/logout" && req.method === "POST") {
            sessions.close(token);
            send(res, 200, { ok: true }, { "Set-Cookie": clearCookie() });
            return;
        }
        if (pathname === "/api/applications" && req.method === "GET") {
            if (!userId) {
                send(res, 401, { error: "Нужно войти" });
                return;
            }
            send(res, 200, { items: applications.list(userId) });
            return;
        }
        if (pathname === "/api/applications" && req.method === "POST") {
            if (!userId) {
                send(res, 401, { error: "Нужно войти" });
                return;
            }
            const body = await readBody(req);
            send(res, 201, { item: applications.create(userId, body) });
            return;
        }
        const itemMatch = pathname.match(/^\/api\/applications\/([a-z0-9]+)$/i);
        if (itemMatch && (req.method === "PUT" || req.method === "DELETE")) {
            if (!userId) {
                send(res, 401, { error: "Нужно войти" });
                return;
            }
            if (req.method === "DELETE") {
                applications.remove(userId, itemMatch[1]);
                send(res, 200, { ok: true });
                return;
            }
            const body = await readBody(req);
            send(res, 200, { item: applications.update(userId, itemMatch[1], body) });
            return;
        }
        if (pathname.startsWith("/api/")) {
            send(res, 404, { error: "Нет такого адреса" });
            return;
        }
        const file = staticPath(pathname);
        if (!file || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
            send(res, 404, { error: "Нет страницы" });
            return;
        }
        const ext = path.extname(file).toLowerCase();
        const bytes = fs.readFileSync(file);
        res.writeHead(200, {
            "Content-Type": types[ext] || "application/octet-stream",
            "Content-Length": bytes.length,
            "Cache-Control": "no-store"
        });
        res.end(bytes);
    } catch (error) {
        const status = error.status || 500;
        send(res, status, { error: status === 500 ? "Ошибка сервера" : error.message });
    }
});

server.on("error", function (error) {
    if (error.code === "EADDRINUSE") {
        console.log("Уже запущено: http://127.0.0.1:" + PORT);
        process.exit(0);
    }
    throw error;
});

async function startLocalPostgres() {
    const loaded = await import("embedded-postgres");
    const EmbeddedPostgres = loaded.default;
    const cluster = new EmbeddedPostgres({
        databaseDir: path.join(ROOT, "data", "pg"),
        user: "otklik",
        password: "otklik",
        port: 54329,
        persistent: true,
        autoRehydrateSymlinks: true
    });
    if (!fs.existsSync(path.join(ROOT, "data", "pg", "PG_VERSION"))) {
        await cluster.initialise();
    }
    await cluster.start();
    const client = cluster.getPgClient("postgres");
    await client.connect();
    const found = await client.query("select 1 from pg_database where datname = $1", ["otklik"]);
    if (!found.rows[0]) {
        await client.query("create database otklik");
    }
    await client.end();
    return "postgres://otklik:otklik@127.0.0.1:54329/otklik";
}

async function main() {
    const url = process.env.DATABASE_URL || await startLocalPostgres();
    await store.open(url);
    server.listen(PORT, "0.0.0.0", function () {
        console.log("Отклик на этом компьютере: http://127.0.0.1:" + PORT);
        console.log("Отклик с телефона в той же сети: http://" + lanAddress() + ":" + PORT);
    });
}

main().catch(function (error) {
    console.log(error.message);
    process.exit(1);
});
