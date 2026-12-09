class ApiError extends Error {
    constructor(message, status) {
        super(message);
        this.status = status || 0;
    }
}

class ApiClient {
    async request(path, options) {
        const settings = options || {};
        let response;
        try {
            response = await fetch(path, {
                method: settings.method || "GET",
                headers: settings.body ? { "Content-Type": "application/json" } : {},
                body: settings.body ? JSON.stringify(settings.body) : undefined,
                credentials: "same-origin"
            });
        } catch (error) {
            throw new ApiError("Нет связи с сервером", 0);
        }
        let data = {};
        try {
            data = await response.json();
        } catch (error) {
            data = {};
        }
        if (!response.ok) {
            throw new ApiError(data.error || "Не вышло", response.status);
        }
        return data;
    }

    async me() {
        const data = await this.request("/api/me");
        return data.user;
    }

    captcha() {
        return this.request("/api/captcha");
    }

    register(body) {
        return this.request("/api/register", { method: "POST", body: body });
    }

    confirmEmail(body) {
        return this.request("/api/email/confirm", { method: "POST", body: body });
    }

    async login(body) {
        const data = await this.request("/api/login", { method: "POST", body: body });
        return data.user;
    }

    logout() {
        return this.request("/api/logout", { method: "POST" });
    }

    async list() {
        const data = await this.request("/api/applications");
        return data.items || [];
    }

    async create(body) {
        const data = await this.request("/api/applications", { method: "POST", body: body });
        return data.item;
    }

    async update(id, body) {
        const data = await this.request("/api/applications/" + id, { method: "PUT", body: body });
        return data.item;
    }

    remove(id) {
        return this.request("/api/applications/" + id, { method: "DELETE" });
    }

    forgot(body) {
        return this.request("/api/password/forgot", { method: "POST", body: body });
    }

    resetPassword(body) {
        return this.request("/api/password/reset", { method: "POST", body: body });
    }

    mailInfo() {
        return this.request("/api/settings/mail");
    }

    saveMail(body) {
        return this.request("/api/settings/mail", { method: "POST", body: body });
    }

    hhStatus() {
        return this.request("/api/hh/status");
    }

    saveHhKeys(body) {
        return this.request("/api/hh/keys", { method: "POST", body: body });
    }

    async hhImport(url) {
        const data = await this.request("/api/hh/import", { method: "POST", body: { url: url } });
        return data.item;
    }

    hhSync() {
        return this.request("/api/hh/sync", { method: "POST" });
    }
}
