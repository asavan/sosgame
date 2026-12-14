function createTranslator(defaultLang = 'ru') {
    let lang = defaultLang;
    const promises = {}; // Кэш промисов загрузки
    const cache = {};    // Синхронный кэш готовых словарей
    const listeners = new Set();

    function getDictionary(targetLang) {
        if (!promises[targetLang]) {
            promises[targetLang] = fetch(`/locales/${targetLang}.json`)
                .then((res) => res.json())
                .then((dict) => {
                    cache[targetLang] = dict; // Сохраняем готовый объект для синхронного доступа
                    return dict;
                })
                .catch((err) => {
                    delete promises[targetLang];
                    throw err;
                });
        }
        return promises[targetLang];
    }

    async function setLang(newLang) {
        if (lang === newLang && cache[newLang]) return;

        await getDictionary(newLang);
        lang = newLang;

        // Теперь словарь точно в cache, можно вызывать подписчиков
        listeners.forEach((callback) => callback());
    }

    // Асинхронный перевод (на случай разового вызова вне подписки)
    async function t(key) {
        const dict = await getDictionary(lang);
        return dict[key] || key;
    }

    // Синхронный перевод (для работы внутри subscribe)
    function ts(key) {
        return cache[lang]?.[key] || key;
    }

    function subscribe(callback) {
        listeners.add(callback);

        // Если словарь уже загружен — вызываем синхронно, иначе ждём первую загрузку
        if (cache[lang]) {
            callback();
        } else {
            getDictionary(lang).then(() => callback());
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

const trans = createTranslator('ru');
