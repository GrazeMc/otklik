const https = require("https");

const UA = "Otklik/1.0 (knext003@gmail.com)";
const CHROME = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

function vacancyIdFromUrl(value) {
    const match = String(value || "").match(/\/vacancy\/(\d{5,})/i);
    return match ? match[1] : "";
}

function fetchText(url, headers, redirects) {
    return new Promise(function (resolve, reject) {
        if (redirects > 4) {
            reject(new Error("Слишком много переходов"));
            return;
        }
        let parsed;
        try {
            parsed = new URL(url);
        } catch (error) {
            reject(new Error("Ссылка записана не так"));
            return;
        }
        if (parsed.protocol !== "https:") {
            reject(new Error("Нужна ссылка https"));
            return;
        }
        const req = https.get(parsed, { headers: headers }, function (res) {
            if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
                res.resume();
                const next = new URL(res.headers.location, parsed).href;
                fetchText(next, headers, redirects + 1).then(resolve, reject);
                return;
            }
            const chunks = [];
            let size = 0;
            res.on("data", function (chunk) {
                size += chunk.length;
                if (size > 2500000) {
                    req.destroy();
                    reject(new Error("Страница слишком большая"));
                    return;
                }
                chunks.push(chunk);
            });
            res.on("end", function () {
                resolve({
                    status: res.statusCode,
                    body: Buffer.concat(chunks).toString("utf8"),
                    url: parsed.href
                });
            });
        });
        req.setTimeout(12000, function () {
            req.destroy();
            reject(new Error("hh.ru не ответил"));
        });
        req.on("error", function () {
            reject(new Error("Не удалось открыть hh.ru"));
        });
    });
}

function jobPosting(html) {
    const blocks = html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g) || [];
    let i;
    for (i = 0; i < blocks.length; i++) {
        const raw = blocks[i].replace(/^<script type="application\/ld\+json">/, "").replace(/<\/script>$/, "");
        let data;
        try {
            data = JSON.parse(raw);
        } catch (error) {
            continue;
        }
        const list = Array.isArray(data) ? data : [data];
        const job = list.find(function (item) {
            return item && item["@type"] === "JobPosting";
        });
        if (job) {
            return job;
        }
    }
    return null;
}

function guessFormat(job) {
    const blob = JSON.stringify({
        place: job.jobLocationType || "",
        type: job.employmentType || "",
        description: job.description || ""
    }).toLowerCase();
    if (blob.indexOf("гибрид") !== -1) {
        return "Гибрид";
    }
    if (blob.indexOf("удал") !== -1 || String(job.jobLocationType || "").toUpperCase() === "TELECOMMUTE") {
        return "Удалённо";
    }
    return "Офис";
}

function organizationName(job) {
    const org = job.hiringOrganization;
    if (!org) {
        return "";
    }
    if (typeof org === "string") {
        return org;
    }
    return org.name || "";
}

function cityName(job) {
    const place = job.jobLocation;
    const address = place && place.address;
    if (!address) {
        return "";
    }
    return address.addressLocality || address.addressRegion || "";
}

async function readVacancy(url) {
    const id = vacancyIdFromUrl(url);
    if (!id) {
        throw new Error("Нужна ссылка на вакансию hh.ru");
    }
    const page = await fetchText("https://hh.ru/vacancy/" + id, {
        "User-Agent": CHROME,
        "Accept": "text/html"
    }, 0);
    if (page.status !== 200) {
        throw new Error("hh.ru не открыл вакансию");
    }
    const job = jobPosting(page.body);
    if (!job || !job.title) {
        throw new Error("На странице нет вакансии");
    }
    return {
        hhId: id,
        company: String(organizationName(job) || "").trim().slice(0, 80),
        role: String(job.title || "").trim().slice(0, 80),
        city: String(cityName(job) || "").trim().slice(0, 40),
        format: guessFormat(job),
        direction: "",
        link: "https://hh.ru/vacancy/" + id,
        note: ""
    };
}

function apiGet(url, token) {
    return fetchText(url, {
        "User-Agent": UA,
        "HH-User-Agent": UA,
        "Accept": "application/json",
        "Authorization": "Bearer " + token
    }, 0).then(function (result) {
        let data = {};
        try {
            data = JSON.parse(result.body);
        } catch (error) {
            data = {};
        }
        return { status: result.status, data: data };
    });
}

