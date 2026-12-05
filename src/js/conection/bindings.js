export function bindGameChannel(actions, game, gameChan, keys = Object.keys(actions)) {
    for (const [name, callback] of Object.entries(actions)) {
        gameChan.on(name, callback);
    }

    for (const name of keys) {
        game.on(name, (data) => {
            gameChan.send({ [name]: data });
        });
    }
}

export function bindGameChannelWithUnsub(actions, game, gameChan, keys = Object.keys(actions)) {
    // 1. Подписываем канал на все входящие действия
    for (const [name, callback] of Object.entries(actions)) {
        gameChan.on(name, callback);
    }

    const subscriptions = [];
    for (const name of keys) {
        const unsubKey = game.on(name, (data) => {
            gameChan.send({ [name]: data });
        });
        subscriptions.push({ name, unsubKey });
    }

    return () => {
        for (const { name, unsubKey } of subscriptions) {
            game.unsubscribe(name, unsubKey);
        }
        subscriptions.length = 0;
    };
}


export function bindGameChannelToActionFunc(game, gameChan, actionsFunc) {
    const actions = actionsFunc(game);
    bindGameChannel(actions, game, gameChan);
}
