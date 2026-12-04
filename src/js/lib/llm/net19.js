// Вспомогательная функция: вешает автоответчик на конкретный канал, не затирая остальные подписки
function attachPongToChannel(ch) {
    ch.on('_ping', (req) => {
        ch.send({ _pong: { id: req.id } });
    });
}

// Тестируем список именованных каналов и возвращаем самые быстрые
async function selectFastestChannels(namedChannels, { rounds = 10, keep = 2, timeout = 2000 } = {}) {
    const entries = Object.entries(namedChannels);
    const stats = new Map(entries.map(([name]) => [name, []]));

    // Временно слушаем _pong на каждом канале отдельно
    const pendingResolvers = new Map(); // `${name}:${roundId}` -> startTime

    for (const [name, ch] of entries) {
        ch.on('_pong', ({ id }) => {
            const key = `${name}:${id}`;
            const start = pendingResolvers.get(key);
            if (start !== undefined) {
                pendingResolvers.delete(key);
                stats.get(name).push(performance.now() - start);
            }
        });
    }

    // Проводим `rounds` замеров параллельно по всем каналам
    for (let i = 0; i < rounds; i++) {
        const roundId = `${i}-${crypto.randomUUID()}`;

        for (const [name, ch] of entries) {
            pendingResolvers.set(`${name}:${roundId}`, performance.now());
            ch.send({ _ping: { id: roundId } });
        }

        // Ждём пока придут ответы по текущему раунду или истечёт таймаут
        const deadline = performance.now() + timeout;
        while (performance.now() < deadline) {
            const allDone = entries.every(([name]) => !pendingResolvers.has(`${name}:${roundId}`));
            if (allDone) break;
            await new Promise((r) => setTimeout(r, 10));
        }
    }

    // Считаем средний пинг и выбираем top `keep`
    const ranking = entries.map(([name, ch]) => {
        const times = stats.get(name);
        const avg = times.length > 0
            ? times.reduce((a, b) => a + b, 0) / times.length
            : Infinity;

        return { name, ch, avg };
    });

    ranking.sort((a, b) => a.avg - b.avg);

    const kept = ranking.slice(0, keep);
    const dropped = ranking.slice(keep);

    return { kept, dropped };
}

// 1. Создаём каналы для всех доступных транспортов
const namedChannels = {
    ws: createTransportChannel(wsTransport).channel('game'),
    rtc1: createTransportChannel(rtcTransport1),
    rtc2: createTransportChannel(rtcTransport2),
};

// 2. На обеих сторонах (клиент и сервер) включаем ответ на пинги
for (const ch of Object.values(namedChannels)) {
    attachPongToChannel(ch);
}

// 3. Сразу собираем сплиттер со всеми каналами, чтобы игра могла стартовать мгновенно
const splitter = createSplitter(Object.values(namedChannels));
const networkChannel = withIdempotency(splitter);
chanGame.pipe(networkChannel);

// 4. Параллельно (или перед стартом) прогоняем 10 пингов и отключаем медленные каналы
const { kept, dropped } = await selectFastestChannels(namedChannels, {
    rounds: 10,
    keep: 2,
});

for (const { ch } of dropped) {
    splitter.remove(ch);
}
