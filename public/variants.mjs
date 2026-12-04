export const variants = {
    standard: { name: 'Standard', rules: 'chess', description: '' },
    chess960: { name: 'Chess960', rules: 'chess', pgn: 'Chess960', description: 'The back rank is randomized. Bishops start on opposite colors and the king starts between the rooks.' },
    crazyhouse: { name: 'Crazyhouse', rules: 'crazyhouse', description: 'Captured pieces go into your pocket and can be placed on the board as a move.' },
    kingofthehill: { name: 'King of the Hill', rules: 'kingofthehill', description: 'Move your king onto d4, e4, d5 or e5 to win.' },
    '3check': { name: 'Three-Check', rules: '3check', description: 'Deliver three checks to win. Checkmate also wins.' },
    giveaway: { name: 'Giveaway (Antichess)', rules: 'antichess', description: 'Captures are mandatory. Win by losing all your pieces or having no legal moves.' },
    atomic: { name: 'Atomic', rules: 'atomic', description: 'Captures explode. Win by exploding the opposing king or checkmating it.' },
    horde: { name: 'Horde', rules: 'horde', description: 'White has a horde of pawns. Black must capture all white pieces, while White tries to checkmate.' },
    racingkings: { name: 'Racing Kings', rules: 'racingkings', description: 'Race your king to the eighth rank. Giving check is illegal.' },
    duck: { name: 'Duck Chess', rules: 'duck', pgn: 'Duck', description: 'Move a piece, then move the duck to a different empty square. Capture the other king to win.' },
    nocastling: { name: 'No Castling', rules: 'nocastling', pgn: 'No Castling', description: 'Standard chess with castling disabled for both players.' },
    torpedo: { name: 'Torpedo', rules: 'torpedo', pgn: 'Torpedo', description: 'Pawns can advance two squares from any rank. En passant applies after any two-square advance.' },
    sideways: { name: 'Sideways Pawns', rules: 'sideways', pgn: 'Sideways Pawns', description: 'Pawns can also move one square sideways to an empty square. Captures stay diagonal.' },
    shatranj: { name: 'Shatranj', rules: 'shatranj', pgn: 'Shatranj', promotion: 'q', description: 'Ferzes move one diagonal square and alfils jump two. Pawns promote to ferzes. Stalemate or a bare king usually loses.' },
    chaturanga: { name: 'Chaturanga', rules: 'chaturanga', pgn: 'Chaturanga', promotion: 'q', description: 'Ferzes move one diagonal square and alfils jump two. Pawns advance one square and promote to ferzes. Checkmate or stalemate wins.' },
    hoppelpoppel: { name: 'Hoppel-Poppel', rules: 'hoppelpoppel', pgn: 'Hoppel-Poppel', description: 'Knights capture like bishops and bishops capture like knights. Their quiet moves stay the same.' },
};

export const variantName = variant => variants[variant]?.name || variants.standard.name;
