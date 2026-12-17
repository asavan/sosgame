import { createChannel } from "./channel.js";
import { withRecipient } from "./channel_adapters.js";

export function createPeerPool(logger = console) {
    const directPeers = new Map();
    const sharedBranches = new Map();
    const sharedPeers = new Map();
    const namedChannels = new Map();
    const removeListeners = new Set();

    const rootListener = createChannel({ logger });

    function notifyPeerRemoved(peerSessionId) {
        for (const fn of removeListeners) {
            fn(peerSessionId);
        }
    }

    // Прокидывает from = senderSessionId на уровень подканала ("lobby" / "game"), не меняя содержимое событий внутри
    function dispatchIncoming(senderSessionId, data) {
        if (!data || typeof data !== "object" || !senderSessionId) {
            return rootListener.call(data);
        }

        const withSender = {};
        for (const [channelName, channelData] of Object.entries(data)) {
            if (channelName === "from") {
                continue;
            }
            withSender[channelName] =
                channelData && typeof channelData === "object"
                    ? { ...channelData, from: senderSessionId }
                    : channelData;
        }
        return rootListener.call(withSender);
    }

    function add(peerSessionId, channel, { close = null } = {}) {
        if (directPeers.has(peerSessionId)) {
            remove(peerSessionId);
        }
        channel.setCallback((data) => dispatchIncoming(peerSessionId, data));
        directPeers.set(peerSessionId, { channel, close });
        logger.log(`[PeerPool] Added direct peer: ${peerSessionId}`);
    }

    function addShared(branchId, channel, { close = null } = {}) {
        if (sharedBranches.has(branchId)) {
            removeShared(branchId);
        }
        channel.setCallback((data) => {
            const firstPayload = data && typeof data === "object" ? Object.values(data)[0] : null;
            const senderSession = data?.from ?? firstPayload?.from;
            if (senderSession) {
                sharedPeers.set(senderSession, branchId);
            }
            return dispatchIncoming(senderSession, data);
        });
        sharedBranches.set(branchId, { channel, close });
        logger.log(`[PeerPool] Added shared branch: ${branchId}`);
    }

    function remove(peerSessionId) {
        const direct = directPeers.get(peerSessionId);
        if (direct) {
            direct.channel.setCallback?.(null);
            direct.close?.();
            directPeers.delete(peerSessionId);
            logger.log(`[PeerPool] Removed direct peer: ${peerSessionId}`);
            notifyPeerRemoved(peerSessionId);
            return;
        }
        if (sharedPeers.delete(peerSessionId)) {
            logger.log(`[PeerPool] Removed shared peer: ${peerSessionId}`);
            notifyPeerRemoved(peerSessionId);
        }
    }

    function removeShared(branchId) {
        const entry = sharedBranches.get(branchId);
        if (!entry) {
            return;
        }

        entry.channel.setCallback?.(null);
        entry.close?.();
        sharedBranches.delete(branchId);

        for (const [peerSessionId, bId] of [...sharedPeers.entries()]) {
            if (bId === branchId) {
                sharedPeers.delete(peerSessionId);
                notifyPeerRemoved(peerSessionId);
            }
        }
        logger.log(`[PeerPool] Removed shared branch: ${branchId}`);
    }

    function sendPacket(name, payload) {
        if (payload && typeof payload === "object" && payload.to !== undefined) {
            const targetSessionId = payload.to;
            const cleanPayload = { ...payload };
            delete cleanPayload.to;

            const direct = directPeers.get(targetSessionId);
            if (direct) {
                return direct.channel.send({ [name]: cleanPayload });
            }

            const sharedBranchId = sharedPeers.get(targetSessionId);
            const shared = sharedBranchId ? sharedBranches.get(sharedBranchId) : null;
            if (shared) {
                return withRecipient(shared.channel, targetSessionId).send({ [name]: cleanPayload });
            }

            logger.log(`[PeerPool] DROP unicast: unknown session ${targetSessionId}`);
            return;
        }

        if (payload && typeof payload === "object" && payload.except !== undefined) {
            const excludedSessionId = payload.except;
            const cleanPayload = { ...payload };
            delete cleanPayload.except;

            for (const [peerSessionId, { channel }] of directPeers.entries()) {
                if (peerSessionId !== excludedSessionId) {
                    channel.send({ [name]: cleanPayload });
                }
            }

            const excludedSharedBranch = sharedPeers.get(excludedSessionId);
            for (const [branchId, { channel }] of sharedBranches.entries()) {
                if (branchId !== excludedSharedBranch) {
                    channel.send({ [name]: cleanPayload });
                }
            }
            return;
        }

        for (const { channel } of directPeers.values()) {
            channel.send({ [name]: payload });
        }
        for (const { channel } of sharedBranches.values()) {
            channel.send({ [name]: payload });
        }
    }

    function channel(name, { ordered = false } = {}) {
        if (!namedChannels.has(name)) {
            const subListener = rootListener.channel(name, { ordered });
            namedChannels.set(name, {
                ...subListener,
                send(payload) {
                    sendPacket(name, payload);
                },
            });
        }
        return namedChannels.get(name);
    }

    return {
        add,
        addShared,
        remove,
        removeShared,
        channel,
        onPeerRemoved(fn) {
            removeListeners.add(fn);
        },
        hasPeer: (peerSessionId) => directPeers.has(peerSessionId) || sharedPeers.has(peerSessionId),
        clear() {
            for (const peerSessionId of [...directPeers.keys()]) {
                remove(peerSessionId);
            }
            for (const branchId of [...sharedBranches.keys()]) {
                removeShared(branchId);
            }
        },
    };
}
