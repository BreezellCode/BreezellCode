import { i16, u16, u8 } from './doc-bytes';
import { borderAt, oldBorderAt, oldShadingOf, putIfSet, shadingAt } from './doc-colors';
import { XmlAttributes, Props } from './docx-props';

export const ALIGNMENTS = [
	'left',
	'center',
	'right',
	'both',
	'distribute',
	'mediumKashida',
	'left',
	'highKashida',
	'lowKashida',
	'thaiDistribute',
];
const PARAGRAPH_SWITCHES: Record<number, string> = {
	0x2405: 'keepLines',
	0x2406: 'keepNext',
	0x2407: 'pageBreakBefore',
	0x240c: 'suppressLineNumbers',
	0x242a: 'suppressAutoHyphens',
	0x2431: 'widowControl',
	0x2433: 'kinsoku',
	0x2434: 'wordWrap',
	0x2435: 'overflowPunct',
	0x2436: 'topLinePunct',
	0x2437: 'autoSpaceDE',
	0x2438: 'autoSpaceDN',
	0x2441: 'bidi',
	0x2447: 'snapToGrid',
	0x2448: 'adjustRightInd',
	0x246d: 'contextualSpacing',
	0x2470: 'mirrorIndents',
};
const OLD_BORDER_SIDES: Record<number, string> = {
	0x6424: 'top',
	0x6425: 'left',
	0x6426: 'bottom',
	0x6427: 'right',
	0x6428: 'between',
	0x6629: 'bar',
};
const BORDER_SIDES: Record<number, string> = {
	0xc64e: 'top',
	0xc64f: 'left',
	0xc650: 'bottom',
	0xc651: 'right',
	0xc652: 'between',
	0xc653: 'bar',
};
const extend = (target: Props, key: string, more: XmlAttributes): void => {
	target[key] = { ...(target[key] as XmlAttributes | undefined), ...more };
};

