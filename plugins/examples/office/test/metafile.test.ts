import assert from 'node:assert/strict';
import { test } from 'node:test';
import { metafileToSvg } from '../src/core/metafile';

test('an old Windows picture becomes a drawing with its place, color and line', () => {
	const file = Buffer.from(
		'd7cdc69a000000000000a00fd007a00500000000c15a010009000003280000000100070000000000050000000b0200000000050000000c02c800900107000000fc020000cc6633000000040000002d010000070000001b04be0086010a000a00030000000000',
		'hex',
	);
	const svg = metafileToSvg(file) ?? '';
	assert.match(svg, /viewBox="0 0 4000 2000"/);
	assert.match(svg, /<path d="M100 100L3900 100L3900 1900L100 1900Z" fill="#cc6633" fill-rule="evenodd" stroke="#000000"/);
	assert.equal(metafileToSvg(file.subarray(0, 60)), undefined);
});
