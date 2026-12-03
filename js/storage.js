class TrackerStorage {
    constructor(key) {
        this.key = key;
    }

    load() {
        var raw;
        var data;
        try {
            raw = localStorage.getItem(this.key);
            if (!raw) {
                return null;
            }
            data = JSON.parse(raw);
        } catch (error) {
            return null;
        }
        if (!Array.isArray(data)) {
            return null;
        }
        return data;
    }

    save(items) {
        localStorage.setItem(this.key, JSON.stringify(items));
    }
}
