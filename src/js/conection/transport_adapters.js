export function withSerialization(target) {
    return {
        ...target,

        send(data) {
            return target.send(JSON.parse(JSON.stringify(data)));
        },
    };
}

export function asTransport(channel) {
    return {
        send(data) {
            channel.call(data);
        },
        setCallback(cb) {
            channel.setSender(cb ? { send: cb } : null);
        },
    };
}


export function asSerializedTransport(channel) {
    const baseTransport = asTransport(channel);

    const serializedInbound = withSerialization(baseTransport);

    return {
        ...serializedInbound,

        setCallback(cb) {
            // Вызов №2: сериализует поток Сервер -> Клиент (выход из транспорта)
            const serializedOutbound = cb ? withSerialization({ send: cb }) : null;
            baseTransport.setCallback(serializedOutbound ? serializedOutbound.send : null);
        },
    };
}
