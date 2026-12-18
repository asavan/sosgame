import { createChannel } from "./channel.js";
import { withRecipient } from "./channel_adapters.js";

export function createPeerPool(logger = console) {
    const directPeers = new Map();
    const sharedChannels = new Map();
    const sharedPeers = new Map();
    const namedChannels = new Map();
    const removeListeners = new Set();

    const rootListener = createChannel({ logger });

    function notifyPeerRemoved(peerSessionId) {
        for (const fn of removeListeners) {
            fn(peerSessionId);
        }
    }

    function ensureSubChannel(name, ordered = false) {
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

    // Контракт: data — объект вида { [channelName]: channelPayload }
    function dispatchDirect(peerSessionId, data) {
        const withSender = {};
        for (const [channelName, channelData] of Object.entries(data)) {
            if (channelName === "from") {
                continue;
            }
            withSender[channelName] = { ...channelData, from: peerSessionId };
        }
        return rootListener.call(withSender);
    }

    function add(peerSessionId, channel, { close = null } = {}) {
        if (directPeers.has(peerSessionId)) {
            remove(peerSessionId);
        }
        channel.setCallback((data) => dispatchDirect(peerSessionId, data));
        directPeers.set(peerSessionId, { channel, close });
        logger.log(`[PeerPool] Added direct peer: ${peerSessionId}`);
    }

    function addSharedChannel(channelName, branchId, channel, { close = null } = {}) {
        if (!sharedChannels.has(channelName)) {
            sharedChannels.set(channelName, new Map());
        }
        const branches = sharedChannels.get(channelName);
        if (branches.has(branchId)) {
            const old = branches.get(branchId);
            old.channel.setCallback?.(null);
            old.close?.();
        }

        const targetSubChannel = ensureSubChannel(channelName);
        channel.setCallback((data) => {
            if (data.from) {
                sharedPeers.set(data.from, branchId);
            }
            return targetSubChannel.call(data);
        });

        branches.set(branchId, { channel, close });
        logger.log(`[PeerPool] Added shared channel "${channelName}" on branch "${branchId}"`);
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
        for (const branches of sharedChannels.values()) {
            const entry = branches.get(branchId);
            if (entry) {
                entry.channel.setCallback?.(null);
                entry.close?.();
                branches.delete(branchId);
            }
        }

        for (const [peerSessionId, bId] of [...sharedPeers.entries()]) {
            if (bId === branchId) {
                sharedPeers.delete(peerSessionId);
                notifyPeerRemoved(peerSessionId);
            }
        }
        logger.log(`[PeerPool] Removed shared branch: ${branchId}`);
    }

    function sendPacket(name, payload) {
        const sharedBranches = sharedChannels.get(name);

        if (payload.to !== undefined) {
            const targetSessionId = payload.to;
            const cleanPayload = { ...payload };
            delete cleanPayload.to;

            const direct = directPeers.get(targetSessionId);
            if (direct) {
                return direct.channel.send({ [name]: cleanPayload });
            }

            const sharedBranchId = sharedPeers.get(targetSessionId);
            const shared = sharedBranchId ? sharedBranches?.get(sharedBranchId) : null;
            if (shared) {
                return withRecipient(shared.channel, targetSessionId).send(cleanPayload);
            }

            logger.log(`[PeerPool] DROP unicast on "${name}": unknown session ${targetSessionId}`);
            return;
        }

        if (payload.except !== undefined) {
            const excludedSessionId = payload.except;
            const cleanPayload = { ...payload };
            delete cleanPayload.except;

            for (const [peerSessionId, { channel }] of directPeers.entries()) {
                if (peerSessionId !== excludedSessionId) {
                    channel.send({ [name]: cleanPayload });
                }
            }

            const excludedSharedBranch = sharedPeers.get(excludedSessionId);
            if (sharedBranches) {
                for (const [branchId, { channel }] of sharedBranches.entries()) {
                    if (branchId !== excludedSharedBranch) {
                        channel.send(cleanPayload);
                    }
                }
            }
            return;
        }

        for (const { channel } of directPeers.values()) {
            channel.send({ [name]: payload });
        }
        if (sharedBranches) {
            for (const { channel } of sharedBranches.values()) {
                channel.send(payload);
            }
        }
    }

    return {
        add,
        addSharedChannel,
        remove,
        removeShared,
        channel: ensureSubChannel,
        onPeerRemoved(fn) {
            removeListeners.add(fn);
        },
        hasPeer: (peerSessionId) => directPeers.has(peerSessionId) || sharedPeers.has(peerSessionId),
        clear() {
            for (const peerSessionId of [...directPeers.keys()]) {
                remove(peerSessionId);
            }
            const branchIds = new Set();
            for (const branches of sharedChannels.values()) {
                for (const branchId of branches.keys()) {
                    branchIds.add(branchId);
                }
            }
            for (const branchId of branchIds) {
                removeShared(branchId);
            }
        },
    };
}
