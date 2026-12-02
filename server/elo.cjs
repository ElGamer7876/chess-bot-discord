function ratingChange(elo, opponentElo, score, played) {
    const factor = played < 8 ? 80 : played < 20 ? 48 : 32;
    const expected = 1 / (1 + 10 ** ((opponentElo - elo) / 400));
    const change = factor * (score - expected);
    return Math.sign(change) * Math.round(Math.abs(change)) || 0;
}

module.exports = { ratingChange };
