var STATUSES = [
    { id: "draft", name: "Черновик" },
    { id: "sent", name: "Отправлен" },
    { id: "wait", name: "Жду ответ" },
    { id: "interview", name: "Собеседование" },
    { id: "offer", name: "Оффер" },
    { id: "reject", name: "Отказ" }
];

var FORMATS = ["Офис", "Удалённо", "Гибрид"];

function statusName(id) {
    var i;
    for (i = 0; i < STATUSES.length; i++) {
        if (STATUSES[i].id === id) {
            return STATUSES[i].name;
        }
    }
    return "Черновик";
}

function addDays(iso, days) {
    var parts = iso.split("-");
    var date = new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
    var month;
    var day;
    date.setDate(date.getDate() + days);
    month = String(date.getMonth() + 1);
    day = String(date.getDate());
    if (month.length < 2) {
        month = "0" + month;
    }
    if (day.length < 2) {
        day = "0" + day;
    }
    return date.getFullYear() + "-" + month + "-" + day;
}

function knownStatus(id) {
    var i;
    for (i = 0; i < STATUSES.length; i++) {
        if (STATUSES[i].id === id) {
            return id;
        }
    }
    return "draft";
}

class Application {
    constructor(data) {
        this.id = data && data.id ? data.id : Application.createId();
        this.apply(data || {});
    }

    static createId() {
        return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
    }

    apply(data) {
        this.company = (data.company || "").trim();
        this.role = (data.role || "").trim();
        this.direction = (data.direction || "").trim();
        this.format = FORMATS.indexOf(data.format) === -1 ? "Офис" : data.format;
        this.city = (data.city || "").trim();
        this.link = (data.link || "").trim();
        this.appliedAt = data.appliedAt || "";
        this.nextAt = data.nextAt || "";
        this.status = knownStatus(data.status);
        this.note = (data.note || "").trim();
        this.hhId = String(data.hhId || "").replace(/\D/g, "").slice(0, 12);
    }

    letter() {
        var name = this.company.trim();
        return name ? name.charAt(0).toUpperCase() : "?";
    }

    isOpen() {
        return this.status !== "offer" && this.status !== "reject" && this.status !== "draft";
    }

    needsAttention(today) {
        if (!this.nextAt || !this.isOpen()) {
            return false;
        }
        return this.nextAt < today;
    }

    isSoon(today) {
        if (!this.nextAt || !this.isOpen() || this.needsAttention(today)) {
            return false;
        }
        return this.nextAt <= addDays(today, 3);
    }

    matches(text) {
        var blob = [this.company, this.role, this.direction, this.city, this.note].join(" ").toLowerCase();
        return blob.indexOf(text) !== -1;
    }
}

class Tracker {
    constructor(items) {
        var i;
        this.items = [];
        items = items || [];
        for (i = 0; i < items.length; i++) {
            this.items.push(new Application(items[i]));
        }
    }

    add(data) {
        var item = new Application(data);
        this.items.push(item);
        return item;
    }

    update(id, data) {
        var item = this.find(id);
        if (!item) {
            return null;
        }
        item.apply(data);
        return item;
    }

    remove(id) {
        this.items = this.items.filter(function (item) {
            return item.id !== id;
        });
    }

    find(id) {
        var i;
        for (i = 0; i < this.items.length; i++) {
            if (this.items[i].id === id) {
                return this.items[i];
            }
        }
        return null;
    }

    query(status, text) {
        var q = (text || "").trim().toLowerCase();
        return this.items.filter(function (item) {
            if (status !== "all" && item.status !== status) {
                return false;
            }
            if (!q) {
                return true;
            }
            return item.matches(q);
        }).sort(function (a, b) {
            var left = a.appliedAt || "0000";
            var right = b.appliedAt || "0000";
            if (left === right) {
                return 0;
            }
            return left < right ? 1 : -1;
        });
    }

    count(status) {
        if (status === "all") {
            return this.items.length;
        }
        return this.items.filter(function (item) {
            return item.status === status;
        }).length;
    }

    due(today, text) {
        var q = (text || "").trim().toLowerCase();
        return this.items.filter(function (item) {
            if (!item.needsAttention(today)) {
                return false;
            }
            if (!q) {
                return true;
            }
            return item.matches(q);
        });
    }

    stats() {
        return {
            total: this.items.length,
            active: this.items.filter(function (item) {
                return item.status === "sent" || item.status === "wait" || item.status === "interview";
            }).length,
            interviews: this.count("interview"),
            offers: this.count("offer")
        };
    }
}
