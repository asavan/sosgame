import {createChannel} from "./channel.js";
import {withAddressing, withRecipient}
    from "./channel_adapters.js";

export function createMultiChannel(serverId, logger, options = {}) {
    const base = createChannel({...options, logger});
    const peers = new Map();

    function add(peerId) {
        if (peers.has(peerId)) {
            return peers.get(peerId);
        }

        const rawPeerChan = createChannel({...options, logger});
        rawPeerChan.setSender({
            send: (data) => base.send(data),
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
        if (!peerChan) {
            return;
        }
        peerChan.setSender(null);
        peers.delete(peerId);
    }

    const call = (data, ordered) => {
        if (data.from && peers.has(data.from)) {
            return peers.get(data.from).call(data, ordered);
        }
        return base.call(data, ordered);
    };

    return {
        ...base,
        add,
        remove,
        call,
    };
}
