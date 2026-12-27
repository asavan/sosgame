export function withSerialization(target) {
    return {
        ...target,

        call(data, ordered) {
            return target.call(JSON.parse(JSON.stringify(data)), ordered);
        },

        send(data) {
            return target.send(JSON.parse(JSON.stringify(data)));
        },
    };
}

export function asTransport(channel) {
    function setReceiver(receiver) {
        channel.setSender(receiver ? { send: (data) => receiver.call(data) } : null);
    }

    return {
        send(data) {
            channel.call(data);
        },
        setReceiver
    };
}

export function asSerializedTransport(channel) {
    return asTransport(withSerialization(channel));
}
