const assert = require('node:assert/strict');
const { test } = require('node:test');
const { engineFen, fairyVariants, legalEngineMove, normalizeEngineMove } = require('../server/engine-variants.mjs');
const { variants } = require('../public/variants.mjs');
const { variantPosition } = require('../server/variant-rules.mjs');

test('Each two-player variant has an engine mapping', () => {
    assert.deepEqual(Object.keys(fairyVariants).sort(), Object.keys(variants).filter(
        variant => !['standard', 'chess960'].includes(variant)).sort());
});

test('Engine notation translates Duck Chess placement and validates the whole turn', () => {
    const chess = variantPosition('duck', undefined, 'd5');
    assert.match(engineFen(chess, 'duck'), /\/3\*4\//);
    const move = normalizeEngineMove('e2e4,e4d6', 'duck');
    assert.equal(move, 'e2e4@d6');
    assert.equal(legalEngineMove(chess, 'duck', move), move);
    assert.equal(legalEngineMove(chess, 'duck', 'e2e4@d5'), null);
    const capture = variantPosition('duck', '4k3/4R3/8/8/8/8/8/4K3 w - - 0 1');
    assert.equal(legalEngineMove(capture, 'duck', 'e7e8@a3'), 'e7e8');
});

test('Engine moves are checked against drops and the actual rules of the variant', () => {
    const pocket = variantPosition('crazyhouse', 'k7/8/8/8/8/8/8/4K3[N] w - - 0 1');
    assert.equal(legalEngineMove(pocket, 'crazyhouse', normalizeEngineMove('n@f3', 'crazyhouse')), 'N@f3');
    assert.equal(legalEngineMove(pocket, 'crazyhouse', 'Q@f3'), null);
    const start = variantPosition('shatranj');
    assert.equal(legalEngineMove(start, 'shatranj', 'd2d4'), null);
    assert.equal(legalEngineMove(start, 'shatranj', 'c1e3'), 'c1e3');
});
