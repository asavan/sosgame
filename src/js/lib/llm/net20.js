// Автоответчик вешается на pingChannel
function attachPongToChannel(pingCh) {
    pingCh.on('ping', (req) => {
        pingCh.send({ pong: { id: req.id } });
    });
}

// Тест задержки принимает список объектов { name, gameCh, pingCh }
async function selectFastestChannels(endpoints, { rounds = 10, keep = 2, timeout = 2000 } = {}) {
    const stats = new Map(endpoints.map((ep) => [ep.name, []]));
    const pendingResolvers = new Map(); // `${name}:${roundId}` -> startTime

    // Подписываемся на pong именно на pingCh каждого транспорта
    for (const { name, pingCh } of endpoints) {
        pingCh.on('pong', ({ id }) => {
            const key = `${name}:${id}`;
            const start = pendingResolvers.get(key);
            if (start !== undefined) {
                pendingResolvers.delete(key);
                stats.get(name).push(performance.now() - start);
            }
        });
    }

    // Прогоняем 10 раундов замеров
    for (let i = 0; i < rounds; i++) {
        const roundId = `${i}-${crypto.randomUUID()}`;

        for (const { name, pingCh } of endpoints) {
            pendingResolvers.set(`${name}:${roundId}`, performance.now());
            pingCh.send({ ping: { id: roundId } });
        }

        const deadline = performance.now() + timeout;
        while (performance.now() < deadline) {
            const allDone = endpoints.every(({ name }) => !pendingResolvers.has(`${name}:${roundId}`));
            if (allDone) break;
            await new Promise((r) => setTimeout(r, 10));
        }
    }

    // Считаем средний пинг и ранжируем
    const ranking = endpoints.map((ep) => {
        const times = stats.get(ep.name);
        const avg = times.length > 0
            ? times.reduce((a, b) => a + b, 0) / times.length
            : Infinity;

        return { ...ep, avg };
    });

    ranking.sort((a, b) => a.avg - b.avg);

    return {
        kept: ranking.slice(0, keep),
        dropped: ranking.slice(keep),
    };
}

function createSplitter(initialChannels = {}) {
    const channels = new Map(); // name -> channel

    const base = createChannel((data) => {
        for (const ch of channels.values()) {
            ch.send(data);
        }
    });

    function add(name, ch) {
        if (channels.has(name)) {
            remove(name);
        }
        channels.set(name, ch);
        ch.setCallback((data) => base.call(data));
    }

    function remove(name) {
        const ch = channels.get(name);
        if (!ch) return;
        channels.delete(name);
        ch.setCallback(null);
    }

    for (const [name, ch] of Object.entries(initialChannels)) {
        add(name, ch);
    }

    return {
        ...base,
        add,
        remove,
    };
}

// На клиенте после теста:
const droppedNames = dropped.map((c) => c.name);
droppedNames.forEach((name) => splitter.remove(name));
wsRoot.channel('network').send({ dropChannels: droppedNames });

// На сервере:
wsRoot.channel('network').on('dropChannels', (names) => {
    names.forEach((name) => splitter.remove(name));
});


