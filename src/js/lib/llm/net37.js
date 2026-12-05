// 1. В withAddressing (и withIdempotency): НЕ пишем ordered = false!
function withAddressing(target, myId) {
    return {
        ...target,

        // Если ordered не передан (undefined), target.call использует свой defaultOrdered!
        call(data, ordered) {
            if (data.to !== myId) return;
            return target.call(data, ordered);
        },

        send(data) {
            return target.send({ ...data, from: myId });
        },
    };
}

function withIdempotency(target, maxSize = 1000) {
    const seen = new Set();

    return {
        ...target,

        call(data, ordered) {
            const token = data.idempotency;
            if (typeof token !== 'string' || seen.has(token)) {
                return;
            }

            if (maxSize > 0) {
                if (seen.size >= maxSize) {
                    const oldestToken = seen.values().next().value;
                    seen.delete(oldestToken);
                }
                seen.add(token);
            }

            return target.call(data, ordered);
        },

        send(data) {
            return target.send({
                ...data,
                idempotency: crypto.randomUUID(),
            });
        },
    };
}

// 2. В createMultiChannel: каждый канал сам решает, какой у него ordered
function createMultiChannel(serverId, options = {}) {
    const base = createChannel(options);
    const peers = new Map();

    function add(peerId) {
        if (peers.has(peerId)) {
            return peers.get(peerId);
        }

        const rawPeerChan = createChannel(options);
        rawPeerChan.setSender({
            send: (data) => multi.send(data),
        });

        const wrappedPeerChan = withRecipient(
            withAddressing(rawPeerChan, serverId),
            peerId,
        );

        peers.set(peerId, wrappedPeerChan);
        return wrappedPeerChan;
    }

    function remove(peerId) {
        const peerChan = peers.get(peerId);
        if (!peerChan) return;
        peerChan.setSender(null);
        peers.delete(peerId);
    }

    const multi = {
        ...base,
        add,
        remove,

        call(data, ordered) {
            if (data.from && peers.has(data.from)) {
                return peers.get(data.from).call(data, ordered);
            }

            return base.call(data, ordered);
        },
    };

    return multi;
}
