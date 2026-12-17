import actionsFunc from "../actions.js";
import { addServerBtns, loggerFunc, netObj, showGameView, addButton, createDataChannelV2 } from "netutils";
import presenterObj from "../presenter.js";
import { qrHandler } from "../views/manual-qr.js";
import { bindGameChannelToActionFunc } from "../conection/bindings.js";
import { createMainChannel, initClientNetwork, initServerNetwork } from "../conection/network_setup_v2.js";
import { jsonSocketChan } from "../conection/websocket_chan.js";
import { startServerLobby, joinClientLobby } from "../conection/lobby_manager_v2.js";

function rejectOnAbort(signal) {
    return new Promise((_, reject) => {
        if (signal.aborted) {
            return reject(signal.reason);
        }
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    });
}

function startAsServer({
    window, document, settings,
    myId, qrHandle, mainChan,
    createDataChannelV2, gameFunction, logger }) {
    const network = initServerNetwork({
        window,
        document,
        settings,
        myId,
        qrHandle,
        mainChan,
        createDataChannelV2,
        logger,
    });

    const presenter = presenterObj.presenterFunc(presenterObj.defaultPresenter(settings), settings);
    const game = gameFunction(window, document, settings, presenter);

    addServerBtns(window, document, settings);
    const inviteBtn = addButton(window, document, "🎙️", "invite-offline-peer", network.offlineSlot.openSlot);

    const { gameChan } = startServerLobby({
        settings,
        myId,
        network,
        presenter,
        logger,
        onLobbyFilled: () => {
            inviteBtn.remove();
            network.offlineSlot.cancelAll();
            qrHandle.reset();
            bindGameChannelToActionFunc(game, gameChan, actionsFunc);
            showGameView(document);
            presenter.resetRound();
            game.redraw();
        },
    });

    if (settings.fastRestart) {
        game.on("winclosed", () => {
            game.nextRound();
        });
    }

    return game;
}

export default async function gameMode(
    window,
    document,
    settings,
    gameFunction,
    transports = { createDataChannelV2, jsonSocketChan },
) {
    const logger = loggerFunc(document, settings, 5);
    const qrHandle = qrHandler(window, document);
    const myId = netObj.getMyId(window, settings, Math.random);
    const mode = settings.mode ?? "auto";

    document.querySelector(".game").classList.add("hidden");

    const mainChan = createMainChannel({
        window,
        settings,
        jsonSocketChan: transports.jsonSocketChan,
        logger,
    });

    if (mode === "server") {
        return startAsServer({
            window,
            document,
            settings,
            myId,
            qrHandle,
            mainChan,
            createDataChannelV2: transports.createDataChannelV2,
            gameFunction,
            logger,
        });
    }

    const timeout = settings.wsTimeout ?? 2000;
    const controller = mode === "auto" ? new AbortController() : null;
    const signal = controller?.signal ?? null;
    let timeoutId = null;

    if (controller) {
        timeoutId = setTimeout(() => {
            controller.abort(new DOMException("The operation was aborted due to timeout", "TimeoutError"));
        }, timeout);
    }

    try {
        const clientFlow = async () => {
            const clientNet = await initClientNetwork(
                {
                    window,
                    document,
                    settings,
                    qrHandle,
                    mainChan,
                    createDataChannelV2: transports.createDataChannelV2,
                    logger,
                },
                signal,
            );

            const { initData, gameChan } = await joinClientLobby({
                myId,
                network: clientNet,
                signal,
                logger,
            });

            return { initData, gameChan };
        };

        const { initData, gameChan } = signal
            ? await Promise.race([clientFlow(), rejectOnAbort(signal)])
            : await clientFlow();

        const presenter = presenterObj.presenterFunc(initData.presenter, settings);
        const game = gameFunction(window, document, settings, presenter);

        bindGameChannelToActionFunc(game, gameChan, actionsFunc);
        showGameView(document);

        if (settings.fastRestart) {
            game.on("winclosed", () => {
                game.onNewRound();
            });
        }

        return game;
    } catch (err) {
        if (mode !== "auto") {
            throw err;
        }

        logger.log(`Auto-connect as client failed (${err.message}), switching to server`);
        return startAsServer({
            window,
            document,
            settings,
            myId,
            qrHandle,
            mainChan,
            createDataChannelV2: transports.createDataChannelV2,
            gameFunction,
            logger,
        });
    } finally {
        if (timeoutId !== null) {
            clearTimeout(timeoutId);
        }
    }
}
