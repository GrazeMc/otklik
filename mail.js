const fs = require("fs");
const net = require("net");
const tls = require("tls");

class Mailer {
    constructor(file) {
        this.file = file;
    }

    read() {
        if (process.env.MAIL_HOST && process.env.MAIL_USER && process.env.MAIL_PASS) {
            return {
                host: String(process.env.MAIL_HOST).trim(),
                port: Number(process.env.MAIL_PORT) || 465,
                user: String(process.env.MAIL_USER).trim(),
                pass: String(process.env.MAIL_PASS),
                from: String(process.env.MAIL_FROM || process.env.MAIL_USER).trim()
            };
        }
        let data;
        try {
            data = JSON.parse(fs.readFileSync(this.file, "utf8"));
        } catch (error) {
            return null;
        }
        const host = String(data.host || "").trim();
        const user = String(data.user || "").trim();
        const pass = String(data.pass || "");
        const from = String(data.from || "").trim();
        const port = Number(data.port) || 587;
        if (!host || !user || !pass || !from) {
            return null;
        }
        return { host: host, port: port, user: user, pass: pass, from: from };
    }

    configured() {
        return !!this.read();
    }

    info() {
        const data = this.read();
        if (!data) {
            return { configured: false };
        }
        return {
            configured: true,
            host: data.host,
            port: data.port,
            user: data.user,
            from: data.from
        };
    }

    save(input) {
        const host = String(input.host || "").trim();
        const user = String(input.user || "").trim();
        const from = String(input.from || user).trim();
        const pass = String(input.pass || "");
        const port = Number(input.port) || 587;
        if (!/^[a-z0-9.-]+$/i.test(host) || host.length > 120) {
            throw new Error("Сервер почты записан не так");
        }
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(user) || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(from)) {
            throw new Error("Почта отправителя записана не так");
        }
        if (pass.length < 1 || pass.length > 200) {
            throw new Error("Нужен пароль ящика, с которого уходят письма");
        }
        if (port < 1 || port > 65535) {
            throw new Error("Порт записан не так");
        }
        fs.mkdirSync(require("path").dirname(this.file), { recursive: true });
        const next = { host: host, port: port, user: user, pass: pass, from: from };
        const tmp = this.file + ".tmp";
        fs.writeFileSync(tmp, JSON.stringify(next, null, 2));
        fs.renameSync(tmp, this.file);
    }

    send(to, subject, text) {
        const data = this.read();
        if (!data) {
            return Promise.reject(new Error("Почта не настроена"));
        }
        return smtpSend(data, to, subject, text);
    }
}

function sendAndRead(socket, line) {
    return new Promise(function (resolve, reject) {
        let data = "";
        const timer = setTimeout(function () {
            cleanup();
            reject(new Error("Почтовый сервер не ответил"));
        }, 20000);
        function cleanup() {
            clearTimeout(timer);
            socket.off("data", onData);
            socket.off("error", onError);
        }
        function onError(error) {
            cleanup();
            reject(error);
        }
        function onData(chunk) {
            data += chunk.toString("utf8");
            const lines = data.split(/\r?\n/).filter(function (row) { return row; });
            const last = lines[lines.length - 1] || "";
            if (last.length >= 4 && last[3] !== "-") {
                cleanup();
                resolve(Number(last.slice(0, 3)));
            }
        }
        socket.on("data", onData);
        socket.on("error", onError);
        if (line !== null) {
            socket.write(line + "\r\n");
        }
    });
}

function dotStuff(value) {
    return value.split("\r\n").map(function (line) {
        return line.startsWith(".") ? "." + line : line;
    }).join("\r\n");
}

function wrapBase64(value) {
    const raw = Buffer.from(value).toString("base64");
    const lines = [];
    for (let i = 0; i < raw.length; i += 76) {
        lines.push(raw.slice(i, i + 76));
    }
    return lines.join("\r\n");
}

