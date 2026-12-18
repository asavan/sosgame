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

function wrapChannelWithLobby(rawChannel, sessions, lobby, logger) {
    // Слой 1: sessionId <-> playerId
    const playerChan = withIdMapping(
        rawChannel,
        {
            toLowIds: (playerId) => sessions.getSessions(playerId),
            toHiId: (sessionId) => sessions.getPlayer(sessionId),
        },
        logger,
    );

    // Слой 2: playerId <-> playerIndex
    const indexedChan = withIdMapping(
        playerChan,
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

    return { playerChan, indexedChan };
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

    const { playerChan: lobbyChan } =
        wrapChannelWithLobby(network.peers.channel("lobby"), sessions, lobby, logger);
    const { indexedChan: gameTargetChan } =
        wrapChannelWithLobby(network.peers.channel("game"), sessions, lobby, logger);

    const stopLobby = lobbyChan.bindHandlers({
        join(data) {
            logger.log("join " + JSON.stringify(data));
            const peerSessionId = data.from;
            const playerId = data.playerId;

            lobby.addClient(playerId, playerId);

            if (lobby.size() > settings.playerLimit) {
                lobby.removeClient?.(playerId);
                logger.log(`Lobby is full (${settings.playerLimit}), rejecting join from ${playerId}`);
                withRecipient(lobbyChan, peerSessionId).send({ lobbyoverflow: { serverId: myId } });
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

            withRecipient(lobbyChan, playerId).send({ gameinit: initPayload });
        },
    });

    return {
        lobby,
        gameChan: createOrderedGameChannel(gameTargetChan, logger),
        stop: stopLobby,
    };
}

export async function joinClientLobby({
    myId,
    network,
    signal = null,
    logger = console,
}) {
    signal?.throwIfAborted();

    const sessions = createSessionRegistry();
    network.peers.onPeerRemoved((closedSessionId) => {
        sessions.unbindSession(closedSessionId);
    });

    let resolveInit = null;
    const initPromise = new Promise((resolve) => {
        resolveInit = resolve;
    });

    const lobbyChan = withIdMapping(network.peers.channel("lobby"), {}, logger);
    const stopLobby = lobbyChan.bindHandlers({
        lobbyoverflow(data) {
            logger.log(`Server ${data?.serverId ?? ""} lobby is full, waiting for another server...`);
        },
        gameinit(data) {
            resolveInit(data);
        },
    });
    signal?.addEventListener("abort", () => stopLobby(), { once: true });

    let initData;
    try {
        lobbyChan.send({ join: { playerId: myId } });
        initData = await initPromise;
    } finally {
        stopLobby();
    }

    signal?.throwIfAborted();

    const clientLobby = lobbyFunc({}, initData.joinedInd, myId);
    clientLobby.addClient(myId, myId);
    clientLobby.addClient(initData.serverId, initData.serverId);

    const serverPeerId = network.serverPeerId ?? "server";
    sessions.bind(initData.serverId, serverPeerId);

    if (network.wsGameChan && network.mainChan) {
        const mappedMainGameChan = withIdMapping(
            network.mainChan.channel("game"),
            {
                toLowIds: (sessionId) => (sessionId === serverPeerId ? [initData.serverId] : []),
                toHiId: (serverPlayerId) => (serverPlayerId === initData.serverId ? serverPeerId : undefined),
            },
            logger,
        );
        pipe(network.wsGameChan, withServerFilter(mappedMainGameChan, serverPeerId, logger));
    } else if (network.shouldCloseMainChan) {
        network.mainChan?.close?.();
    }

    const { indexedChan: gameTargetChan } =
        wrapChannelWithLobby(network.peers.channel("game"), sessions, clientLobby, logger);

    return {
        initData,
        gameChan: createOrderedGameChannel(gameTargetChan, logger),
    };
}
