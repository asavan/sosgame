import { lobby as lobbyFunc, random } from "netutils";
import { createChannel, pipe } from "./channel.js";
import { withIdempotency, withRecipient, withServerFilter } from "./channel_adapters.js";
import { withIdMapping, createSessionRegistry } from "./indexed_channel.js";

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
    const sessions = createSessionRegistry();
    network.peers.onPeerRemoved((closedSessionId) => {
        sessions.unbindSession(closedSessionId);
    });

    const lobby = lobbyFunc({}, presenter.getClientIndex(), myId);
    lobby.addClient(myId, myId);

    // Протокол лобби только прокидывает from = sessionId внутрь события join
    const serverLobbyProtocol = withIdMapping(
        createChannel({ logger }),
        { passthroughUnknownTo: true },
        logger,
    );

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

        sessions.bind(playerId, peerSessionId);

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

    const unpipeLobby = pipe(serverLobbyProtocol, network.peers.channel("lobby"), logger);

    // Слой 1: sessionId <-> playerId
    const playerGameChan = withIdMapping(
        network.peers.channel("game"),
        {
            toLowIds: (playerId) => sessions.getSessions(playerId),
            toHiId: (sessionId) => sessions.getPlayer(sessionId),
        },
        logger,
    );

    // Слой 2: playerId <-> playerIndex
    const indexedGameChan = withIdMapping(
        playerGameChan,
        {
            toLowIds: (playerIndex) => {
                const id = lobby.idByInd(playerIndex);
                return id !== undefined ? [id] : [];
            },
            toHiId: (playerId) => {
                try {
                    return lobby.indById(playerId);
                } catch {
                    return undefined;
                }
            },
        },
        logger,
    );

    return {
        lobby,
        gameChan: createOrderedGameChannel(indexedGameChan, logger),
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

    const clientLobbyProtocol = createChannel({ logger });
    clientLobbyProtocol.on("lobbyoverflow", (data) => {
        logger.log(`Server ${data?.serverId ?? ""} lobby is full, waiting for another server...`);
    });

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
        pipe(withServerFilter(network.wsGameChan, initData.serverId, logger), network.mainChan.channel("game"));
    } else if (network.shouldCloseMainChan) {
        network.mainChan?.close?.();
    }

    const serverPeerId = network.serverPeerId ?? "server";

    // Слой 1: sessionId <-> playerId
    const playerGameChan = withIdMapping(
        network.peers.channel("game"),
        {
            toLowIds: (playerId) => (playerId === initData.serverId ? [serverPeerId] : []),
            toHiId: (sessionId) => (sessionId === serverPeerId ? initData.serverId : undefined),
        },
        logger,
    );

    // Слой 2: playerId <-> playerIndex
    const indexedGameChan = withIdMapping(
        playerGameChan,
        {
            toLowIds: (playerIndex) => (playerIndex === initData.serverInd ? [initData.serverId] : []),
            toHiId: (playerId) => (playerId === initData.serverId ? initData.serverInd : undefined),
        },
        logger,
    );

    return {
        initData,
        gameChan: createOrderedGameChannel(indexedGameChan, logger),
    };
}
