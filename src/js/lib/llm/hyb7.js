import { startHybridGame } from "./hybridGameRunner.js";

function battleActionsFunc(battle) {
    return {
        playerMove: (n) => battle.fireEnemy(n),
    };
}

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

async function setupRound(gameChan, roundChan, document, settings, myField, enemyFieldPromise, trans) {
    const initObj = await myField.ready();
    printLetterByLetter(trans.t("wait"), 70, false, 100000, document);

    roundChan.send({ field: initObj.field });
    const fieldEnemy = await enemyFieldPromise;

    const g = onGameReady(document, initObj, fieldEnemy, settings, trans);
    bindGameChannelToActionFunc(g, roundChan, battleActionsFunc);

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
            settings.color = newColor;
            requestAnimationFrame(() => oneRound(gameChan, document, settings, trans));
        };

        rightCode.addEventListener("click", (e) => {
            e.preventDefault();
            roundChan.send({ restart: settings.color });
            triggerNextRound(getOtherColor(settings.color));
        }, { signal });

        roundChan.waitOnce("restart").then((color) => {
            if (!signal.aborted) {
                triggerNextRound(color);
            }
        });
    });

    return g;
}

function oneRound(gameChan, document, settings, trans) {
    cleanup(document);

    // Без ordered: true — порядок уже гарантирован на уровне gameChan
    const roundChan = createChannel();
    pipe(roundChan, gameChan.channel("round"));

    const myField = placement(document, trans);
    const enemyFieldPromise = roundChan.waitOnce("field");

    const battlePromise = setupRound(gameChan, roundChan, document, settings, myField, enemyFieldPromise, trans);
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

        onSetupUI(win, doc) {
            const gameName = doc.querySelector(".gamename");
            if (gameName) {
                trans.t("game").then((name) => {
                    gameName.textContent = name;
                });
                doc.documentElement.lang = trans.getLang();
            }
        },

        onGameInit({ initData, settings: cfg }) {
            cfg.color = initData.color;
        },

        createSession({ document: doc, settings: cfg, gameChan }) {
            return {
                game: oneRound(gameChan, doc, cfg, trans),
                onClientJoin: () => ({
                    color: getOtherColor(cfg.color),
                }),
            };
        },
    });
}
