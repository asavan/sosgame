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

async function setupRound(gameChan, document, settings, myField, enemyFieldPromise, game, trans) {
    const initObj = await myField.ready();
    printLetterByLetter(trans.t("wait"), 70, false, 100000, document);

    gameChan.send({ field: initObj.field });
    const fieldEnemy = await enemyFieldPromise;

    const g = onGameReady(document, initObj, fieldEnemy, settings, trans);

    // Делегируем вызовы и события текущего боя корневому объекту game для battleActionsFunc
    game.fireEnemy = (n) => g.fireEnemy(n);
    g.on("playerMove", (n) => game.emit("playerMove", n));

    g.on("gameover", () => {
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
            gameChan.on("restart", null);
            settings.color = newColor;
            requestAnimationFrame(() => startNextRound(game, gameChan, document, settings, trans));
        };

        rightCode.addEventListener("click", (e) => {
            e.preventDefault();
            gameChan.send({ restart: settings.color });
            triggerNextRound(getOtherColor(settings.color));
        }, { signal });

        gameChan.waitOnce("restart").then((color) => {
            if (!signal.aborted) {
                triggerNextRound(color);
            }
        });
    });

    return g;
}

function startNextRound(game, gameChan, document, settings, trans) {
    cleanup(document);
    const myField = placement(document, trans);
    const enemyFieldPromise = gameChan.waitOnce("field");

    const battlePromise = setupRound(gameChan, document, settings, myField, enemyFieldPromise, game, trans);
    game.myField = myField;
    game.getBattle = () => battlePromise;
    placementAutomation(game);
}

function oneRound(gameChan, document, settings, trans) {
    const game = createEventEmitter();
    startNextRound(game, gameChan, document, settings, trans);
    return game;
}

export default function matchGame(window, document, settings, trans) {
    settings.playerLimit ??= 2;

    return startHybridGame({
        window,
        document,
        settings,
        actionsFunc: battleActionsFunc,

        onSetupUI(win, doc) {
            const gameName = doc.querySelector(".gamename");
            if (gameName) {
                trans.t("game").then((name) => {
                    gameName.textContent = name;
                });
                doc.documentElement.lang = trans.getLang();
            }
        },

        createSession(win, doc, cfg, gameChan) {
            return {
                game: oneRound(gameChan, doc, cfg, trans),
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
    });
}
