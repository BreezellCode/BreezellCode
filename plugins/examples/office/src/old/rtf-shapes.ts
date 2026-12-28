import { dibToPng } from '../core/legacy';
import { Drawing, EMU_PER_TWIP, fadeOf, freeLine, Place, placementOf, wrapOf } from './drawing-layer';
import { placeableWmf } from './pictures';
import { hexByte } from './rtf-props';
import type { Picture, Shape } from './rtf-state';
import { shapeName } from './word-names';

/** How large a picture wants to be, in twips. */
export function wantedSize({ kind, numbers }: Picture): [width: number, height: number] {
	const isPixels = /^(pngblip|jpegblip|dibitmap)$/.test(kind);
	const lengthOf = (axis: string) =>
		numbers[`pic${axis}goal`] || Math.round((numbers[`pic${axis}`] ?? 0) * (isPixels ? 15 : 1440 / 2540)) || 1440;
	return [lengthOf('w'), lengthOf('h')];
}
/** The picture in a form that Word shows. */
export function pictureBytes(picture: Picture, width: number, height: number): Buffer | undefined {
	const bytes = picture.bytes ?? Buffer.from(picture.hex.join('').replace(/[^0-9a-f]+/gi, ''), 'hex');
	return picture.kind === 'dibitmap'
		? dibToPng(bytes)
		: picture.kind === 'wmetafile'
			? placeableWmf(bytes, width / 20, height / 20)
			: bytes;
}
/** What is cut off on the left, at the top, on the right and at the bottom, as shares of the picture. */
export function croppedShares({ numbers }: Picture, width: number, height: number): number[] {
	return [
		['l', width],
		['t', height],
		['r', width],
		['b', height],
	]
		.map(([edge, length]) => (numbers[`piccrop${edge}`] ?? 0) / (length as number))
		.map(share => (Math.abs(share) < 0.99 ? share : 0));
}
/** Where a shape lies and how large it is, in EMU. */
export function boxOf({ numbers }: Shape): { x: number; y: number; width: number; height: number } {
	return {
		x: (numbers.left ?? 0) * EMU_PER_TWIP,
		y: (numbers.top ?? 0) * EMU_PER_TWIP,
		width: (numbers.w ?? (numbers.right ?? 0) - (numbers.left ?? 0)) * EMU_PER_TWIP,
		height: (numbers.h ?? (numbers.bottom ?? 0) - (numbers.top ?? 0)) * EMU_PER_TWIP,
	};
}
/** From where the place of a shape is counted, and how text runs around it. `isBrief`: LibreOffice wrote the file. */
export function placeOf(shape: Shape, isBrief: boolean): Place {
	const { numbers, settings } = shape;
	const isGroup = !!shape.children;
	const { x, y } = boxOf(shape);
	const numberOf = (name: string) => +(settings[name] ?? 0) || 0;
	const numberIfSet = (name: string) => (settings[name] === undefined ? undefined : numberOf(name));
	const wrap = numbers.wr ?? 3;
	return {
		...placementOf(
			isGroup ? 0 : numberOf('posh'),
			isBrief && numberIfSet('posrelh') === 3 ? 2 : numberIfSet('posrelh'),
			isGroup ? 0 : numberOf('posv'),
			numberIfSet('posrelv'),
			x,
			y,
			[['column', 'margin', 'page'][numbers.bx ?? 0], ['paragraph', 'margin', 'page'][numbers.by ?? 0]],
		),
		...wrapOf(wrap, numbers.wrk ?? 0),
		isBehindText: wrap === 3 && (!!numbers.fblwtxt || numberOf('fBehindDocument') === 1),
		margins: ['Left', 'Top', 'Right', 'Bottom'].map((side, index) =>
			(settings[`dxWrapDist${side}`] ?? settings[`dyWrapDist${side}`])
				? numberOf(`${index & 1 ? 'dy' : 'dx'}WrapDist${side}`)
				: [114300, 0, 114300, 0][index],
		),
	};
}
export function drawnShape(shape: Shape): Drawing {
	const numberOf = (name: string, defaultValue = 0) =>
		shape.settings[name] === undefined || Number.isNaN(+shape.settings[name]) ? defaultValue : +shape.settings[name];
	const colorOf = (name: string, defaultColor: string) =>
		shape.settings[name] === undefined
			? defaultColor
			: [numberOf(name), numberOf(name) >> 8, numberOf(name) >> 16].map(part => hexByte(part & 255)).join('');
	const rectOf = (prefix: string) =>
		shape.settings[`${prefix}Right`] === undefined
			? undefined
			: ['Left', 'Top', 'Right', 'Bottom'].map(edge => numberOf(prefix + edge));
	const drawn: Drawing = {
		shape: shapeName(numberOf('shapeType', shape.text || shape.numbers.box ? 202 : 1)),
		rect: rectOf('rel'),
		area: rectOf('group'),
		alt: shape.settings.wzDescription,
		turn: Math.trunc(numberOf('rotation') / 65536),
		flip: `${numberOf('fFlipH') ? 'h' : ''}${numberOf('fFlipV') ? 'v' : ''}`,
	};
	if (shape.children) {
		drawn.children = shape.children.map(child => drawnShape(child));
		return drawn;
	}
	if (shape.picture) {
		drawn.picture = shape.picture;
		drawn.cut = ['Left', 'Top', 'Right', 'Bottom'].map(edge => Math.round((numberOf(`cropFrom${edge}`) / 65536) * 1e5));
		return drawn;
	}
	if ([0, 4095].includes(numberOf('shapeType', 1))) {
		drawn.path = outlineOf(shape, numberOf);
	}
	if (numberOf('fFilled', 1) && shape.settings.fillOpacity !== '0') {
		drawn.fill = colorOf('fillColor', 'FFFFFF');
		if (numberOf('fillType') > 3 && numberOf('fillType') < 9) {
			drawn.fade = fadeOf(drawn.fill, colorOf('fillBackColor', 'FFFFFF'), numberOf('fillAngle') / 65536, numberOf('fillFocus'));
		}
	}
	if (numberOf('fLine', 1)) {
		drawn.lineColor = colorOf('lineColor', '000000');
	}
	if (shape.settings.lineWidth) {
		drawn.lineWidth = numberOf('lineWidth');
	}
	drawn.padding = [
		numberOf('dxTextLeft', 91440),
		numberOf('dyTextTop', 45720),
		numberOf('dxTextRight', 91440),
		numberOf('dyTextBottom', 45720),
	];
	drawn.isVertical = [1, 3, 5].includes(numberOf('txflTextFlow'));
	drawn.verticalAlign = ['t', 'ctr', 'b', 't', 'ctr', 'b'][numberOf('anchorText')];
	if (shape.settings.gtextUNICODE) {
		drawn.wordArt = { text: shape.settings.gtextUNICODE, font: shape.settings.gtextFont ?? '' };
	} else if (shape.text) {
		drawn.text = shape.text.finish();
	}
	return drawn;
}
/** The line of a shape that is drawn freely. */
function outlineOf(shape: Shape, numberOf: (name: string, defaultValue?: number) => number): string | undefined {
	const listOf = (name: string) =>
		(shape.settings[name] ?? '')
			.split(';')
			.slice(2)
			.map(entry =>
				entry
					.replace(/[()\s]/g, '')
					.split(',')
					.map(Number),
			);
	return freeLine(
		listOf('pVerticies'),
		listOf('pSegmentInfo').map(entry => entry[0]),
		[numberOf('geoLeft'), numberOf('geoTop'), numberOf('geoRight', 21600), numberOf('geoBottom', 21600)],
	);
}
