// 1. Создаем канал игры (пока без сети) и вешаем на него все подписки
const chanGame = createTransportChannel(localDummyTransport);
chanGame.channel('move').on('player', (coords) => {
    console.log('Игрок переместился:', coords);
});

// 2. Позже создаем сетевой канал с адресацией и идемпотентностью
const rawNet = createTransportChannel(wsTransport);
const chanNetwork = withIdempotency(withAddressing(rawNet, 'player-1'));

// 3. Склеиваем их
pipe(chanGame, chanNetwork);

// Теперь отправка в игровой подканал улетит в сеть с from и idempotency,
// а ответы из сети сами придут в обработчик chanGame.channel('move').on('player', ...)
chanGame.channel('move').send({ player: { x: 10, y: 20 } });
