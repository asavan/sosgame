import actionsFunc from "../actions.js";
import { addServerBtns, loggerFunc, netObj, showGameView, addButton, createDataChannelV2, delayReject } from "netutils";
import presenterObj from "../presenter.js";
import { qrHandler } from "../views/manual-qr.js";
import { bindGameChannelToActionFunc } from "../conection/bindings.js";
import { initGameNetwork } from "../conection/network_setup_v2.js";
import { jsonSocketChan } from "../conection/websocket_chan.js";
import { startServerLobby, joinClientLobby } from "../conection/lobby_manager_v2.js";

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

    document.querySelector(".game").classList.add("hidden");

    const network = await initGameNetwork({
        window,
        document,
        settings,
        myId,
        qrHandle,
        createDataChannelV2: transports.createDataChannelV2,
        jsonSocketChan: transports.jsonSocketChan,
        logger,
    });

    if (network.role === "server") {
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
                game.nextRound();
            },
        });

        if (settings.fastRestart) {
            game.on("winclosed", () => {
                game.nextRound();
            });
        }

        return game;
    }

    const timeout = settings.wsTimeout ?? 2000;
    const { initData, gameChan } = await Promise.race([
        joinClientLobby({ myId, network, logger }),
        delayReject(timeout),
    ]);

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
}
