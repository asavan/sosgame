import { lobby as lobbyFunc, random } from "netutils";
import { createChannel, pipe } from "./channel.js";
import { withIdempotency, withRecipient, withServerFilter } from "./channel_adapters.js";
import { createIndexedChannel } from "./indexed_channel.js";

function createOrderedGameChannel(targetChannel, logger) {
    const chan = withIdempotency(
        createChannel({ ordered: true, logger }),
        () => random.makeId(8, Math.random),
        1000,
        logger,
    );
    pipe(chan, targetChannel, logger);
    return chan;
}

export function startServerLobby({
    settings,
    myId,
    network,
    presenter,
    onLobbyFilled = null,
    logger = console,
}) {
    const indexedGame = createIndexedChannel(network.peers.channel("game"), logger);

    network.peers.onPeerRemoved((closedSessionId) => {
        indexedGame.unbindSession(closedSessionId);
    });

    const lobby = lobbyFunc({}, presenter.getClientIndex(), myId);
    lobby.addClient(myId, myId);

    // 1. Подготавливаем изолированный серверный протокол лобби
    const serverLobbyProtocol = createChannel({ logger });
    serverLobbyProtocol.on("join", (data) => {
        logger.log("join " + JSON.stringify(data));
        const peerSessionId = data.from;
        const playerId = data.playerId;

        lobby.addClient(playerId, playerId);

        if (lobby.size() > settings.playerLimit) {
            lobby.removeClient?.(playerId);
            logger.log(`Lobby is full (${settings.playerLimit}), rejecting join from ${playerId}`);
            withRecipient(serverLobbyProtocol, peerSessionId).send({ lobbyoverflow: { serverId: myId } });
            network.peers.remove(peerSessionId);
            return;
        }

        const joinedInd = lobby.indById(playerId);
        const serverInd = lobby.indById(myId);

        indexedGame.bind(joinedInd, peerSessionId);

        if (lobby.size() === settings.playerLimit && presenter.isGameOver()) {
            onLobbyFilled?.();
        }

        const initPayload = {
            serverId: myId,
            joinedInd,
            serverInd,
            presenter: presenter.toJson(joinedInd),
        };

        withRecipient(serverLobbyProtocol, peerSessionId).send({ gameinit: initPayload });
    });

    // 2. Подключаем протокол к сетевому каналу лобби одним pipe
    const unpipeLobby = pipe(serverLobbyProtocol, network.peers.channel("lobby"), logger);

    return {
        lobby,
        gameChan: createOrderedGameChannel(indexedGame.channel, logger),
        stop: unpipeLobby,
    };
}

export async function joinClientLobby({
    myId,
    network,
    signal = null,
    logger = console,
}) {
    signal?.throwIfAborted();

    // 1. Подготавливаем изолированный клиентский протокол лобби
    const clientLobbyProtocol = createChannel({ logger });
    clientLobbyProtocol.on("lobbyoverflow", (data) => {
        logger.log(`Server ${data?.serverId ?? ""} lobby is full, waiting for another server...`);
    });

    // 2. Подключаем протокол к сетевому каналу одним pipe и запоминаем функцию отписки
    const unpipeLobby = pipe(clientLobbyProtocol, network.peers.channel("lobby"), logger);
    signal?.addEventListener("abort", unpipeLobby, { once: true });

    let initData;
    try {
        clientLobbyProtocol.send({ join: { playerId: myId } });
        initData = await clientLobbyProtocol.waitOnce("gameinit");
    } finally {
        unpipeLobby();
    }

    signal?.throwIfAborted();

    if (network.wsGameChan && network.mainChan) {
        pipe(withServerFilter(network.wsGameChan, initData.serverId, logger),
            network.mainChan.channel("game"));
    } else if (network.shouldCloseMainChan) {
        network.mainChan?.close?.();
    }

    const indexedGame = createIndexedChannel(network.peers.channel("game"), logger);
    const serverPeerId = network.serverPeerId ?? "server";
    indexedGame.bind(initData.serverInd, serverPeerId);

    return {
        initData,
        gameChan: createOrderedGameChannel(indexedGame.channel, logger),
    };
}
