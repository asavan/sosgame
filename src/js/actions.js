function init(game) {
    return {
        "message": game.onMessage,
        "newround": game.onNewRound
    };
}

export default init;
