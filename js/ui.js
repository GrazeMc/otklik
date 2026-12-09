function todayStamp() {
    const date = new Date();
    const month = String(date.getMonth() + 1).padStart(2, "0");
    const day = String(date.getDate()).padStart(2, "0");
    return date.getFullYear() + "-" + month + "-" + day;
}

function showDate(iso) {
    if (!iso) {
        return "";
    }
    const parts = iso.split("-");
    if (parts.length !== 3) {
        return iso;
    }
    return parts[2] + "." + parts[1] + "." + parts[0];
}

function safeUrl(url) {
    let value = (url || "").trim();
    if (!value || /^\s*javascript:/i.test(value)) {
        return "";
    }
    if (!/^https?:\/\//i.test(value)) {
        value = "https://" + value;
    }
    if (value.indexOf(".") === -1) {
        return "";
    }
    return value;
}

function tone(text) {
    let n = 0;
    for (let i = 0; i < text.length; i++) {
        n = (n + text.charCodeAt(i) * (i + 1)) % 6;
    }
    return n;
}

function plural(n, one, few, many) {
    const n10 = n % 10;
    const n100 = n % 100;
    if (n10 === 1 && n100 !== 11) {
        return one;
    }
    if (n10 >= 2 && n10 <= 4 && (n100 < 12 || n100 > 14)) {
        return few;
    }
    return many;
}

function el(tag, attrs, kids) {
    const node = document.createElement(tag);
    const options = attrs || {};
    const children = kids || [];
    Object.keys(options).forEach(function (key) {
        if (key === "class") {
            node.className = options[key];
        } else if (key === "text") {
            node.textContent = options[key];
        } else {
            node.setAttribute(key, options[key]);
        }
    });
    children.forEach(function (kid) {
        if (!kid) {
            return;
        }
        node.appendChild(kid);
    });
    return node;
}

function urgency(item, today) {
    if (item.needsAttention(today)) {
        return 0;
    }
    if (item.isSoon(today)) {
        return 1;
    }
    return 2;
}

function isSampleItem(item) {
    return sampleItems().some(function (sample) {
        return sample.company === item.company && sample.role === item.role && sample.note === item.note;
    });
}

function sampleItems() {
    return [
        {
            company: "Авито",
            role: "Стажёр iOS",
            direction: "мобильная разработка",
            format: "Гибрид",
            city: "Москва",
            link: "https://career.avito.com",
            appliedAt: "2026-11-12",
            nextAt: "2026-12-05",
            status: "interview",
            note: "Жду письмо со временем созвона"
        },
        {
            company: "Яндекс",
            role: "Стажёр бэкенда",
            direction: "бэкенд",
            format: "Офис",
            city: "Москва",
            link: "https://yandex.ru/jobs",
            appliedAt: "2026-11-20",
            nextAt: "2026-12-09",
            status: "sent",
            note: "Отклик ушёл через форму на сайте"
        },
        {
            company: "Т-Банк",
            role: "Стажёр-аналитик",
            direction: "аналитика",
            format: "Гибрид",
            city: "Москва",
            link: "",
            appliedAt: "2026-11-15",
            nextAt: "2026-11-28",
            status: "wait",
            note: "Обещали ответить до конца ноября"
        },
        {
            company: "Ozon",
            role: "Стажёр Go",
            direction: "бэкенд",
            format: "Офис",
            city: "Москва",
            link: "https://job.ozon.ru",
            appliedAt: "2026-10-20",
            nextAt: "",
            status: "offer",
            note: "Предложили стажировку с марта"
        },
        {
            company: "VK",
            role: "Стажёр фронтенда",
            direction: "фронтенд",
            format: "Удалённо",
            city: "",
            link: "",
            appliedAt: "2026-11-01",
            nextAt: "",
            status: "reject",
            note: "Отказали после тестового"
        },
        {
            company: "Selectel",
            role: "Стажёр системного администратора",
            direction: "инфраструктура",
            format: "Офис",
            city: "Санкт-Петербург",
            link: "",
            appliedAt: "",
            nextAt: "",
            status: "draft",
            note: "Черновик, ещё не отправлял"
        }
    ];
}

