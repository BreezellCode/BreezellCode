/** The little pictures of icon sets, on a field of 16 by 16. */
export interface Stroke {
	readonly d: string;
	readonly fill?: string;
	readonly line?: string;
	readonly w?: number;
}
const GREEN = '#4EA72E';
const YELLOW = '#F2B800';
const RED = '#E0403F';
const GREY = '#8A8F98';
const DARK = '#3B3F46';
const BLUE = '#3A7BD5';
const dot = (color: string, r = 6): Stroke => ({ d: `M8 ${8 - r}a${r} ${r} 0 1 0 0 ${2 * r}a${r} ${r} 0 0 0 0-${2 * r}z`, fill: color });
const arrow = (color: string, turn: number): Stroke[] => {
	const points = [
		[8, 2],
		[13.5, 8],
		[10, 8],
		[10, 14],
		[6, 14],
		[6, 8],
		[2.5, 8],
	];
	const angle = (turn * Math.PI) / 180;
	return [
		{
			d: `M${points
				.map(([x, y]) => {
					const dx = x - 8;
					const dy = y - 8;
					return `${(8 + dx * Math.cos(angle) - dy * Math.sin(angle)).toFixed(2)} ${(8 + dx * Math.sin(angle) + dy * Math.cos(angle)).toFixed(2)}`;
				})
				.join('L')}z`,
			fill: color,
		},
	];
};
const mark = (path: string, width = 2, line = '#FFFFFF'): Stroke => ({ d: path, line, w: width });
const CHECK = 'M5 8.200l2.200 2.300L11 6';
const CROSS = 'M5.600 5.600l4.800 4.800M10.400 5.600l-4.800 4.800';
const EXCLAMATION = 'M8 4.500v4.300M8 11.200v.1';
const flag = (color: string): Stroke[] => [
	{ d: 'M4 2v12', line: DARK, w: 1.4 },
	{ d: 'M4.700 2.500h8l-2 2.700 2 2.800h-8z', fill: color },
];
const rhomb = (color: string): Stroke => ({ d: 'M8 1.500L14.500 8 8 14.500 1.500 8z', fill: color });
const triangle = (color: string): Stroke => ({ d: 'M8 2l6.500 11.500h-13z', fill: color });
const bars = (count: number): Stroke[] =>
	[0, 1, 2, 3].map(i => ({ d: `M${2 + i * 3.2} ${11 - i * 2.8}h2.400V14h-2.400z`, fill: i < count ? BLUE : '#C9CDD3' }));
const pie = (quarters: number): Stroke[] => [
	{ ...dot('#FFFFFF'), line: DARK, w: 1.2 },
	...(quarters >= 4
		? [dot(DARK)]
		: quarters
			? [{ d: `M8 8V2A6 6 0 ${quarters > 2 ? 1 : 0} 1 ${['', '14 8', '8 14', '2 8'][quarters]}z`, fill: DARK }]
			: []),
];
const STAR = 'M8 1.700l1.900 4 4.400.5-3.300 3 .9 4.300L8 11.300l-3.900 2.200.9-4.300-3.300-3 4.400-.5z';
const star = (fill: number): Stroke[] => [
	{ d: STAR, fill: fill ? YELLOW : '#FFFFFF', line: '#C99700', w: 1 },
	...(fill === 1 ? [{ d: 'M8 1.700l1.900 4 4.400.5-3.300 3 .9 4.300L8 11.300z', fill: '#FFFFFF', line: '#C99700', w: 1 }] : []),
];
const boxes = (count: number): Stroke[] =>
	[0, 1, 2, 3].map(i => ({
		d: `M${i % 2 ? 8.5 : 2} ${i < 2 ? 2 : 8.5}h5.500v5.500h-5.500z`,
		fill: [2, 3, 0, 1].indexOf(i) < count ? BLUE : '#C9CDD3',
	}));
const SETS: Record<string, Stroke[][]> = {
	'3Arrows': [arrow(RED, 180), arrow(YELLOW, 90), arrow(GREEN, 0)],
	'3ArrowsGray': [arrow(GREY, 180), arrow(GREY, 90), arrow(GREY, 0)],
	'4Arrows': [arrow(RED, 180), arrow(YELLOW, 135), arrow(YELLOW, 45), arrow(GREEN, 0)],
	'4ArrowsGray': [180, 135, 45, 0].map(t => arrow(GREY, t)),
	'5Arrows': [arrow(RED, 180), arrow(YELLOW, 135), arrow(YELLOW, 90), arrow(YELLOW, 45), arrow(GREEN, 0)],
	'5ArrowsGray': [180, 135, 90, 45, 0].map(t => arrow(GREY, t)),
	'3TrafficLights1': [[dot(RED)], [dot(YELLOW)], [dot(GREEN)]],
	'3TrafficLights2': [RED, YELLOW, GREEN].map(c => [{ d: 'M1.500 1.500h13v13h-13z', fill: DARK }, dot(c, 5)]),
	'4TrafficLights': [DARK, RED, YELLOW, GREEN].map(c => [dot(c)]),
	'4RedToBlack': [DARK, GREY, '#F2A3A3', RED].map(c => [dot(c)]),
	'3Signs': [[rhomb(RED)], [triangle(YELLOW)], [dot(GREEN)]],
	'3Symbols': [
		[dot(RED, 6.5), mark(CROSS)],
		[dot(YELLOW, 6.5), mark(EXCLAMATION)],
		[dot(GREEN, 6.5), mark(CHECK)],
	],
	'3Symbols2': [
		[mark('M3.500 3.500l9 9M12.500 3.500l-9 9', 2.4, RED)],
		[mark('M8 2.500v7M8 13v.2', 2.4, YELLOW)],
		[mark('M2.500 8.500l3.700 3.800L13.500 4', 2.4, GREEN)],
	],
	'3Flags': [flag(RED), flag(YELLOW), flag(GREEN)],
	'4Rating': [1, 2, 3, 4].map(bars),
	'5Rating': [0, 1, 2, 3, 4].map(bars),
	'5Quarters': [4, 3, 2, 1, 0].map(pie),
	'3Stars': [star(0), star(1), star(2)],
	'3Triangles': [
		[{ d: 'M2 4.500h12l-6 7z', fill: RED }],
		[{ d: 'M2 6.500h12v3H2z', fill: YELLOW }],
		[{ d: 'M2 11.500h12l-6-7z', fill: GREEN }],
	],
	'5Boxes': [0, 1, 2, 3, 4].map(boxes),
	NoIcons: [],
};
export const ICON_SETS = Object.keys(SETS).filter(k => k !== 'NoIcons');
export const iconOf = (set: string, n: number): readonly Stroke[] => SETS[set]?.[n] ?? [];
export const iconSvg = (set: string, n: number): string =>
	iconOf(set, n)
		.map(
			s =>
				`<path d="${s.d}" fill="${s.fill ?? 'none'}"${s.line ? ` stroke="${s.line}" stroke-width="${s.w ?? 1}" stroke-linecap="round" stroke-linejoin="round"` : ''}/>`,
		)
		.join('');
