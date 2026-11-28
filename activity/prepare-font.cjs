const { readFileSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const { brotliDecompressSync } = require('node:zlib');

const font = brotliDecompressSync(readFileSync(join(__dirname, 'Manrope.ttf.br')));
writeFileSync(join(__dirname, '../public/assets/Manrope.ttf'), font);
