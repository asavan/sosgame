import { startHybridGame } from "./hybridGameRunner.js";

function cleanup(document) {
    const grid = document.querySelector(".grid");
    grid.replaceChildren();
    const messageAnchor = document.querySelector(".message");
    messageAnchor.textContent = "";

    const overlay = document.querySelector(".overlay");
    overlay.classList.remove("show");

    const oldElement = document.querySelector(".secret-code");
    const newElement = oldElement.cloneNode(true);
    oldElement.parentNode.replaceChild(newElement, oldElement);
}

async function setupRound(gameChan, document, settings, myField, enemyFieldPromise, trans) {
    const initObj = await myField.ready();
    printLetterByLetter(trans.t("wait"), 70, false, 100000, document);

    // Отправляем своё поле и ждём поле соперника
    gameChan.send({ field: initObj.field });
    const fieldEnemy = await enemyFieldPromise;

    const g = onGameReady(document, initObj, fieldEnemy, settings, trans);

    // Выстрелы: on("move") автоматически перезаписывает обработчик от прошлого раунда (нет утечки!)
    g.on("playerMove", (n) => gameChan.send({ move: n }));
    gameChan.on("move", (n) => g.fireEnemy(n));

    g.on("gameover", () => {
        // Отключаем приём выстрелов после окончания боя
        gameChan.on("move", null);

        const rightCode = document.querySelector(".secret-code2");
        const oldValue = rightCode.textContent;
        rightCode.textContent = "🔃";
        rightCode.classList.add("clickable");

        const controller = new AbortController();
        const { signal } = controller;

        const triggerNextRound = (newColor) => {
            rightCode.textContent = oldValue;
            rightCode.classList.remove("clickable");
            controller.abort();
            // Отменяем ожидание пакета restart, если перезапустили по клику
            gameChan.on("restart", null);
            settings.color = newColor;
            requestAnimationFrame(() => oneRound(gameChan, document, settings, trans));
        };

        // Вариант 1: Рестарт по клику на кнопку 🔃
        rightCode.addEventListener("click", (e) => {
            e.preventDefault();
            gameChan.send({ restart: settings.color });
            triggerNextRound(getOtherColor(settings.color));
        }, { signal });

        // Вариант 2: Рестарт по пакету от соперника (через waitOnce без утечки слушателей!)
        gameChan.waitOnce("restart").then((color) => {
            if (!signal.aborted) {
                triggerNextRound(color);
            }
        });
    });

    return g;
}

function oneRound(gameChan, document, settings, trans) {
    cleanup(document);
    const myField = placement(document, trans);

    // Подписываемся на поле соперника ДО завершения нашей расстановки!
    const enemyFieldPromise = gameChan.waitOnce("field");

    const battlePromise = setupRound(gameChan, document, settings, myField, enemyFieldPromise, trans);
    const game = {
        myField,
        getBattle: () => battlePromise,
    };
    placementAutomation(game);
    return game;
}

export default function matchGame(window, document, settings, trans) {
    settings.playerLimit ??= 2;

    return startHybridGame({
        window,
        document,
        settings,
        actionsFunc: null, // В этой игре биндинг действий идёт внутри oneRound через gameChan

        onSetupUI(win, doc) {
            const gameName = doc.querySelector(".gamename");
            if (gameName) {
                trans.t("game").then((name) => {
                    gameName.textContent = name;
                });
                doc.documentElement.lang = trans.getLang();
            }
        },

        createSession(win, doc, cfg) {
            // На сервере oneRound запустится в afterConnect (когда оба игрока в сборе),
            // а на клиенте — сразу при создании сессии
            return {
                game: null,
                presenter: null,
            };
        },

        onClientJoin({ settings: cfg }) {
            return {
                color: getOtherColor(cfg.color),
            };
        },

        onGameInit({ initData, settings: cfg }) {
            cfg.color = initData.color;
        },

        afterConnect({ session, gameChan, role, settings: cfg }) {
            // На клиенте стартуем раунд сразу, на сервере — когда собралось лобби (в onLobbyFull)
            if (role === "client") {
                session.game = oneRound(gameChan, document, cfg, trans);
            }
        },
    });
}