function apiForm(url, body) {
    return new Promise(function (resolve, reject) {
        const payload = new URLSearchParams(body).toString();
        const parsed = new URL(url);
        const req = https.request({
            method: "POST",
            hostname: parsed.hostname,
            path: parsed.pathname,
            headers: {
                "User-Agent": UA,
                "HH-User-Agent": UA,
                "Accept": "application/json",
                "Content-Type": "application/x-www-form-urlencoded",
                "Content-Length": Buffer.byteLength(payload)
            }
        }, function (res) {
            const chunks = [];
            res.on("data", function (chunk) { chunks.push(chunk); });
            res.on("end", function () {
                let data = {};
                try {
                    data = JSON.parse(Buffer.concat(chunks).toString("utf8"));
                } catch (error) {
                    data = {};
                }
                resolve({ status: res.statusCode, data: data });
            });
        });
        req.setTimeout(12000, function () {
            req.destroy();
            reject(new Error("hh.ru не ответил"));
        });
        req.on("error", function () {
            reject(new Error("Не удалось открыть hh.ru"));
        });
        req.end(payload);
    });
}

function mapState(state) {
    const id = String(state && (state.id || state.name) || "").toLowerCase();
    if (id.indexOf("discard") !== -1 || id.indexOf("reject") !== -1) {
        return "reject";
    }
    if (id.indexOf("interview") !== -1 || id.indexOf("invitation") !== -1) {
        return "interview";
    }
    if (id.indexOf("offer") !== -1 || id.indexOf("hired") !== -1) {
        return "offer";
    }
    return "sent";
}

function mapSchedule(schedule) {
    const id = schedule && schedule.id;
    if (id === "remote") {
        return "Удалённо";
    }
    if (id === "flexible") {
        return "Гибрид";
    }
    return "Офис";
}

function negotiationDraft(item) {
    const vacancy = item && item.vacancy;
    if (!vacancy || !vacancy.id || !vacancy.name) {
        return null;
    }
    const created = String(item.created_at || "");
    return {
        hhId: String(vacancy.id),
        company: String(vacancy.employer && vacancy.employer.name || "Компания").slice(0, 80),
        role: String(vacancy.name).slice(0, 80),
        city: String(vacancy.area && vacancy.area.name || "").slice(0, 40),
        format: mapSchedule(vacancy.schedule),
        direction: "",
        link: vacancy.alternate_url || ("https://hh.ru/vacancy/" + vacancy.id),
        appliedAt: /^\d{4}-\d{2}-\d{2}/.test(created) ? created.slice(0, 10) : "",
        status: mapState(item.state),
        note: "С hh.ru"
    };
}

async function listNegotiations(token) {
    const rows = [];
    let page = 0;
    while (page < 5) {
        const result = await apiGet("https://api.hh.ru/negotiations?per_page=50&page=" + page, token);
        if (result.status === 401 || result.status === 403) {
            const error = new Error("hh.ru не отдал отклики");
            error.status = result.status;
            throw error;
        }
        if (result.status !== 200) {
            throw new Error("hh.ru не отдал отклики");
        }
        const items = result.data.items || [];
        items.forEach(function (item) {
            const draft = negotiationDraft(item);
            if (draft && !item.hidden) {
                rows.push(draft);
            }
        });
        const pages = Number(result.data.pages || 1);
        page += 1;
        if (page >= pages) {
            break;
        }
    }
    return rows;
}

function exchangeCode(keys, code, redirect) {
    return apiForm("https://api.hh.ru/token", {
        grant_type: "authorization_code",
        client_id: keys.clientId,
        client_secret: keys.clientSecret,
        code: code,
        redirect_uri: redirect
    });
}

function refreshToken(keys, token) {
    return apiForm("https://api.hh.ru/token", {
        grant_type: "refresh_token",
        refresh_token: token,
        client_id: keys.clientId,
        client_secret: keys.clientSecret
    });
}

module.exports = {
    vacancyIdFromUrl: vacancyIdFromUrl,
    readVacancy: readVacancy,
    listNegotiations: listNegotiations,
    exchangeCode: exchangeCode,
    refreshToken: refreshToken
};
