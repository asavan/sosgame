function createTranslator(defaultLang = 'ru') {
    let lang = defaultLang;
    const translations = {};
    const listeners = new Set();

    async function loadDictionary(targetLang) {
        const response = await fetch(`/locales/${targetLang}.json`);
        return response.json();
    }

    async function setLang(newLang) {
        if (lang === newLang && translations[newLang]) return;

        if (!translations[newLang]) {
            translations[newLang] = await loadDictionary(newLang);
        }

        lang = newLang;

        // Вызываем колбэки без аргументов
        listeners.forEach((callback) => callback());
    }

    async function t(key) {
        if (!translations[lang]) {
            translations[lang] = await loadDictionary(lang);
        }
        return translations[lang][key] || key;
    }

    function subscribe(callback) {
        listeners.add(callback);
        callback(); // Первичный вызов без аргументов

        return () => listeners.delete(callback);
    }

    return {
        getLang: () => lang,
        setLang,
        t,
        subscribe,
    };
}

const trans = createTranslator('ru');


// 1. Обновляем атрибут lang у <html>
trans.subscribe(() => {
    document.documentElement.lang = trans.getLang();
});

// 2. Обновляем текстовый элемент
trans.subscribe(() => {
    trans.t("game").then((name) => {
        gameName.textContent = name;
    });
});

// 3. Переключаем язык по клику
langButton.addEventListener('click', () => {
    const nextLang = trans.getLang() === 'ru' ? 'en' : 'ru';
    trans.setLang(nextLang);
});

const flag = "🇬🇧";
const rusflag = "🇷🇺"
const rusFlagHtml = "&#127479;&#127482;";


function createTranslator(defaultLang = 'ru') {
    let lang = defaultLang;
    const translations = {}; // Хранит Promise<Object> для каждого языка
    const listeners = new Set();

    function getDictionary(targetLang) {
        // Если промис ещё не создан — запускаем загрузку и сохраняем промис
        if (!translations[targetLang]) {
            translations[targetLang] = fetch(`/locales/${targetLang}.json`)
                .then((res) => res.json())
                .catch((err) => {
                    delete translations[targetLang]; // Удаляем из кэша при ошибке сети, чтобы можно было повторить
                    throw err;
                });
        }
        return translations[targetLang];
    }

    async function setLang(newLang) {
        if (lang === newLang && translations[newLang]) return;

        await getDictionary(newLang);

        // Дополнительная защита: если за время загрузки успели кликнуть другой язык,
        // этот блок сработает корректно только для последнего актуального вызова,
        // но для полной надежности можно проверять актуальность запроса.
        lang = newLang;

        listeners.forEach((callback) => callback());
    }

    async function t(key) {
        const dict = await getDictionary(lang);
        return dict[key] || key;
    }

    function subscribe(callback) {
        listeners.add(callback);
        callback();

        return () => listeners.delete(callback);
    }

    return {
        getLang: () => lang,
        setLang,
        t,
        subscribe,
    };
}

const trans = createTranslator('ru');
