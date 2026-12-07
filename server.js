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

class Store {
    constructor(file) {
        this.file = file;
        this.pool = null;
        this.writeChain = Promise.resolve();
        this.data = { users: [], sessions: [], applications: [], resets: [], confirms: [], states: [] };
        if (!process.env.DATABASE_URL) {
            this.loadFile();
        }
    }

    loadFile() {
        fs.mkdirSync(path.dirname(this.file), { recursive: true });
        if (!fs.existsSync(this.file)) {
            this.save();
            return;
        }
        try {
            this.data = JSON.parse(fs.readFileSync(this.file, "utf8"));
        } catch (error) {
            fs.renameSync(this.file, this.file + ".broken");
            this.save();
        }
        this.normalize();
    }

    normalize() {
        this.data.users = this.data.users || [];
        this.data.sessions = this.data.sessions || [];
        this.data.applications = this.data.applications || [];
        this.data.resets = this.data.resets || [];
        this.data.confirms = this.data.confirms || [];
        this.data.states = this.data.states || [];
    }

    async useDatabase(url) {
        const { Pool } = require("pg");
        this.pool = new Pool({
            connectionString: url,
            ssl: url.indexOf("localhost") === -1 ? { rejectUnauthorized: false } : false
        });
        await this.pool.query("create table if not exists app_state (id integer primary key, doc jsonb not null)");
        const found = await this.pool.query("select doc from app_state where id = 1");
        if (found.rows[0] && found.rows[0].doc) {
            this.data = found.rows[0].doc;
        }
        this.normalize();
        await this.persist();
    }

    save() {
        if (this.pool) {
            const snapshot = JSON.stringify(this.data);
            this.writeChain = this.writeChain.then(() => {
                return this.pool.query(
                    "insert into app_state (id, doc) values (1, $1::jsonb) on conflict (id) do update set doc = excluded.doc",
                    [snapshot]
                );
            }).catch(function (error) {
                console.log("db", error.message);
            });
            return;
        }
        const tmp = this.file + ".tmp";
        fs.mkdirSync(path.dirname(this.file), { recursive: true });
        fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2));
        fs.renameSync(tmp, this.file);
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
        if (password.length < 6) {
            throw httpError(400, "Пароль короче 6 символов");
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
    ".woff2": "font/woff2"
};

const store = new Store(DATA_FILE);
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
        if (pathname === "/api/register" && req.method === "POST") {
            const body = await readBody(req);
            const nameError = nameProblem(body.name);
            if (nameError) {
                throw httpError(400, nameError);
            }
            const email = cleanEmail(body.email);
            if (!email) {
                throw httpError(400, "Почта записана не так");
            }
            const password = String(body.password || "");
            if (password.length < 6) {
                throw httpError(400, "Пароль короче 6 символов");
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
            const body = await readBody(req);
            const user = accounts.login(body);
            const next = sessions.open(user.id);
            send(res, 200, { user: user }, { "Set-Cookie": sessionCookie(next) });
            return;
        }
        if (pathname === "/api/password/forgot" && req.method === "POST") {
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
            const body = await readBody(req);
            const password = String(body.password || "");
            if (password.length < 6) {
                throw httpError(400, "Пароль короче 6 символов");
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
            "Cache-Control": "no-cache"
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

async function main() {
    if (process.env.DATABASE_URL) {
        await store.useDatabase(process.env.DATABASE_URL);
    }
    server.listen(PORT, "0.0.0.0", function () {
        console.log("Отклик на этом компьютере: http://127.0.0.1:" + PORT);
        console.log("Отклик с телефона в той же сети: http://" + lanAddress() + ":" + PORT);
    });
}

main().catch(function (error) {
    console.log(error.message);
    process.exit(1);
});
