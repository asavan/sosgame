function createMultiChannel(options = {}) {
    const base = createChannel(options);
    const peers = new Map(); // peerId -> персональный channel

    function add(peerId) {
        if (peers.has(peerId)) {
            return peers.get(peerId);
        }

        const peerChan = createChannel(options);

        // Направляем исходящие сообщения из персонального подканала в общий send с добавлением to: peerId
        peerChan.setSender(
            withRecipient(
                { send: (data) => multi.send(data) },
                peerId,
            ),
        );

        peers.set(peerId, peerChan);
        return peerChan;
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
            // Если отправитель уже зарегистрирован как персональный пир — маршрутизируем ему
            if (data.from && peers.has(data.from)) {
                return peers.get(data.from).call(data, ordered);
            }

            // Иначе обрабатываем на общем уровне (например, событие 'join')
            return base.call(data, ordered);
        },
    };

    return multi;
}

function createMultiChannel(options = {}) {
    const base = createChannel(options);
    const peers = new Map(); // peerId -> персональный channel

    function add(peerId) {
        if (peers.has(peerId)) {
            return peers.get(peerId);
        }

        const peerChan = createChannel(options);

        // Направляем исходящие сообщения из персонального подканала в общий send с добавлением to: peerId
        peerChan.setSender(
            withRecipient(
                { send: (data) => multi.send(data) },
                peerId,
            ),
        );

        peers.set(peerId, peerChan);
        return peerChan;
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
            // Если отправитель уже зарегистрирован как персональный пир — маршрутизируем ему
            if (data.from && peers.has(data.from)) {
                return peers.get(data.from).call(data, ordered);
            }

            // Иначе обрабатываем на общем уровне (например, событие 'join')
            return base.call(data, ordered);
        },
    };

    return multi;
}