/** One change to a paragraph. `numberings`: those of the new document by their numbers in the old one. */
export function changeParagraph(code: number, operand: Buffer, target: Props, numberings: ReadonlyMap<number, number>): void {
	const value = i16(operand, 0);
	const setFirstLine = (unit: string) =>
		extend(
			target,
			'ind',
			value < 0
				? { [`firstLine${unit}`]: undefined, [`hanging${unit}`]: -value }
				: { [`hanging${unit}`]: undefined, [`firstLine${unit}`]: value },
		);
	if (PARAGRAPH_SWITCHES[code]) {
		target[PARAGRAPH_SWITCHES[code]] = operand[0] ? {} : { val: 0 };
		return;
	}
	if (OLD_BORDER_SIDES[code]) {
		putIfSet(target, `pBdr/${OLD_BORDER_SIDES[code]}`, oldBorderAt(operand, 0));
		return;
	}
	if (BORDER_SIDES[code]) {
		putIfSet(target, `pBdr/${BORDER_SIDES[code]}`, borderAt(operand, 0));
		return;
	}
	switch (code) {
		case 0x2403:
		case 0x2461:
			target.jc = { val: ALIGNMENTS[operand[0]] ?? 'left' };
			break;
		case 0x260a:
			target['numPr/ilvl'] = { val: Math.min(8, operand[0]) };
			break;
		case 0x460b: {
			const listIndex = u16(operand, 0);
			if (listIndex !== 0x7ff) {
				target['numPr/numId'] = { val: numberings.get(listIndex) ?? 0 };
			}
			break;
		}
		case 0x2640:
			target.outlineLvl = { val: Math.min(9, operand[0]) };
			break;
		case 0x840f:
		case 0x845e:
			extend(target, 'ind', { left: value });
			break;
		case 0x840e:
		case 0x845d:
			extend(target, 'ind', { right: value });
			break;
		case 0x8411:
		case 0x8460:
			setFirstLine('');
			break;
		case 0x4456:
			extend(target, 'ind', { leftChars: value });
			break;
		case 0x4455:
			extend(target, 'ind', { rightChars: value });
			break;
		case 0x4457:
			setFirstLine('Chars');
			break;
		case 0x4610:
		case 0x465f:
			extend(target, 'ind', { left: Math.max(0, +((target.ind as XmlAttributes | undefined)?.left ?? 0) + value) });
			break;
		case 0x6412: {
			const isMultiple = u16(operand, 2) === 1;
			if (value) {
				extend(target, 'spacing', { line: Math.abs(value), lineRule: isMultiple ? 'auto' : value < 0 ? 'exact' : 'atLeast' });
			}
			break;
		}
		case 0xa413:
			extend(target, 'spacing', { before: u16(operand, 0) });
			break;
		case 0xa414:
			extend(target, 'spacing', { after: u16(operand, 0) });
			break;
		case 0x4458:
			extend(target, 'spacing', { beforeLines: value });
			break;
		case 0x4459:
			extend(target, 'spacing', { afterLines: value });
			break;
		case 0x245b:
			extend(target, 'spacing', { beforeAutospacing: operand[0] });
			break;
		case 0x245c:
			extend(target, 'spacing', { afterAutospacing: operand[0] });
			break;
		case 0x442d:
			putIfSet(target, 'shd', oldShadingOf(u16(operand, 0)));
			break;
		case 0xc64d:
			putIfSet(target, 'shd', shadingAt(operand, 0));
			break;
		case 0xc60d:
			changeTabs(operand, 2, target);
			break;
		case 0xc615:
			changeTabs(operand, 4, target);
			break;
		case 0x4439:
			target.textAlignment = { val: ['top', 'center', 'baseline', 'bottom', 'auto'][value] ?? 'auto' };
			break;
		default:
			changeFrame(code, operand, target);
	}
}
/** Tab stops: first those that go, with `deletedSize` bytes for each, then those that come. */
function changeTabs(operand: Buffer, deletedSize: number, target: Props): void {
	let offset = 1;
	const deletedCount = operand[0];
	for (let index = 0; index < deletedCount; index++) {
		const position = i16(operand, offset + index * 2);
		target[`tabs/${position}`] = { val: 'clear', pos: position };
	}
	offset += deletedCount * deletedSize;
	const addedCount = u8(operand, offset++);
	for (let index = 0; index < addedCount; index++) {
		const position = i16(operand, offset + index * 2);
		const descriptor = u8(operand, offset + addedCount * 2 + index);
		target[`tabs/${position}`] = {
			val: ['left', 'center', 'right', 'decimal', 'bar', 'left', 'num'][descriptor & 7] ?? 'left',
			leader: [undefined, 'dot', 'hyphen', 'underscore', 'heavy', 'middleDot'][(descriptor >> 3) & 7],
			pos: position,
		};
	}
}
/** A paragraph in a frame of its own, or its first letter over some lines. */
function changeFrame(code: number, operand: Buffer, target: Props): void {
	const value = i16(operand, 0);
	switch (code) {
		case 0x8418:
			extend(
				target,
				'framePr',
				[0, -4, -8, -12, -16].includes(value)
					? { xAlign: ['left', 'center', 'right', 'inside', 'outside'][value / -4], x: undefined }
					: { x: value, xAlign: undefined },
			);
			break;
		case 0x8419:
			extend(
				target,
				'framePr',
				[-4, -8, -12, -16, -20].includes(value)
					? { yAlign: ['top', 'center', 'bottom', 'inside', 'outside'][value / -4 - 1], y: undefined }
					: { y: value, yAlign: undefined },
			);
			break;
		case 0x841a:
			extend(target, 'framePr', { w: value || undefined });
			break;
		case 0x442b:
			extend(target, 'framePr', {
				h: u16(operand, 0) & 0x7fff || undefined,
				hRule: u16(operand, 0) & 0x7fff ? (u16(operand, 0) & 0x8000 ? 'atLeast' : 'exact') : undefined,
			});
			break;
		case 0x842f:
			extend(target, 'framePr', { hSpace: Math.max(0, value) });
			break;
		case 0x842e:
			extend(target, 'framePr', { vSpace: Math.max(0, value) });
			break;
		case 0x2423:
			extend(target, 'framePr', { wrap: ['auto', 'notBeside', 'around', 'none', 'tight', 'through'][operand[0]] ?? 'auto' });
			break;
		case 0x261b:
			extend(target, 'framePr', {
				vAnchor: ['margin', 'page', 'text'][(operand[0] >> 4) & 3],
				hAnchor: ['text', 'margin', 'page'][(operand[0] >> 6) & 3],
			});
			break;
		case 0x442c: {
			const drop = operand[0] & 7;
			if (drop) {
				extend(target, 'framePr', { dropCap: drop === 1 ? 'drop' : 'margin', lines: Math.max(1, Math.min(10, operand[0] >> 3)) });
			}
			break;
		}
	}
}
