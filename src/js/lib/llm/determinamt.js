import { establishHybridNetwork } from "./hybridConnect.js";

const SIGMA_QR_IMAGE = {
    source: "./images/sigma.svg",
    width: "15%",
    height: "15%",
    x: "center",
    y: "center",
};

export default async function netMode(window, document, settings, gameFunction) {
    const logger = console;
    const myId = netObj.getMyId(window, settings, Math.random);

    const {
        node,
        gameChan,
        role,
        handle,
        sound,
        openOfflineSlot,
    } = await establishHybridNetwork({
        window,
        document,
        settings,
        myId,
        logger,
        qrImage: SIGMA_QR_IMAGE,
    });

    if (role === "server") {
        addButton(window, document, "🎙️", "invite-offline-peer", openOfflineSlot);

        if (node.mainChan) {
            node.gameSplitter.add("ws", node.mainChan.channel("game"));
            handle.set(netObj.getHostUrl(settings, window.location));
        }

        const joinData = await gameChan.waitOnce("join");

        sound.stop();
        handle.reset();

        if (node.mainChan) {
            node.gameSplitter.remove("ws");
            node.gameSplitter.add(
                "ws",
                withAddressing(node.mainChan.channel("game"), myId, logger),
            );
        }

        const clientColor = settings.color === "blue" ? "red" : "blue";
        const chanWithAddr = withRecipient(gameChan, joinData.from);
        chanWithAddr.send({
            gameinit: {
                serverId: myId,
                color: clientColor,
            },
        });
    } else {
        if (node.mainChan) {
            node.gameSplitter.add(
                "ws",
                withAddressing(node.mainChan.channel("game"), myId, logger),
            );
        }

        gameChan.send({ join: { from: myId } });

        const initData = await gameChan.waitOnce("gameinit");
        settings.color = initData.color;

        if (node.mainChan) {
            node.gameSplitter.remove("ws");
            node.gameSplitter.add(
                "ws",
                withServerFilter(node.mainChan.channel("game"), initData.serverId, logger),
            );
        }
    }

    const game = gameFunction(window, document, settings);
    bindGameChannelToActionFunc(game, gameChan, actionsFunc);

    return game;
}
