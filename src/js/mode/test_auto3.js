import actionsFunc from "../actions.js";
import { addServerBtns, loggerFunc, netObj, showGameView, addButton, createDataChannelV2 } from "netutils";
import presenterObj from "../presenter.js";
import { qrHandler } from "../views/manual-qr.js";
import { bindGameChannelToActionFunc } from "../conection/bindings.js";
import { createMainChannel, initClientNetwork, initServerNetwork } from "../conection/network_setup_v2.js";
import { jsonSocketChan } from "../conection/websocket_chan.js";
import { startServerLobby, joinClientLobby } from "../conection/lobby_manager_v2.js";
import { runWithRoleFallback } from "./auto_runner.js";

function startAsServer(context) {
    const { window, document, settings, qrHandle, gameFunction } = context;
    const network = initServerNetwork(context);

    const presenter = presenterObj.presenterFunc(presenterObj.defaultPresenter(settings), settings);
    const game = gameFunction(window, document, settings, presenter);

    addServerBtns(window, document, settings);
    const inviteBtn = addButton(window, document, "🎙️", "invite-offline-peer",
        network.offlineSlot.openSlot);

    const { gameChan } = startServerLobby({
        ...context,
        network,
        presenter,
        onLobbyFilled: () => {
            inviteBtn.remove();
            network.offlineSlot.cancelAll();
            if (!settings.keepWsConnected) {
                if (context.mainChan) {
                    network.peers.removeShared("ws");
                }
            }
            qrHandle.reset();
            bindGameChannelToActionFunc(game, gameChan, actionsFunc);
            showGameView(document);
            presenter.resetRound();
            game.redraw();
        },
    });

    if (settings.fastRestart) {
        game.on("winclosed", () => game.nextRound());
    }

    return game;
}

async function startAsClient(context, signal) {
    const { window, document, settings, gameFunction } = context;
    const network = await initClientNetwork(context, signal);
    const { initData, gameChan } =
        await joinClientLobby({ ...context, network, signal });

    const presenter = presenterObj.presenterFunc(initData.presenter, settings);
    const game = gameFunction(window, document, settings, presenter);

    bindGameChannelToActionFunc(game, gameChan, actionsFunc);
    showGameView(document);

    if (settings.fastRestart) {
        game.on("winclosed", () => game.onNewRound());
    }

    return game;
}

export default function gameMode(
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

    const mainChan = createMainChannel({
        window,
        settings,
        jsonSocketChan: transports.jsonSocketChan,
        logger,
    });

    const context = {
        window,
        document,
        settings,
        myId,
        qrHandle,
        mainChan,
        supaClient: null,
        supaLobbyChan: null,
        createDataChannelV2: transports.createDataChannelV2,
        gameFunction,
        logger,
    };

    return runWithRoleFallback({
        mode: settings.mode ?? "auto",
        timeout: settings.wsTimeout ?? 2000,
        tryClient: (signal) => startAsClient(context, signal),
        runServer: () => startAsServer(context),
        logger,
    });
}