function csvCell(value) {
    const text = String(value == null ? "" : value);
    if (/[",\n\r]/.test(text)) {
        return '"' + text.replace(/"/g, '""') + '"';
    }
    return text;
}

function toCsv(items) {
    const header = ["Компания", "Должность", "Направление", "Формат", "Город", "Статус", "Дата отклика", "Следующий шаг", "Ссылка", "Заметка"];
    const lines = [header.map(csvCell).join(";")];
    items.forEach(function (item) {
        lines.push([
            item.company,
            item.role,
            item.direction,
            item.format,
            item.city,
            statusName(item.status),
            item.appliedAt,
            item.nextAt,
            item.link,
            item.note
        ].map(csvCell).join(";"));
    });
    return lines.join("\r\n");
}

class Notice {
    static show(text) {
        Notice.render(text, null, 2200);
    }

    static undo(text, onUndo) {
        Notice.render(text, onUndo, 6000);
    }

    static render(text, onUndo, wait) {
        const node = document.getElementById("notice");
        node.innerHTML = "";
        node.appendChild(document.createTextNode(text));
        if (onUndo) {
            const button = document.createElement("button");
            button.type = "button";
            button.textContent = "Вернуть";
            button.addEventListener("click", function () {
                clearTimeout(Notice.timer);
                node.classList.remove("show");
                onUndo();
            });
            node.appendChild(button);
        }
        node.hidden = false;
        node.classList.add("show");
        clearTimeout(Notice.timer);
        Notice.timer = setTimeout(function () {
            node.classList.remove("show");
        }, wait);
    }
}

class AuthScreen {
    constructor(api, onReady) {
        this.api = api;
        this.onReady = onReady;
        this.mode = "login";
        this.resetToken = "";
        this.captchaId = "";
        this.form = document.getElementById("auth-form");
        this.error = document.getElementById("auth-error");
        this.submitButton = document.getElementById("auth-submit");
        this.bind();
    }

    bind() {
        const screen = this;
        this.form.addEventListener("submit", function (event) {
            event.preventDefault();
            screen.submit();
        });
        document.getElementById("switch-auth").addEventListener("click", function () {
            screen.setMode(screen.mode === "login" ? "register" : "login");
        });
        document.getElementById("forgot").addEventListener("click", function () {
            screen.setMode("forgot");
        });
        document.getElementById("toggle-pw").addEventListener("click", function () {
            const input = document.getElementById("password");
            const show = input.type === "password";
            input.type = show ? "text" : "password";
            this.setAttribute("aria-pressed", show ? "true" : "false");
            this.setAttribute("aria-label", show ? "Скрыть пароль" : "Показать пароль");
        });
        ["name", "email", "password", "password2", "code", "captcha"].forEach(function (id) {
            document.getElementById(id).addEventListener("input", function () {
                this.classList.remove("invalid");
            });
        });
        document.getElementById("captcha-refresh").addEventListener("click", function () {
            screen.loadCaptcha();
        });
    }

    show(mode) {
        document.getElementById("auth").hidden = false;
        document.getElementById("app").hidden = true;
        document.body.classList.remove("booting", "mode-app");
        document.body.classList.add("mode-auth");
        this.setMode(mode || "login");
    }

    buttonLabel() {
        if (this.mode === "register") {
            return "Создать аккаунт";
        }
        if (this.mode === "forgot") {
            return "Прислать ссылку";
        }
        if (this.mode === "reset") {
            return "Сохранить пароль";
        }
        if (this.mode === "confirm") {
            return "Секунду…";
        }
        return "Войти";
    }

    setMode(mode) {
        this.mode = mode;
        const register = mode === "register";
        const forgot = mode === "forgot";
        const reset = mode === "reset";
        const confirm = mode === "confirm";
        document.getElementById("name-wrap").hidden = !register;
        document.getElementById("email-wrap").hidden = reset || confirm;
        document.getElementById("code-wrap").hidden = true;
        document.getElementById("password-wrap").hidden = forgot || confirm;
        document.getElementById("password2-wrap").hidden = !(register || reset);
        document.getElementById("captcha-wrap").hidden = !register;
        if (register) {
            this.loadCaptcha();
        }
        document.getElementById("forgot-row").hidden = mode !== "login";
        this.submitButton.hidden = confirm;
        document.getElementById("switch-auth").parentElement.hidden = confirm;
        const titles = {
            login: ["Вход", "Почта и пароль, которые указывал при регистрации."],
            register: ["Регистрация", "Имя пользователя не должно повторяться. На почту придёт ссылка, без неё войти не получится."],
            forgot: ["Сброс пароля", "На почту придёт ссылка. Открой её и задай новый пароль."],
            reset: ["Новый пароль", "Придумай пароль и повтори его."],
            confirm: ["Подтверждение почты", "Проверяю ссылку из письма."]
        };
        document.getElementById("auth-title").textContent = titles[mode][0];
        document.getElementById("auth-lead").textContent = titles[mode][1];
        this.submitButton.textContent = this.buttonLabel();
        document.getElementById("switch-label").textContent = register ? "Уже есть аккаунт?" : (mode === "login" ? "Нет аккаунта?" : "Вспомнил пароль?");
        document.getElementById("switch-auth").textContent = register ? "Войти" : (mode === "login" ? "Регистрация" : "Войти");
        document.getElementById("password").setAttribute("autocomplete", register || reset ? "new-password" : "current-password");
        document.getElementById("password").placeholder = register || reset ? "Не короче 8 символов" : "";
        this.error.hidden = true;
        this.error.classList.remove("ok");
        this.clearInvalid();
    }

    clearInvalid() {
        ["name", "email", "password", "password2", "code", "captcha"].forEach(function (id) {
            document.getElementById(id).classList.remove("invalid");
        });
    }

    fail(message, field) {
        this.error.classList.remove("ok");
        this.error.hidden = false;
        this.error.textContent = message;
        if (field) {
            document.getElementById(field).classList.add("invalid");
        }
    }

    note(message) {
        this.error.classList.add("ok");
        this.error.hidden = false;
        this.error.textContent = message;
    }

    async submit() {
        const mode = this.mode;
        const name = document.getElementById("name").value.trim();
        const email = document.getElementById("email").value.trim();
        const password = document.getElementById("password").value;
        const again = document.getElementById("password2").value;
        const code = document.getElementById("code").value.trim();
        this.clearInvalid();
        this.error.hidden = true;
        this.error.classList.remove("ok");
        if (mode !== "reset" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
            this.fail("Почта записана не так", "email");
            return;
        }
        if (mode === "register" && !/^[\p{L}\p{N}](?:[\p{L}\p{N} .'_-]*[\p{L}\p{N}])?$/u.test(name)) {
            this.fail(name.length < 2 ? "Напиши имя" : "Имя записано не так", "name");
            return;
        }
        if (mode !== "forgot" && password.length < 8) {
            this.fail("Пароль короче 8 символов", "password");
            return;
        }
        if (mode === "register" && document.getElementById("captcha").value.trim().length < 5) {
            this.fail("Впиши символы с картинки", "captcha");
            return;
        }
        if ((mode === "register" || mode === "reset") && password !== again) {
            this.fail("Пароли не совпадают", "password2");
            return;
        }
        if (mode === "reset" && !this.resetToken) {
            this.fail("Ссылка устарела. Запроси новую.");
            return;
        }
        this.submitButton.disabled = true;
        this.submitButton.textContent = "Секунду…";
        try {
            if (mode === "forgot") {
                await this.api.forgot({ email: email });
                this.note("Письмо от Отклика отправлено. Открой его и нажми «Задать новый пароль».");
                return;
            }
            if (mode === "reset") {
                await this.api.resetPassword({ token: this.resetToken, password: password });
                this.resetToken = "";
                history.replaceState(null, "", "/");
                this.form.reset();
                document.getElementById("password").type = "password";
                this.setMode("login");
                this.note("Пароль обновлён, можно входить.");
                return;
            }
            if (mode === "register") {
                await this.api.register({
                    name: name,
                    email: email,
                    password: password,
                    captchaId: this.captchaId,
                    captcha: document.getElementById("captcha").value
                });
                this.form.reset();
                document.getElementById("password").type = "password";
                this.setMode("login");
                this.note("Письмо отправлено. Открой его и нажми «Подтвердить почту», потом входи.");
                return;
            }
            const user = await this.api.login({ email: email, password: password });
            this.form.reset();
            document.getElementById("password").type = "password";
            await this.onReady(user);
        } catch (error) {
            const message = error.message || "Не вышло";
            const field = /картинк/i.test(message) ? "captcha" : (/имя/i.test(message) ? "name" : (/почт/i.test(message) ? "email" : ""));
            if (mode === "register") {
                this.loadCaptcha();
            }
            this.fail(message, field);
        } finally {
            this.submitButton.disabled = false;
            this.submitButton.textContent = this.buttonLabel();
        }
    }

    async loadCaptcha() {
        const box = document.getElementById("captcha-image");
        const input = document.getElementById("captcha");
        input.value = "";
        try {
            const data = await this.api.captcha();
            this.captchaId = data.id;
            box.innerHTML = data.svg;
        } catch (error) {
            this.captchaId = "";
            box.textContent = "Не вышло загрузить картинку";
        }
    }

    async finishConfirm(token) {
        try {
            await this.api.confirmEmail({ token: token });
            history.replaceState(null, "", "/");
            this.setMode("login");
            this.note("Почта подтверждена. Теперь можно войти.");
        } catch (error) {
            history.replaceState(null, "", "/");
            this.setMode("login");
            this.fail(error.message || "Ссылка устарела. Зарегистрируйся ещё раз.");
        }
    }
}

class TrackerView {
    constructor(api, onLogout) {
        this.api = api;
        this.onLogout = onLogout;
        this.tracker = new Tracker([]);
        this.preview = false;
        this.previewTracker = new Tracker([]);
        this.setupMode = "";
        this.user = null;
        this.status = "all";
        this.search = "";
        this.editingId = null;
        this.today = todayStamp();
        this.busy = false;
        this.form = document.getElementById("form");
        this.modal = document.getElementById("modal");
        this.error = document.getElementById("error");
        this.fillSelects();
        this.bind();
    }

    fillSelects() {
        const format = document.getElementById("format");
        const status = document.getElementById("status");
        FORMATS.forEach(function (name) {
            format.appendChild(el("option", { value: name, text: name }));
        });
        STATUSES.forEach(function (item) {
            status.appendChild(el("option", { value: item.id, text: item.name }));
        });
    }

    bind() {
        const view = this;
        document.getElementById("add").addEventListener("click", function () {
            if (view.preview) {
                view.hidePreview();
            }
            view.open(null);
        });
        document.getElementById("hh-fill").addEventListener("click", function () {
            view.pullHh();
        });
        document.getElementById("hh-sync").addEventListener("click", function () {
            view.syncHh();
        });
        document.getElementById("setup-close").addEventListener("click", function () {
            view.closeSetup();
        });
        document.getElementById("setup-cancel").addEventListener("click", function () {
            view.closeSetup();
        });
        document.getElementById("setup-form").addEventListener("submit", function (event) {
            event.preventDefault();
            view.saveSetup();
        });
        document.getElementById("setup").addEventListener("click", function (event) {
            if (event.target === document.getElementById("setup")) {
                view.closeSetup();
            }
        });
        document.getElementById("close").addEventListener("click", function () {
            view.close();
        });
        document.getElementById("cancel").addEventListener("click", function () {
            view.close();
        });
        document.getElementById("delete").addEventListener("click", function () {
            if (view.editingId) {
                view.remove(this, view.editingId);
            }
        });
        document.getElementById("download").addEventListener("click", function () {
            view.download("csv");
        });
        document.getElementById("download-json").addEventListener("click", function () {
            view.download("json");
        });
        document.getElementById("logout").addEventListener("click", function () {
            view.logout();
        });
        document.getElementById("search").addEventListener("input", function (event) {
            view.search = event.target.value;
            view.render();
        });
        document.getElementById("clear-search").addEventListener("click", function () {
            view.search = "";
            const field = document.getElementById("search");
            field.value = "";
            field.focus();
            view.render();
        });
        document.getElementById("filters").addEventListener("click", function (event) {
            const button = event.target.closest("button");
            if (!button) {
                return;
            }
            view.status = button.getAttribute("data-status");
            try {
                localStorage.setItem("otklik-status", view.status);
            } catch (error) {}
            view.render();
        });
        document.getElementById("board").addEventListener("click", function (event) {
            view.onBoardClick(event);
        });
        this.form.addEventListener("submit", function (event) {
            event.preventDefault();
            view.save();
        });
        this.modal.addEventListener("click", function (event) {
            if (event.target === view.modal) {
                view.close();
            }
        });
        document.addEventListener("keydown", function (event) {
            if (event.key === "Escape") {
                if (view.modal.classList.contains("open")) {
                    view.close();
                }
                if (document.getElementById("setup").classList.contains("open")) {
                    view.closeSetup();
                }
                return;
            }
            const typing = event.target && /^(input|textarea|select)$/i.test(event.target.tagName);
            if (!typing && (event.key === "n" || event.key === "т") && !event.ctrlKey && !event.metaKey && !event.altKey) {
                if (!document.body.classList.contains("mode-app") || view.modal.classList.contains("open")) {
                    return;
                }
                event.preventDefault();
                view.open(null);
            }
        });
        const theme = document.getElementById("theme");
        theme.checked = document.documentElement.classList.contains("theme-dark");
        theme.addEventListener("change", function () {
            const dark = theme.checked;
            document.documentElement.classList.toggle("theme-dark", dark);
            try {
                localStorage.setItem("otklik-theme", dark ? "dark" : "light");
            } catch (error) {}
            const meta = document.querySelector('meta[name="theme-color"]');
            if (meta) {
                meta.content = dark ? "#10141c" : "#f4f6f9";
            }
        });
        const alerts = document.getElementById("alerts");
        alerts.addEventListener("change", function () {
            view.setAlerts(alerts.checked);
        });
    }

    async openSession(user) {
        this.user = user;
        document.getElementById("me-name").textContent = user.name;
        document.getElementById("me-email").textContent = user.email;
        const letter = document.getElementById("me-letter");
        letter.textContent = user.name.trim().charAt(0).toUpperCase();
        letter.className = "avatar sm tone-" + tone(user.name);
        const items = await this.api.list();
        this.tracker = new Tracker(items);
        let savedStatus = "";
        try {
            savedStatus = localStorage.getItem("otklik-status") || "";
        } catch (error) {
            savedStatus = "";
        }
        const known = savedStatus === "all" || savedStatus === "today" || STATUSES.some(function (item) {
            return item.id === savedStatus;
        });
        this.status = known ? savedStatus : "all";
        const alerts = document.getElementById("alerts");
        alerts.checked = this.alertsOn();
        this.notifyDue();
        this.search = "";
        document.getElementById("search").value = "";
        this.render();
    }

    async logout() {
        try {
            await this.api.logout();
        } catch (error) {
            Notice.show(error.message);
            return;
        }
        this.close();
        this.tracker = new Tracker([]);
        this.user = null;
        this.onLogout();
    }

    source() {
        return this.preview ? this.previewTracker : this.tracker;
    }

    readForm() {
        return {
            company: document.getElementById("company").value,
            role: document.getElementById("role").value,
            direction: document.getElementById("direction").value,
            format: document.getElementById("format").value,
            city: document.getElementById("city").value,
            link: document.getElementById("link").value,
            appliedAt: document.getElementById("appliedAt").value,
            nextAt: document.getElementById("nextAt").value,
            status: document.getElementById("status").value,
            note: document.getElementById("note").value,
            hhId: document.getElementById("hh-id").value
        };
    }

    writeForm(item) {
        document.getElementById("company").value = item ? item.company : "";
        document.getElementById("role").value = item ? item.role : "";
        document.getElementById("direction").value = item ? item.direction : "";
        document.getElementById("format").value = item ? item.format : "Офис";
        document.getElementById("city").value = item ? item.city : "";
        document.getElementById("link").value = item ? item.link : "";
        document.getElementById("appliedAt").value = item && item.appliedAt ? item.appliedAt : (item ? "" : this.today);
        document.getElementById("nextAt").value = item ? item.nextAt : "";
        document.getElementById("status").value = item ? item.status : "sent";
        document.getElementById("note").value = item ? item.note : "";
        document.getElementById("hh-id").value = item && item.hhId ? item.hhId : "";
    }

    open(id) {
        const item = id ? this.source().find(id) : null;
        const del = document.getElementById("delete");
        const note = document.getElementById("form-note");
        this.editingId = id;
        document.getElementById("form-title").textContent = id ? "Править отклик" : "Новый отклик";
        this.writeForm(item);
        this.error.hidden = true;
        del.hidden = this.preview || !id;
        document.getElementById("save").hidden = this.preview;
        document.getElementById("hh-fill").hidden = this.preview;
        note.hidden = !this.preview;
        note.textContent = this.preview ? "Это пример. «Назад» вернёт твой список, ничего не сохранится." : "";
        del.textContent = "Удалить";
        del.removeAttribute("data-armed");
        this.modal.classList.add("open");
        document.getElementById("company").focus();
    }

    copy(id) {
        const item = this.source().find(id);
        if (!item) {
            return;
        }
        this.open(null);
        this.writeForm({
            company: item.company,
            role: "",
            direction: item.direction,
            format: item.format,
            city: item.city,
            link: "",
            appliedAt: this.today,
            nextAt: "",
            status: "draft",
            note: "",
            hhId: ""
        });
        document.getElementById("form-title").textContent = "Ещё одна в " + (item.company || "эту компанию");
        document.getElementById("role").focus();
    }

    close() {
        this.modal.classList.remove("open");
        this.editingId = null;
    }

    async save() {
        if (this.preview) {
            return;
        }
        const data = this.readForm();
        const button = document.getElementById("save");
        if (!data.company.trim() || !data.role.trim()) {
            this.error.hidden = false;
            this.error.textContent = "Нужны компания и должность";
            return;
        }
        if (data.appliedAt && data.nextAt && data.nextAt < data.appliedAt) {
            this.error.hidden = false;
            this.error.textContent = "Следующий шаг не может быть раньше даты отклика";
            return;
        }
        button.disabled = true;
        try {
            if (this.editingId) {
                const saved = await this.api.update(this.editingId, data);
                this.tracker.update(this.editingId, saved);
            } else {
                const saved = await this.api.create(data);
                this.tracker.add(saved);
            }
        } catch (error) {
            this.error.hidden = false;
            this.error.textContent = error.message || "Не удалось сохранить";
            button.disabled = false;
            return;
        }
        button.disabled = false;
        this.close();
        this.render();
        Notice.show("Сохранено");
    }

    download(kind) {
        if (this.preview) {
            Notice.show("Это пример. Нажми «Назад», если хочешь свой список.");
            return;
        }
        const rows = this.tracker.items;
        let blob;
        let name;
        if (kind === "csv") {
            blob = new Blob(["\uFEFF" + toCsv(rows)], { type: "text/csv;charset=utf-8" });
            name = "otklik.csv";
        } else {
            blob = new Blob([JSON.stringify(rows, null, 2)], { type: "application/json" });
            name = "otklik.json";
        }
        const link = document.createElement("a");
        link.href = URL.createObjectURL(blob);
        link.download = name;
        document.body.appendChild(link);
        link.click();
        link.remove();
        URL.revokeObjectURL(link.href);
    }

    onBoardClick(event) {
        const armed = document.querySelector("#board [data-armed='1']");
        const hit = event.target.closest("[data-act='del']");
        if (armed && armed !== hit) {
            armed.removeAttribute("data-armed");
            armed.textContent = "Удалить";
        }
        if (event.target.closest("#preview-back")) {
            this.hidePreview();
            return;
        }
        if (event.target.closest("#preview-clear")) {
            this.clearExamples();
            return;
        }
        if (event.target.closest("#empty-sample")) {
            this.showPreview();
            return;
        }
        if (event.target.closest("#empty-add")) {
            this.open(null);
            return;
        }
        const button = event.target.closest("button");
        let card = event.target.closest(".card");
        if (button && card) {
            const id = card.getAttribute("data-id");
            if (this.preview && button.getAttribute("data-act") === "del") {
                Notice.show("Это пример. Нажми «Назад», список не изменится.");
                return;
            }
            if (button.getAttribute("data-act") === "edit") {
                this.open(id);
            }
            if (button.getAttribute("data-act") === "copy") {
                this.copy(id);
            }
            if (button.getAttribute("data-act") === "del") {
                this.remove(button, id);
            }
            return;
        }
        if (event.target.closest("a")) {
            return;
        }
        if (card) {
            this.open(card.getAttribute("data-id"));
        }
    }

    async remove(button, id) {
        const current = this.tracker.find(id);
        if (!current || this.preview) {
            Notice.show("Это пример. Нажми «Назад», список не изменится.");
            return;
        }
        const snapshot = {
            company: current.company,
            role: current.role,
            direction: current.direction,
            format: current.format,
            city: current.city,
            link: current.link,
            appliedAt: current.appliedAt,
            nextAt: current.nextAt,
            status: current.status,
            note: current.note,
            hhId: current.hhId
        };
        try {
            await this.api.remove(id);
        } catch (error) {
            Notice.show(error.message);
            return;
        }
        this.tracker.remove(id);
        if (this.editingId === id) {
            this.close();
        }
        this.render();
        const view = this;
        Notice.undo("Удалено", async function () {
            try {
                const saved = await view.api.create(snapshot);
                view.tracker.add(saved);
                view.render();
                Notice.show("Вернул");
            } catch (error) {
                Notice.show(error.message || "Не удалось вернуть");
            }
        });
    }

    showPreview() {
        const rows = sampleItems().map(function (row, index) {
            return Object.assign({ id: "preview" + index }, row);
        });
        this.preview = true;
        this.previewTracker = new Tracker(rows);
        this.status = "all";
        this.search = "";
        document.getElementById("search").value = "";
        this.close();
        this.reveal = true;
        this.render();
        this.reveal = false;
    }

    hidePreview() {
        this.preview = false;
        this.search = "";
        this.status = "all";
        document.getElementById("search").value = "";
        this.close();
        this.reveal = true;
        this.render();
        this.reveal = false;
    }

    async clearExamples() {
        if (this.busy) {
            return;
        }
        this.busy = true;
        const doomed = this.tracker.items.filter(isSampleItem);
        try {
            for (let i = 0; i < doomed.length; i++) {
                await this.api.remove(doomed[i].id);
                this.tracker.remove(doomed[i].id);
            }
            this.preview = false;
            this.close();
            this.render();
            Notice.show("Пример убран");
        } catch (error) {
            Notice.show(error.message);
            this.render();
        }
        this.busy = false;
    }

    async pullHh() {
        const button = document.getElementById("hh-fill");
        button.disabled = true;
        try {
            const item = await this.api.hhImport(document.getElementById("link").value);
            document.getElementById("company").value = item.company || "";
            document.getElementById("role").value = item.role || "";
            document.getElementById("city").value = item.city || "";
            document.getElementById("format").value = item.format || "Офис";
            document.getElementById("link").value = item.link || "";
            document.getElementById("hh-id").value = item.hhId || "";
            if (!this.editingId) {
                document.getElementById("status").value = "sent";
                if (!document.getElementById("appliedAt").value) {
                    document.getElementById("appliedAt").value = this.today;
                }
            }
            Notice.show("Подтянул с hh.ru");
        } catch (error) {
            this.error.hidden = false;
            this.error.textContent = error.message || "Не вышло";
        }
        button.disabled = false;
    }

    async syncHh() {
        if (this.busy) {
            return;
        }
        this.busy = true;
        try {
            const status = await this.api.hhStatus();
            if (!status.configured) {
                this.openSetup(status.redirect);
                this.busy = false;
                return;
            }
            if (!status.connected) {
                window.location.href = "/api/hh/connect";
                return;
            }
            const result = await this.api.hhSync();
            this.tracker = new Tracker(await this.api.list());
            this.render();
            Notice.show(result.added ? "Добавил " + result.added + " с hh.ru" : "Новых откликов на hh нет");
        } catch (error) {
            Notice.show(error.message || "Не вышло");
        }
        this.busy = false;
    }

    openSetup(redirect) {
        this.setupMode = "hh";
        document.getElementById("setup-title").textContent = "hh.ru";
        document.getElementById("setup-error").hidden = true;
        const lead = document.getElementById("setup-lead");
        if (lead && redirect) {
            lead.textContent = "В заявке hh.ru в поле Redirect URI впиши " + redirect + ", сохрани заявку и укажи здесь Client ID и секрет.";
        }
        document.getElementById("setup").classList.add("open");
    }

    closeSetup() {
        document.getElementById("setup").classList.remove("open");
        this.setupMode = "";
    }

    async saveSetup() {
        const error = document.getElementById("setup-error");
        error.hidden = true;
        try {
            await this.api.saveHhKeys({
                clientId: document.getElementById("hh-client").value,
                clientSecret: document.getElementById("hh-secret").value
            });
            document.getElementById("hh-secret").value = "";
            Notice.show("Ключи сохранены");
            this.closeSetup();
            window.location.href = "/api/hh/connect";
            return;
        } catch (err) {
            error.hidden = false;
            error.textContent = err.message || "Не вышло";
        }
    }

    alertsOn() {
        try {
            return localStorage.getItem("otklik-alerts") === "on" && "Notification" in window && Notification.permission === "granted";
        } catch (error) {
            return false;
        }
    }

    async setAlerts(want) {
        const box = document.getElementById("alerts");
        if (!want) {
            try {
                localStorage.setItem("otklik-alerts", "off");
            } catch (error) {}
            return;
        }
        if (!("Notification" in window)) {
            box.checked = false;
            Notice.show("Этот браузер не показывает уведомления");
            return;
        }
        let permission = Notification.permission;
        if (permission === "default") {
            permission = await Notification.requestPermission();
        }
        if (permission !== "granted") {
            box.checked = false;
            try {
                localStorage.setItem("otklik-alerts", "off");
            } catch (error) {}
            Notice.show("Разреши уведомления в настройках браузера");
            return;
        }
        try {
            localStorage.setItem("otklik-alerts", "on");
            localStorage.removeItem("otklik-alert-stamp");
        } catch (error) {}
        this.notifyDue();
    }

    notifyDue() {
        if (this.preview || !this.alertsOn()) {
            return;
        }
        const due = this.tracker.due(this.today, "");
        if (!due.length) {
            return;
        }
        const stamp = this.today + ":" + due.length;
        try {
            if (localStorage.getItem("otklik-alert-stamp") === stamp) {
                return;
            }
            localStorage.setItem("otklik-alert-stamp", stamp);
        } catch (error) {
            return;
        }
        const names = due.slice(0, 3).map(function (item) {
            return item.company;
        }).filter(Boolean).join(", ");
        const note = new Notification(due.length === 1 ? "Пора написать" : "Пора написать: " + due.length, {
            body: names || "Есть отклики со сроком",
            lang: "ru"
        });
        const view = this;
        note.onclick = function () {
            window.focus();
            view.status = "today";
            try {
                localStorage.setItem("otklik-status", "today");
            } catch (error) {}
            view.render();
            note.close();
        };
    }

    stamp(node) {
        if (!this.reveal || !node) {
            return node;
        }
        node.classList.add("rise");
        node.style.animationDelay = Math.min(this.riseAt, 16) * 45 + "ms";
        this.riseAt += 1;
        return node;
    }

    render() {
        if (this.reveal) {
            this.riseAt = 0;
        }
        this.renderFilters();
        this.renderHead();
        document.getElementById("clear-search").hidden = this.search.trim() === "";
        this.renderBoard();
        this.notifyDue();
    }

    renderHead() {
        const numbers = this.source().stats();
        const late = this.source().items.filter((item) => item.needsAttention(this.today)).length;
        let title = this.preview ? "Пример" : "Отклики";
        if (!this.preview && this.status === "today") {
            title = "Сегодня";
        } else if (!this.preview && this.status !== "all") {
            title = statusName(this.status);
        }
        document.getElementById("view-title").textContent = title;
        if (!numbers.total) {
            document.getElementById("summary").textContent = "";
            return;
        }
        const summary = document.getElementById("summary");
        const parts = [
            numbers.total + " " + plural(numbers.total, "отклик", "отклика", "откликов"),
            numbers.active + " в работе"
        ];
        if (numbers.interviews) {
            parts.push(numbers.interviews + " " + plural(numbers.interviews, "собеседование", "собеседования", "собеседований"));
        }
        if (numbers.offers) {
            parts.push(numbers.offers + " " + plural(numbers.offers, "оффер", "оффера", "офферов"));
        }
        if (late) {
            parts.unshift(late + " " + plural(late, "пора напомнить", "ждут напоминания", "ждут напоминания"));
        }
        summary.textContent = parts.join(" · ");
        summary.classList.toggle("hot", late > 0);
    }

    renderFilters() {
        const box = document.getElementById("filters");
        const view = this;
        const buttons = [{ id: "today", name: "Сегодня" }, { id: "all", name: "Все" }].concat(STATUSES);
        if (box.childElementCount !== buttons.length) {
            box.innerHTML = "";
            buttons.forEach(function (item) {
                box.appendChild(el("button", {
                    type: "button",
                    class: "filter",
                    "data-status": item.id
                }, [
                    el("span", { text: item.name }),
                    el("b", { text: "0" })
                ]));
            });
        }
        Array.prototype.forEach.call(box.children, function (button, index) {
            const item = buttons[index];
            const count = item.id === "today"
                ? view.source().due(view.today, "").length
                : view.source().count(item.id);
            button.className = item.id === view.status ? "filter active" : "filter";
            if (item.id === "today" && count > 0) {
                button.classList.add("due");
            }
            button.querySelector("b").textContent = String(count);
            view.stamp(button);
        });
    }

    renderBoard() {
        const box = document.getElementById("board");
        const today = this.today;
        const view = this;
        const source = this.source();
        box.innerHTML = "";
        if (this.status === "today") {
            if (this.preview) {
                box.appendChild(view.stamp(el("div", { class: "preview-bar" }, [
                    el("p", { text: "Это пример. В твой список ничего не записалось." }),
                    el("button", { type: "button", class: "quiet", id: "preview-back", text: "Назад" })
                ])));
            }
            const due = source.due(today, this.search);
            if (!due.length) {
                box.appendChild(view.stamp(el("div", { class: "empty" }, [
                    el("strong", { text: "Сегодня напоминать не о чем" }),
                    el("p", { text: "Когда у отклика пройдёт день следующего шага, он появится здесь." })
                ])));
                return;
            }
            const cards = el("div", { class: "group-cards" });
            due.forEach(function (item) {
                cards.appendChild(view.card(item));
            });
            box.appendChild(el("section", { class: "group" }, [
                el("header", { class: "group-head" }, [
                    el("i", { class: "dot", "data-status": "wait" }),
                    el("h2", { text: "Пора написать" }),
                    el("b", { text: String(due.length) })
                ]),
                cards
            ]));
            return;
        }
        const groups = this.status === "all" ? STATUSES : STATUSES.filter(function (item) {
            return item.id === view.status;
        });
        let any = false;
        if (this.preview) {
            box.appendChild(view.stamp(el("div", { class: "preview-bar" }, [
                el("p", { text: "Это пример. В твой список ничего не записалось." }),
                el("button", { type: "button", class: "quiet", id: "preview-back", text: "Назад" })
            ])));
        } else if (this.tracker.items.some(isSampleItem)) {
            const onlyExample = this.tracker.items.every(isSampleItem);
            box.appendChild(view.stamp(el("div", { class: "preview-bar" }, [
                el("p", { text: onlyExample ? "Это записанный пример. Назад вернёт пустой список." : "В списке есть пример. Его можно убрать, свои отклики останутся." }),
                el("button", { type: "button", class: "quiet", id: "preview-clear", text: onlyExample ? "Назад" : "Убрать пример" })
            ])));
        }
        if (!source.items.length && !this.search.trim()) {
            box.appendChild(this.emptyState(false));
            return;
        }
        groups.forEach(function (group) {
            const items = source.query(group.id, view.search).sort(function (a, b) {
                return urgency(a, today) - urgency(b, today);
            });
            if (!items.length && view.status === "all") {
                return;
            }
            any = true;
            const cards = el("div", { class: "group-cards" });
            items.forEach(function (item) {
                cards.appendChild(view.card(item));
            });
            const section = el("section", { class: "group" }, [
                el("header", { class: "group-head" }, [
                    el("i", { class: "dot", "data-status": group.id }),
                    el("h2", { text: group.name }),
                    el("b", { text: String(items.length) })
                ]),
                cards
            ]);
            if (!items.length) {
                section.appendChild(el("p", { class: "group-empty", text: "Здесь пусто" }));
            }
            box.appendChild(section);
        });
        if (!any) {
            box.appendChild(this.emptyState(true));
        }
    }

    emptyState(filtered) {
        if (filtered) {
            return this.stamp(el("div", { class: "empty" }, [
                el("strong", { text: "Ничего не нашлось" }),
                el("p", { text: "Сбрось поиск или выбери другой статус." })
            ]));
        }
        const who = this.user && this.user.name ? String(this.user.name).split(" ")[0] : "";
        return this.stamp(el("div", { class: "empty" }, [
            el("strong", { text: who ? who + ", список ещё пустой" : "Список ещё пустой" }),
            el("p", { text: "Запиши, куда отправил отклик и когда написать снова. Если день пройдёт, карточка подсветится сама." }),
            el("div", { class: "empty-actions" }, [
                el("button", { type: "button", class: "primary", id: "empty-add", text: "Новый отклик" }),
                el("button", { type: "button", class: "quiet", id: "empty-sample", text: "Показать пример" })
            ])
        ]));
    }

    card(item) {
        const meta = [];
        const url = safeUrl(item.link);
        const attention = item.needsAttention(this.today);
        const soon = item.isSoon(this.today);
        let cardClass = "card";
        if (attention) {
            cardClass += " late";
        } else if (soon) {
            cardClass += " soon";
        }
        if (item.direction) {
            meta.push(item.direction);
        }
        if (item.city) {
            meta.push(item.city);
        }
        meta.push(item.format);
        return this.stamp(el("article", { class: cardClass, "data-id": item.id, "data-status": item.status }, [
            el("div", { class: "avatar tone-" + tone(item.company || "?"), text: item.letter() }),
            el("div", { class: "card-main" }, [
                el("div", { class: "card-title" }, [
                    el("strong", { text: item.company || "Без компании" }),
                    attention ? el("em", { class: "flag late", text: "пора напомнить" }) : null,
                    soon ? el("em", { class: "flag soon", text: "скоро" }) : null
                ]),
                el("p", { class: "role", text: item.role || "Должность не указана" }),
                el("p", { class: "meta", text: meta.join(" · ") }),
                item.note ? el("p", { class: "note", text: item.note }) : null,
                url ? el("a", { href: url, target: "_blank", rel: "noopener", text: "Вакансия" }) : null
            ]),
            el("div", { class: "card-side" }, [
                el("span", { class: "pill", "data-status": item.status, text: statusName(item.status) }),
                el("p", { class: "dates", text: item.appliedAt ? "отклик " + showDate(item.appliedAt) : "ещё не отправлен" }),
                item.nextAt ? el("p", { class: "dates", text: "шаг " + showDate(item.nextAt) }) : null,
                el("div", { class: "card-actions" }, [
                    el("button", { type: "button", "data-act": "edit", text: "Править" }),
                    el("button", { type: "button", "data-act": "copy", text: "Ещё одна" }),
                    el("button", { type: "button", "data-act": "del", class: "danger", text: "Удалить" })
                ])
            ])
        ]));
    }
}

class OtklikApp {
    constructor() {
        this.api = new ApiClient();
        this.auth = new AuthScreen(this.api, (user) => this.enter(user));
        this.desk = new TrackerView(this.api, () => this.leave());
        this.start();
    }

    async start() {
        const params = new URLSearchParams(window.location.search);
        const resetToken = params.get("reset");
        if (resetToken) {
            this.auth.resetToken = resetToken;
            this.auth.show("reset");
            return;
        }
        const confirmToken = params.get("confirm");
        if (confirmToken) {
            this.auth.show("confirm");
            this.auth.finishConfirm(confirmToken);
            return;
        }
        const flag = params.get("hh");
        try {
            const user = await this.api.me();
            await this.enter(user);
            if (flag) {
                history.replaceState(null, "", "/");
                if (flag === "connected") {
                    await this.desk.syncHh();
                } else {
                    Notice.show("hh.ru не подключил");
                }
            }
        } catch (error) {
            this.auth.show("login");
            if (!error.status) {
                this.auth.fail("Не удалось подключиться. Обнови страницу.");
            }
        }
    }

    async enter(user) {
        document.getElementById("auth").hidden = true;
        document.getElementById("app").hidden = false;
        document.body.classList.remove("booting", "mode-auth");
        document.body.classList.add("mode-app");
        await this.desk.openSession(user);
    }

    leave() {
        document.getElementById("password").value = "";
        this.auth.show("login");
    }
}

new OtklikApp();
