// ==========================================
// 3. Обёртки и сплиттер
// ==========================================



// ==========================================
// 4. Тестирование сети и сборка транспортов
// ==========================================

function attachPongToChannel(pingCh) {
    pingCh.on('ping', (req) => {
        pingCh.send({ pong: { id: req.id } });
    });
}

async function selectFastestChannels(endpoints, { rounds = 10, keep = 2, timeout = 2000 } = {}) {
    const stats = new Map(endpoints.map((ep) => [ep.name, []]));
    const pendingResolvers = new Map();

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

function setupMultiTransportNetwork(gameChan, wsTransport, rtcTransport1, rtcTransport2, { rounds = 10, keep = 2 } = {}) {
    const wsRoot = createChannel({ transport: wsTransport });
    const rtc1Root = createChannel({ transport: rtcTransport1 });
    const rtc2Root = createChannel({ transport: rtcTransport2 });

    const endpoints = [
        {
            name: 'ws',
            gameCh: wsRoot.channel('game'),
            pingCh: wsRoot.channel('network'),
        },
        {
            name: 'rtc1',
            gameCh: rtc1Root,
            pingCh: rtc1Root,
        },
        {
            name: 'rtc2',
            gameCh: rtc2Root,
            pingCh: rtc2Root,
        },
    ];

    for (const { pingCh } of endpoints) {
        attachPongToChannel(pingCh);
    }

    const splitter = createSplitter(
        Object.fromEntries(endpoints.map((ep) => [ep.name, ep.gameCh])),
    );

    const networkChannel = withIdempotency(splitter);
    gameChan.pipe(networkChannel);

    const benchmarkPromise = selectFastestChannels(endpoints, { rounds, keep }).then((result) => {
        for (const { name } of result.dropped) {
            splitter.remove(name);
        }
        return result;
    });

    return {
        splitter,
        networkChannel,
        endpoints,
        benchmarkPromise,
    };
}



export function createTransportChannel(transport, options = {}) {
    const ch = createChannel(options);
    ch.pipe(fromTransport(transport));
    return ch;
}