function outboundPort(cfg) {
    const port = Number(cfg.port) || 465;
    const mailru = /(^|\.)mail\.ru$/i.test(String(cfg.host || ""));
    const blockedOnFreeHost = port === 25 || port === 465 || port === 587;
    if (process.env.RENDER && mailru && blockedOnFreeHost) {
        return 2525;
    }
    return port;
}

function smtpSend(cfg, to, subject, text) {
    cfg = Object.assign({}, cfg, { port: outboundPort(cfg) });
    return new Promise(function (resolve, reject) {
        const securePort = Number(cfg.port) === 465;
        const socket = securePort
            ? tls.connect({ host: cfg.host, port: cfg.port, servername: cfg.host })
            : net.connect({ host: cfg.host, port: cfg.port });
        let settled = false;
        function finish(error) {
            if (settled) {
                return;
            }
            settled = true;
            try {
                socket.end();
            } catch (endError) {
                socket.destroy();
            }
            if (error) {
                reject(error);
            } else {
                resolve();
            }
        }
        socket.setTimeout(20000, function () {
            finish(new Error("Почтовый сервер не ответил"));
        });
        socket.on("error", function (error) {
            finish(error);
        });
        const ready = securePort ? "secureConnect" : "connect";
        socket.once(ready, async function () {
            try {
                let current = socket;
                let code = await sendAndRead(current, null);
                if (code !== 220) {
                    throw new Error("Почтовый сервер отказал");
                }
                code = await sendAndRead(current, "EHLO otklik");
                if (code !== 250) {
                    throw new Error("Почтовый сервер отказал");
                }
                if (!securePort) {
                    code = await sendAndRead(current, "STARTTLS");
                    if (code !== 220) {
                        throw new Error("Почтовый сервер не включил шифрование");
                    }
                    current = tls.connect({ socket: current, servername: cfg.host });
                    await new Promise(function (ok, bad) {
                        current.once("secureConnect", ok);
                        current.once("error", bad);
                    });
                    code = await sendAndRead(current, "EHLO otklik");
                    if (code !== 250) {
                        throw new Error("Почтовый сервер отказал");
                    }
                }
                code = await sendAndRead(current, "AUTH LOGIN");
                if (code !== 334) {
                    throw new Error("Почтовый сервер не принял вход");
                }
                code = await sendAndRead(current, Buffer.from(cfg.user).toString("base64"));
                if (code !== 334) {
                    throw new Error("Почтовый сервер не принял вход");
                }
                code = await sendAndRead(current, Buffer.from(cfg.pass).toString("base64"));
                if (code !== 235) {
                    throw new Error("Почта или пароль отправителя не подошли");
                }
                code = await sendAndRead(current, "MAIL FROM:<" + cfg.from + ">");
                if (code !== 250) {
                    throw new Error("Почтовый сервер не принял отправителя");
                }
                code = await sendAndRead(current, "RCPT TO:<" + to + ">");
                if (code !== 250 && code !== 251) {
                    throw new Error("Почтовый сервер не принял получателя");
                }
                code = await sendAndRead(current, "DATA");
                if (code !== 354) {
                    throw new Error("Почтовый сервер не принял письмо");
                }
                const body = [
                    "From: =?UTF-8?B?" + Buffer.from("Отклик").toString("base64") + "?= <" + cfg.from + ">",
                    "To: " + to,
                    "Subject: =?UTF-8?B?" + Buffer.from(subject).toString("base64") + "?=",
                    "MIME-Version: 1.0",
                    "Content-Type: text/html; charset=UTF-8",
                    "Content-Transfer-Encoding: base64",
                    "",
                    wrapBase64(text)
                ].join("\r\n");
                code = await sendAndRead(current, dotStuff(body) + "\r\n.");
                if (code !== 250) {
                    throw new Error("Почтовый сервер не принял письмо");
                }
                await sendAndRead(current, "QUIT");
                finish();
            } catch (error) {
                finish(error);
            }
        });
    });
}

module.exports = { Mailer };
