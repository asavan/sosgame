function createTranslator(defaultLang = 'ru', batchSize = 100) {
    let lang = defaultLang;
    const promises = {};
    const cache = {};
    const listeners = new Set();
    let rafId = null; // ID активного цикла анимации

    function getDictionary(targetLang) {
        if (!promises[targetLang]) {
            promises[targetLang] = fetch(`/locales/${targetLang}.json`)
                .then((res) => res.json())
                .then((dict) => {
                    cache[targetLang] = dict;
                    return dict;
                })
                .catch((err) => {
                    delete promises[targetLang];
                    throw err;
                });
        }
        return promises[targetLang];
    }

    function notifyListeners() {
        // Отменяем предыдущий цикл обновлений, если он не успел завершиться
        if (rafId !== null) {
            cancelAnimationFrame(rafId);
            rafId = null;
        }

        const queue = Array.from(listeners);
        let index = 0;

        function processBatch() {
            const limit = Math.min(index + batchSize, queue.length);

            for (; index < limit; index++) {
                // Проверяем, не отписался ли слушатель в процессе перебора
                if (listeners.has(queue[index])) {
                    queue[index]();
                }
            }

            // Если остались необработанные колбэки — планируем следующую пачку
            if (index < queue.length) {
                rafId = requestAnimationFrame(processBatch);
            } else {
                rafId = null;
            }
        }

        // Запускаем первую пачку в ближайшем кадре отрисовки
        rafId = requestAnimationFrame(processBatch);
    }

    async function setLang(newLang) {
        if (lang === newLang && cache[newLang]) return;

        await getDictionary(newLang);
        lang = newLang;

        notifyListeners();
    }

    async function t(key) {
        const dict = await getDictionary(lang);
        return dict[key] || key;
    }

    function ts(key) {
        return cache[lang]?.[key] || key;
    }

    function subscribe(callback) {
        listeners.add(callback);

        if (cache[lang]) {
            callback();
        } else {
            getDictionary(lang).then(() => {
                if (listeners.has(callback)) callback();
            });
        }

        return () => listeners.delete(callback);
    }

    return {
        getLang: () => lang,
        setLang,
        t,
        ts,
        subscribe,
    };
}

// Указываем язык по умолчанию и размер пачки (по умолчанию 100)
const trans = createTranslator('ru', 100);
