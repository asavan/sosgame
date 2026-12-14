export function translator(externalLang, langLoader, batchSize = 100) {
    const langs = {}; // Кэш промисов загрузки
    const cache = {}; // Синхронный кэш готовых словарей для ts()
    const listeners = new Set();
    let currentLang = externalLang;
    let rafId = null;

    const supportedLangs = Object.keys(langLoader);
    if (supportedLangs.length === 0) {
        throw new Error("No langs");
    }
    if (!supportedLangs.includes(currentLang)) {
        currentLang = supportedLangs[0];
    }

    const getLang = () => currentLang;

    const loadLang = (lang) => {
        if (langs[lang]) {
            return langs[lang];
        }
        const promiseHandler = langLoader[lang];
        if (!promiseHandler) {
            return Promise.reject(new Error(`No lang: ${lang}`));
        }

        const promise = promiseHandler()
            .then((dict) => {
                cache[lang] = dict;
                return dict;
            })
            .catch((err) => {
                delete langs[lang];
                throw err;
            });

        langs[lang] = promise;
        return promise;
    };

    const notifyListeners = () => {
        if (rafId !== null) {
            cancelAnimationFrame(rafId);
            rafId = null;
        }

        const queue = Array.from(listeners);
        let index = 0;

        const processBatch = () => {
            const limit = Math.min(index + batchSize, queue.length);

            for (; index < limit; index++) {
                if (listeners.has(queue[index])) {
                    queue[index]();
                }
            }

            if (index < queue.length) {
                rafId = requestAnimationFrame(processBatch);
            } else {
                rafId = null;
            }
        };

        rafId = requestAnimationFrame(processBatch);
    };

    const setLang = async (newLang) => {
        if (currentLang === newLang && cache[newLang]) return;

        await loadLang(newLang);
        currentLang = newLang;

        notifyListeners();
    };

    const t = async (key) => {
        const dict = await loadLang(currentLang);
        return dict[key] || key;
    };

    const ts = (key) => {
        return cache[currentLang]?.[key] || key;
    };

    const subscribe = (callback) => {
        listeners.add(callback);

        if (cache[currentLang]) {
            callback();
        } else {
            loadLang(currentLang).then(() => {
                if (listeners.has(callback)) callback();
            });
        }

        return () => listeners.delete(callback);
    };

    const warmUp = (lang = getLang()) => loadLang(lang);

    return {
        getLang,
        getSupportedLangs: () => [...supportedLangs],
        setLang,
        warmUp,
        t,
        ts,
        subscribe,
    };
}
