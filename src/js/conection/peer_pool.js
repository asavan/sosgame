import { createChannel } from "./channel.js";
import { withRecipient } from "./channel_adapters.js";

export function createPeerPool(logger = console) {
    const directPeers = new Map();
    const sharedBranches = new Map();
    const sharedPeers = new Map();
    const namedChannels = new Map();

    const rootListener = createChannel({ logger });

    function add(peerSessionId, channel, { close = null } = {}) {
        if (directPeers.has(peerSessionId)) {
            remove(peerSessionId);
        }
        channel.setCallback((data) => rootListener.call(data));
        directPeers.set(peerSessionId, { channel, close });
        logger.log(`[PeerPool] Added direct peer: ${peerSessionId}`);
    }

    function addShared(branchId, channel, { close = null } = {}) {
        if (sharedBranches.has(branchId)) {
            removeShared(branchId);
        }
        channel.setCallback((data) => {
            if (data?.from) {
                sharedPeers.set(data.from, branchId);
            }
            return rootListener.call(data);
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
            return;
        }
        if (sharedPeers.delete(peerSessionId)) {
            logger.log(`[PeerPool] Removed shared peer: ${peerSessionId}`);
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
        for (const [peerSessionId, bId] of sharedPeers.entries()) {
            if (bId === branchId) {
                sharedPeers.delete(peerSessionId);
            }
        }
        logger.log(`[PeerPool] Removed shared branch: ${branchId}`);
    }

    function sendPacket(name, payload) {
        // 1. Адресная отправка одному пиру (to: sessionId)
        if (payload && typeof payload === "object" && payload.to !== undefined) {
            const targetSessionId = payload.to;
            const { to, ...cleanPayload } = payload;
            logger.log("Drop to " + to);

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

        // 2. Отправка всем, кроме одного (except: sessionId)
        if (payload && typeof payload === "object" && payload.except !== undefined) {
            const excludedSessionId = payload.except;
            const { except, ...cleanPayload } = payload;
            logger.log("Drop except " + except);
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

        // 3. Широковещательная отправка всем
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
