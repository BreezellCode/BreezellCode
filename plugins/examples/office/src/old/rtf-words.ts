import type { XmlAttributes, Props } from './docx-props';
import type { Cell } from './docx-table';
import type { Rtf } from './rtf';
import { ASIAN_CODE_PAGES, CHARSETS } from './rtf-fonts';
import { shadingOf } from './rtf-props';
import { GroupState, newLetters, newParagraph, newSection } from './rtf-state';
import { languageCode, HIGHLIGHT_NAMES, numberFormat, shadingPattern } from './word-names';

export type WordHandler = (reader: Rtf, state: GroupState, value: number | undefined) => void;

/** What the words of the format do; those of no use here are missing. */
export const WORDS: Record<string, WordHandler> = {};
/** Words that only differ in what they stand for: `word:meaning`, or `word` alone for itself. */
const define = (words: string, handlerFor: (meaning: string) => WordHandler): void => {
	for (const entry of words.split(' ')) {
		const [word, meaning] = entry.split(':');
		WORDS[word] = handlerFor(meaning ?? word);
	}
};
const putOrRemove = (target: Props, key: string, attributes: XmlAttributes | undefined): void => {
	if (attributes) {
		target[key] = attributes;
	} else {
		delete target[key];
	}
};
const colorOf = (reader: Rtf, index: number | undefined): string => reader.colors[index ?? 0] ?? 'auto';
// letters
define(
	'b i strike striked:dstrike outl:outline shad:shadow scaps:smallCaps caps v:vanish impr:imprint embo:emboss ab:bCs ai:iCs noproof:noProof webhidden:webHidden',
	property => (_, state, value) => putOrRemove(state.letters.props, property, value === 0 ? undefined : {}),
);
define(
	'ul:single uld:dotted uldash:dash uldashd:dotDash uldashdd:dotDotDash uldb:double ulhwave:wavyHeavy ulldash:dashLong ulth:thick ulthd:dottedHeavy ulthdash:dashedHeavy ulthdashd:dashDotHeavy ulthdashdd:dashDotDotHeavy ulthldash:dashLongHeavy ululdbwave:wavyDouble ulw:words ulwave:wave ulnone:',
	line => (_, state, value) =>
		putOrRemove(
			state.letters.props,
			'u',
			value === 0 || !line ? undefined : { ...(state.letters.props.u as XmlAttributes | undefined), val: line },
		),
);
define('aul:single auld:dotted auldb:double aulw:words', line => (_, state, value) => {
	if (state.letters.script) {
		putOrRemove(state.letters.props, 'u', value === 0 ? undefined : { val: line });
	}
}); // LibreOffice underlines East Asian letters this way
define('froman:roman fswiss:swiss fmodern:modern fscript:script fdecor:decorative', family => reader => {
	if (reader.openFont) {
		reader.openFont.family = family;
	}
});
define(
	'super:superscript sub:subscript nosupersub:',
	position => (_, state, value) =>
		putOrRemove(state.letters.props, 'vertAlign', value === 0 || !position ? undefined : { val: position }),
);
define(
	'accnone: accdot:dot acccomma:comma acccircle:circle accunderdot:underDot',
	mark => (_, state, value) => putOrRemove(state.letters.props, 'em', value === 0 || !mark ? undefined : { val: mark }),
);
define('loch:1 hich:2 dbch:3', kind => (_, state) => {
	state.letters.script = +kind;
});
define('lang:val langfe:eastAsia', script => (_, state, value) => {
	const languageTag = languageCode(value ?? 0);
	if (languageTag) {
		state.letters.props.lang = { ...(state.letters.props.lang as XmlAttributes | undefined), [script]: languageTag };
	}
});
define('revised:ins deleted:del', change => (_, state, value) => {
	state.letters.revision[change as 'ins' | 'del'] = value !== 0;
});
define('revauth:who revdttm:when revauthdel:gone revdttmdel:at', field => (_, state, value) => {
	state.letters.revision[field as 'who' | 'when' | 'gone' | 'at'] = value ?? 0;
});
Object.assign(WORDS, {
	plain: (_, state) => {
		state.letters = newLetters(24);
	},
	rtlch: (_, state) => {
		state.letters.isRightToLeft = true;
		state.letters.script = 0;
	},
	ltrch: (_, state) => {
		state.letters.isRightToLeft = false;
		state.letters.script = 0;
	},
	f: (reader, state, value = 0) => {
		if (state.listOf === 'fonts') {
			reader.openFont = { name: '' };
			reader.fonts.all.set(value, reader.openFont);
			return;
		}
		const letters = state.letters;
		if (state.level && reader.fonts.all.get(value)?.isSymbols) {
			letters.script = 0;
		}
		if (letters.script === 0) {
			letters.font = value;
			letters.latin = letters.high = undefined;
			if (reader.fonts.all.get(value)?.isAsian) {
				letters.asia = value;
			}
		} else {
			letters[(['', 'latin', 'high', 'asia'] as const)[letters.script] as 'latin'] = value;
		}
	},
	af: (_, state, value) => {
		state.letters[(['complex', 'latin', 'high', 'asia'] as const)[state.letters.script]] = value ?? 0;
	},
	fcharset: (reader, _, value = 0) => {
		if (reader.openFont) {
			reader.openFont.charset = value;
			reader.openFont.codePage = CHARSETS[value];
			reader.openFont.isSymbols = value === 2;
			reader.openFont.isAsian = ASIAN_CODE_PAGES.has(CHARSETS[value]);
		}
	},
	cpg: (reader, _, value = 0) => {
		if (reader.openFont && !reader.openFont.isSymbols && value) {
			reader.openFont.codePage = value;
			reader.openFont.isAsian = ASIAN_CODE_PAGES.has(value);
		}
	},
	fprq: (reader, _, value) => {
		if (reader.openFont && value) {
			reader.openFont.fixed = value === 1;
		}
	},
	fs: (_, state, value = 24) => {
		if (value > 0) {
			state.letters.props.sz = { val: Math.min(3276, value) };
		}
	},
	afs: (_, state, value = 24) => {
		if (value > 0) {
			state.letters.props.szCs = { val: Math.min(3276, value) };
		}
	},
	cf: (reader, state, value) => {
		const rgb = colorOf(reader, value);
		putOrRemove(state.letters.props, 'color', rgb === 'auto' ? undefined : { val: rgb });
	},
	ulc: (reader, state, value) => {
		const rgb = colorOf(reader, value);
		if (state.letters.props.u && rgb !== 'auto') {
			state.letters.props.u = { ...(state.letters.props.u as XmlAttributes), color: rgb };
		}
	},
	highlight: (reader, state, value) => {
		const rgb = colorOf(reader, value);
		const marker = HIGHLIGHT_NAMES[rgb];
		putOrRemove(state.letters.props, 'highlight', marker ? { val: marker } : undefined);
		if (!marker && rgb !== 'auto') {
			state.letters.shade.fill = rgb;
		}
	},
	up: (_, state, value = 6) => putOrRemove(state.letters.props, 'position', value ? { val: value } : undefined),
	dn: (_, state, value = 6) => putOrRemove(state.letters.props, 'position', value ? { val: -value } : undefined),
	expndtw: (_, state, value) => putOrRemove(state.letters.props, 'spacing', value ? { val: value } : undefined),
	expnd: (_, state, value) => putOrRemove(state.letters.props, 'spacing', value ? { val: value * 5 } : undefined),
	kerning: (_, state, value) => putOrRemove(state.letters.props, 'kern', value && value > 0 ? { val: Math.min(3276, value) } : undefined),
	charscalex: (_, state, value = 100) =>
		putOrRemove(state.letters.props, 'w', value > 0 && value <= 600 && value !== 100 ? { val: value } : undefined),
	chcfpat: (reader, state, value) => {
		state.letters.shade.color = colorOf(reader, value);
	},
	chshdng: (_, state, value = 0) => {
		state.letters.shade.val = shadingPattern(value / 100);
	},
	chbrdr: (reader, state) => {
		state.letters.props.bdr = { val: 'nil', sz: 4, space: 0, color: 'auto' };
		reader.openBorder = { to: state.letters.props, keys: ['bdr'] };
	},
	cs: (reader, state, value = 0) => {
		if (reader.openStyle) {
			reader.openStyle.number = value;
			reader.openStyle.type = 'character';
			state.letters = newLetters();
		} else {
			state.letters.style = value;
		}
	},
} satisfies Record<string, WordHandler>);
define('cb chcbpat', () => (reader, state, value) => {
	const rgb = colorOf(reader, value);
	if (rgb === 'auto') {
		delete state.letters.shade.fill;
	} else {
		state.letters.shade.fill = rgb;
	}
});
// paragraphs
define('fi sb sa sl slmult sbauto saauto lisb lisa cufi culi curi lin rin', word => (_, state, value) => {
	state.paragraph.lengths[word] = value ?? 0;
});
define('li ri', word => (_, state, value) => {
	state.paragraph.lengths[word] = value ?? 0;
	delete state.paragraph.lengths[`${word}n`];
});
define(
	'ql:left qc:center qr:right qj:both qd:distribute qt:thaiDistribute',
	alignment => (_, state) => putOrRemove(state.paragraph.props, 'jc', alignment === 'left' ? undefined : { val: alignment }),
);
define(
	'keep:keepLines keepn:keepNext pagebb:pageBreakBefore noline:suppressLineNumbers contextualspace:contextualSpacing indmirror:mirrorIndents rtlpar:bidi aspalpha:autoSpaceDE aspnum:autoSpaceDN toplinepunct:topLinePunct adjustright:adjustRightInd widctlpar:widowControl',
	property => (_, state, value) => putOrRemove(state.paragraph.props, property, value === 0 ? undefined : {}),
);
define(
	'nowidctlpar:widowControl nosnaplinegrid:snapToGrid nocwrap:kinsoku nowwrap:wordWrap nooverflow:overflowPunct',
	property => (_, state) => {
		state.paragraph.props[property] = { val: 0 };
	},
);
define(
	'faauto:auto fahang:top facenter:center faroman:baseline favar:bottom',
	alignment => (_, state) => putOrRemove(state.paragraph.props, 'textAlignment', alignment === 'auto' ? undefined : { val: alignment }),
);
define('tqr:right tqc:center tqdec:decimal', alignment => (_, state) => {
	state.paragraph.tab = { ...state.paragraph.tab, val: alignment };
});
define('tldot:dot tlmdot:middleDot tlhyph:hyphen tlul:underscore tlth:heavy tleq:underscore', leader => (_, state) => {
	state.paragraph.tab = { ...state.paragraph.tab, leader };
});
define('tx tb', word => (_, state, position = 0) => {
	position = Math.max(-31680, Math.min(31680, position));
	state.paragraph.props[`tabs/${position}`] = { val: word === 'tb' ? 'bar' : 'left', ...state.paragraph.tab, pos: position };
	state.paragraph.tab = {};
});
define('cbpat:fill cfpat:color', part => (reader, state, value) => {
	const rgb = colorOf(reader, value);
	if (part === 'fill' && rgb === 'auto') {
		delete state.paragraph.shade.fill;
	} else {
		state.paragraph.shade[part] = rgb;
	}
});
define(
	'phmrg:hAnchor/margin phpg:hAnchor/page phcol:hAnchor/text pvmrg:vAnchor/margin pvpg:vAnchor/page pvpara:vAnchor/text posxl:xAlign/left posxc:xAlign/center posxr:xAlign/right posxi:xAlign/inside posxo:xAlign/outside posyt:yAlign/top posyc:yAlign/center posyb:yAlign/bottom posyin:yAlign/inside posyout:yAlign/outside wraparound:wrap/around nowrap:wrap/notBeside',
	setting => (_, state) => {
		const [attribute, place] = setting.split('/');
		state.paragraph.frame[attribute] = place;
	},
);
define('absw:w posx:x posnegx:x posy:y posnegy:y dfrmtxtx:hSpace dfrmtxty:vSpace dropcapli:lines', attribute => (_, state, value) => {
	state.paragraph.frame[attribute] = attribute === 'lines' ? Math.max(1, Math.min(10, value ?? 1)) : value;
});
Object.assign(WORDS, {
	pard: (reader, state) => {
		state.paragraph = newParagraph();
		reader.hasJustEnded = false;
	},
	s: (reader, state, value = 0) => {
		if (reader.openStyle) {
			reader.openStyle.number = value;
		} else {
			reader.applyStyle(value);
			state.paragraph.style = value;
		}
	},
	ls: (reader, state, value = 0) => {
		if (reader.openOverride) {
			reader.openOverride.number = value;
		} else {
			state.paragraph.list = value;
		}
	},
	ilvl: (_, state, value = 0) => {
		state.paragraph.level = Math.max(0, Math.min(8, value));
	},
	intbl: (_, state) => {
		state.paragraph.inTable = true;
	},
	itap: (_, state, value = 1) => {
		state.paragraph.depth = Math.max(0, value);
		if (!state.paragraph.depth) {
			state.paragraph.inTable = false;
		}
	},
	outlinelevel: (_, state, value = 9) =>
		putOrRemove(state.paragraph.props, 'outlineLvl', value < 9 && value >= 0 ? { val: value } : undefined),
	ltrpar: (_, state) => {
		delete state.paragraph.props.bidi;
	},
	hyphpar: (_, state, value) => putOrRemove(state.paragraph.props, 'suppressAutoHyphens', value === 0 ? {} : undefined),
	shading: (_, state, value = 0) => {
		state.paragraph.shade.val = shadingPattern(value / 100);
	},
	absh: (_, state, value) => {
		if (value) {
			state.paragraph.frame.h = Math.abs(value);
			state.paragraph.frame.hRule = value < 0 ? 'exact' : 'atLeast';
		}
	},
	dxfrtext: (_, state, value) => {
		state.paragraph.frame.hSpace = state.paragraph.frame.vSpace = Math.max(0, value ?? 0);
	},
	dropcapt: (_, state, value) => {
		state.paragraph.frame.dropCap = value === 2 ? 'margin' : 'drop';
	},
	sbasedon: (reader, _, value) => {
		if (reader.openStyle && value !== 222) {
			reader.openStyle.based = value;
		}
	},
	snext: (reader, _, value) => {
		if (reader.openStyle) {
			reader.openStyle.next = value;
		}
	},
	slink: (reader, _, value) => {
		if (reader.openStyle) {
			reader.openStyle.link = value;
		}
	},
	ssemihidden: (reader, _, value) => {
		if (reader.openStyle) {
			reader.openStyle.isHidden = value !== 0;
		}
	},
	sqformat: reader => {
		if (reader.openStyle) {
			reader.openStyle.isQuick = true;
		}
	},
	ds: reader => {
		if (reader.openStyle) {
			reader.openStyle.number = -1;
		}
	},
} satisfies Record<string, WordHandler>);
// lines around things
const bordersOf =
	(targetOf: (reader: Rtf, state: GroupState) => Props, keys: string[]): WordHandler =>
	(reader, state) => {
		const target = targetOf(reader, state);
		for (const key of keys) {
			target[key] = { val: 'nil', sz: 4, space: 0, color: 'auto' };
		}
		reader.openBorder = { to: target, keys };
	};
const setBorder = (reader: Rtf, attributes: XmlAttributes): void => {
	const edge = reader.openBorder;
	if (edge) {
		for (const key of edge.keys) {
			edge.to[key] = { ...(edge.to[key] as XmlAttributes), ...attributes };
		}
	}
};
define('brdrt:top brdrl:left brdrb:bottom brdrr:right brdrbtw:between brdrbar:bar', side =>
	bordersOf((_, state) => state.paragraph.props, [`pBdr/${side}`]),
);
WORDS.box = bordersOf(
	(_, state) => state.paragraph.props,
	['top', 'left', 'bottom', 'right'].map(side => `pBdr/${side}`),
);
define('trbrdrt:top trbrdrl:left trbrdrb:bottom trbrdrr:right trbrdrh:insideH trbrdrv:insideV', side =>
	bordersOf(reader => reader.row().tableProps, [`tblBorders/${side}`]),
);
define('clbrdrt:top clbrdrl:left clbrdrb:bottom clbrdrr:right cldglu:tr2bl cldgll:tl2br', side =>
	bordersOf(reader => reader.row().nextCell.props, [`tcBorders/${side}`]),
);
define('pgbrdrt:top pgbrdrl:left pgbrdrb:bottom pgbrdrr:right', side => bordersOf(reader => reader.section.borders, [side]));
define('brdrnil brdrtbl', () => reader => {
	for (const key of reader.openBorder?.keys ?? []) {
		delete reader.openBorder!.to[key];
	}
	reader.openBorder = undefined;
});
define(
	'brdrs:single brdrth:thick brdrdb:double brdrdot:dotted brdrdash:dashed brdrhair:single brdrdashsm:dashSmallGap brdrdashd:dotDash brdrdashdd:dotDotDash brdrtriple:triple brdrtnthsg:thickThinSmallGap brdrthtnsg:thinThickSmallGap brdrtnthtnsg:thinThickThinSmallGap brdrtnthmg:thickThinMediumGap brdrthtnmg:thinThickMediumGap brdrtnthtnmg:thinThickThinMediumGap brdrtnthlg:thickThinLargeGap brdrthtnlg:thinThickLargeGap brdrtnthtnlg:thinThickThinLargeGap brdrwavy:wave brdrwavydb:doubleWave brdrdashdotstr:dashDotStroked brdremboss:threeDEmboss brdrengrave:threeDEngrave brdroutset:outset brdrinset:inset brdrnone:nil',
	style => reader => setBorder(reader, { val: style }),
);
Object.assign(WORDS, {
	brdrw: (reader, _, value = 10) => setBorder(reader, { sz: Math.max(2, Math.min(96, Math.round(value * 0.4))) }),
	brsp: (reader, _, value = 0) => setBorder(reader, { space: Math.max(0, Math.min(31, Math.round(value / 20))) }),
	brdrcf: (reader, _, value) => setBorder(reader, { color: colorOf(reader, value) }),
	brdrsh: reader => setBorder(reader, { val: 'single', shadow: 1 }),
} satisfies Record<string, WordHandler>);
// tables
define(
	'trqc:center trqr:right trql:',
	alignment => reader => putOrRemove(reader.row().tableProps, 'jc', alignment ? { val: alignment } : undefined),
);
define('trkeep:cantSplit trhdr:tblHeader', property => reader => {
	reader.row().rowProps[property] = {};
});
define('trpaddl:left trpaddt:top trpaddb:bottom trpaddr:right', side => (reader, _, value) => {
	reader.row().tableProps[`tblCellMar/${side}`] = { w: Math.max(0, value ?? 0), type: 'dxa' };
});
define('clpadt:left clpadl:top clpadb:bottom clpadr:right', side => (reader, _, value) => {
	reader.row().nextCell.props[`tcMar/${side}`] = { w: Math.max(0, value ?? 0), type: 'dxa' };
}); // Word has the two first ones the wrong way round, and so has every file
define(
	'clvertalt: clvertalc:center clvertalb:bottom',
	alignment => reader => putOrRemove(reader.row().nextCell.props, 'vAlign', alignment ? { val: alignment } : undefined),
);
define(
	'cltxlrtb: cltxtbrl:tbRl cltxbtlr:btLr cltxlrtbv:lrTbV cltxtbrlv:tbRlV',
	direction => reader => putOrRemove(reader.row().nextCell.props, 'textDirection', direction ? { val: direction } : undefined),
);
define('clvmgf:restart clvmrg:continue', merge => reader => {
	reader.row().nextCell.merge = merge as Cell['merge'];
});
define('clcbpat:fill clcfpat:color', part => (reader, _, value) => {
	reader.row().shade[part] = colorOf(reader, value);
});
define('tbllkhdrrows:32 tbllklastrow:64 tbllkhdrcols:128 tbllklastcol:256 tbllknorowband:512 tbllknocolband:1024', bit => reader => {
	reader.row().lookBits |= +bit;
});
define(
	'tphmrg:horzAnchor/margin tphpg:horzAnchor/page tphcol:horzAnchor/text tpvmrg:vertAnchor/margin tpvpg:vertAnchor/page tpvpara:vertAnchor/text tposxl:tblpXSpec/left tposxc:tblpXSpec/center tposxr:tblpXSpec/right tposxi:tblpXSpec/inside tposxo:tblpXSpec/outside tposyt:tblpYSpec/top tposyc:tblpYSpec/center tposyb:tblpYSpec/bottom',
	setting => reader => {
		const [attribute, place] = setting.split('/');
		const tableProps = reader.row().tableProps;
		tableProps.tblpPr = { ...(tableProps.tblpPr as XmlAttributes | undefined), [attribute]: place };
	},
);
define(
	'tposx:tblpX tposnegx:tblpX tposy:tblpY tposnegy:tblpY tdfrmtxtLeft:leftFromText tdfrmtxtRight:rightFromText tdfrmtxtTop:topFromText tdfrmtxtBottom:bottomFromText',
	attribute => (reader, _, value) => {
		const tableProps = reader.row().tableProps;
		tableProps.tblpPr = { ...(tableProps.tblpPr as XmlAttributes | undefined), [attribute]: value ?? 0 };
	},
);
Object.assign(WORDS, {
	trowd: reader => reader.startRow(),
	tsrowd: reader => reader.startRow(),
	trgaph: (reader, _, value = 0) => {
		reader.row().gap = Math.max(0, value);
	},
	trleft: (reader, _, value = 0) => {
		reader.row().left = value;
	},
	trrh: (reader, _, value) => {
		if (value) {
			reader.row().rowProps.trHeight = { val: Math.abs(value), hRule: value < 0 ? 'exact' : 'atLeast' };
		}
	},
	rtlrow: reader => {
		reader.row().tableProps.bidiVisual = {};
	},
	trautofit: (reader, _, value) => {
		reader.row().tableProps.tblLayout = { type: value ? 'autofit' : 'fixed' };
	},
	tabsnoovrlp: (reader, _, value) => {
		if (value !== 0) {
			reader.row().tableProps.tblOverlap = { val: 'never' };
		}
	},
	ts: (reader, _, value = 0) => {
		if (reader.openStyle) {
			reader.openStyle.number = value;
			reader.openStyle.type = 'table';
			return;
		}
		const style = reader.styles.get('table', value);
		if (style && style.name !== 'Normal Table') {
			reader.row().tableProps.tblStyle = { val: style.id };
		}
	},
	clmrg: reader => {
		reader.row().nextCell.joined = true;
	},
	clNoWrap: reader => {
		reader.row().nextCell.props.noWrap = {};
	},
	clshdng: (reader, _, value = 0) => {
		reader.row().shade.val = shadingPattern(value / 100);
	},
	cellx: (reader, _, value = 0) => {
		const row = reader.row();
		const cell = row.nextCell;
		const shade = row.shade;
		cell.right = value;
		if ((shade.fill && shade.fill !== 'auto') || (shade.val && shade.val !== 'clear')) {
			cell.props.shd = shadingOf(shade);
		}
		if (row.cells.length < 63) {
			row.cells.push(cell);
		}
		row.nextCell = { right: 0, props: {} };
		row.shade = {};
	},
} satisfies Record<string, WordHandler>);
// sections and the document
define(
	'pgwsxn pghsxn marglsxn margrsxn margtsxn margbsxn guttersxn pgnstarts cols colsx linemod linex linestarts sectlinegrid sectexpand sftnstart saftnstart',
	word => (reader, _, value) => {
		reader.section.numbers[word] = value ?? 1;
	},
);
define('headery footery', word => (reader, _, value) => {
	reader.section.numbers[word] = value ?? 720;
});
define(
	'paperw paperh margl margr margt margb gutter landscape facingp margmirror widowctrl deftab revisions hyphauto ftnstart aftnstart ftnrstpg ftnrestart aftnrestart pgbrdropt',
	word => (reader, _, value) => {
		reader.docNumbers[word] = value ?? 1;
	},
);
define('ftnnar:0 ftnnalc:1 ftnnauc:2 ftnnrlc:3 ftnnruc:4 ftnnchi:5', format => reader => {
	reader.docNumbers.ftnnfc = +format;
});
define('aftnnar:0 aftnnalc:1 aftnnauc:2 aftnnrlc:3 aftnnruc:4 aftnnchi:5', format => reader => {
	reader.docNumbers.aftnnfc = +format;
});
define('sbknone:continuous sbkcol:nextColumn sbkpage:nextPage sbkeven:evenPage sbkodd:oddPage', start => reader => {
	reader.section.props.type = { val: start };
});
define(
	'lndscpsxn:pgSz titlepg:titlePg linebetcol:cols rtlsect:bidi',
	property => (reader, _, value) => putOrRemove(reader.section.props, property, value === 0 ? undefined : {}),
);
define(
	'vertalt: vertalc:center vertalj:both vertalb:bottom',
	alignment => reader => putOrRemove(reader.section.props, 'vAlign', alignment ? { val: alignment } : undefined),
);
define(
	'pgndec:decimal pgnucrm:upperRoman pgnlcrm:lowerRoman pgnucltr:upperLetter pgnlcltr:lowerLetter pgndecd:decimalFullWidth pgnchosung:chosung pgnganada:ganada pgndbnum:japaneseCounting pgnzodiac:ideographZodiac pgngbnum:decimalEnclosedFullstop pgnid:numberInDash',
	format => reader => putOrRemove(reader.section.props, 'pgNumType', format === 'decimal' ? undefined : { fmt: format }),
);
define('sectspecifyl:lines sectspecifycl:linesAndChars sectspecifygen:snapToChars', grid => reader => {
	reader.section.props.docGrid = { type: grid };
});
define('linerestart:0 lineppage:0 linecont:2', restart => reader => {
	reader.section.numbers.lines = +restart;
});
Object.assign(WORDS, {
	sectd: reader => {
		const { headRefs: refs } = reader.section;
		reader.section = newSection();
		reader.section.headRefs = refs;
		reader.hasJustEnded = false;
	},
	pgnrestart: reader => {
		reader.section.numbers.pgnrestart = 1;
	},
	pgncont: reader => {
		delete reader.section.numbers.pgnrestart;
	},
	colno: (reader, _, value = 1) => {
		reader.section.numbers.colno = Math.max(1, Math.min(45, value));
	},
	colw: (reader, _, value = 0) => {
		(reader.section.columns[(reader.section.numbers.colno ?? 1) - 1] ??= [0, 0])[0] = value;
	},
	colsr: (reader, _, value = 0) => {
		(reader.section.columns[(reader.section.numbers.colno ?? 1) - 1] ??= [0, 0])[1] = value;
	},
	stextflow: (reader, _, value) => putOrRemove(reader.section.props, 'textDirection', value === 1 ? { val: 'tbRl' } : undefined),
	sectdefaultcl: reader => {
		delete reader.section.props.docGrid;
	},
	ansicpg: (reader, _, value = 0) => {
		reader.filePage = value || 1252;
	},
	mac: reader => {
		reader.filePage = 10000;
	},
	deff: (reader, _, value = 0) => {
		reader.fonts.defaultFont = value;
	},
	stshfdbch: (reader, _, value) => {
		reader.fonts.asianFont = value;
	},
	uc: (_, state, value = 1) => {
		state.fallbackLength = Math.max(0, Math.min(100, value));
	},
	red: (reader, _, value = 0) => {
		(reader.openColor ??= [0, 0, 0])[0] = value;
	},
	green: (reader, _, value = 0) => {
		(reader.openColor ??= [0, 0, 0])[1] = value;
	},
	blue: (reader, _, value = 0) => {
		(reader.openColor ??= [0, 0, 0])[2] = value;
	},
} satisfies Record<string, WordHandler>);
// lists
define('levelnfc levelnfcn', () => (_, state, value = 0) => {
	if (state.level) {
		state.level.format = numberFormat(value);
	}
});
define('leveljc leveljcn', () => (_, state, value = 0) => {
	if (state.level) {
		state.level.alignment = ['left', 'center', 'right'][value] ?? 'left';
	}
});
define(
	'pndec:decimal pnucltr:upperLetter pnlcltr:lowerLetter pnucrm:upperRoman pnlcrm:lowerRoman pnlvlblt:bullet pnord:ordinal pndecd:decimalFullWidth pndbnum:japaneseCounting',
	format => (_, state) => {
		if (state.level) {
			state.level.format = format;
		}
	},
);
Object.assign(WORDS, {
	levelstartat: (reader, state, value = 1) => {
		if (state.level) {
			state.level.start = value;
		} else if (reader.openLevel) {
			reader.openLevel.start = value;
		}
	},
	levelfollow: (_, state, value = 0) => {
		if (state.level) {
			state.level.followedBy = ['tab', 'space', 'nothing'][value];
		}
	},
	levellegal: (_, state, value) => {
		if (state.level) {
			state.level.isLegal = value !== 0;
		}
	},
	levelnorestart: (_, state, value) => {
		if (state.level && value) {
			state.level.restart = 0;
		}
	},
	listid: (reader, _, value = 0) => {
		if (reader.openOverride) {
			reader.openOverride.list = value;
		} else if (reader.openList) {
			reader.openList.id = value;
		}
	},
	pnstart: (_, state, value = 1) => {
		if (state.level) {
			state.level.start = value;
		}
	},
	pnf: (reader, state, value) => WORDS.f(reader, state, value),
	pnfs: (reader, state, value) => WORDS.fs(reader, state, value),
	pnb: (reader, state, value) => WORDS.b(reader, state, value),
	pncf: (reader, state, value) => WORDS.cf(reader, state, value),
} satisfies Record<string, WordHandler>);
// signs of the text
define('par:0 sect:1 cell:2 nestcell:3 row:4 nestrow:5', ending => (reader, state) => {
	if (state.onText || (state.shape && !state.inTextBox)) {
		return;
	}
	switch (+ending) {
		case 0:
			reader.endParagraph();
			break;
		case 1:
			if (state.note || state.inTextBox) {
				reader.endParagraph();
			} else {
				reader.endSection();
			}
			break;
		case 2:
			reader.endParagraph(1);
			break;
		case 3:
			reader.endParagraph(reader.nestedDepth);
			break;
		default:
			reader.endRow();
	}
});
define('page:page column:column', kind => (reader, state) => {
	if (!state.onText) {
		const { rpr, rev } = reader.runLook();
		state.flow.run(`<w:br w:type="${kind}"/>`, rpr, rev);
		reader.hasJustEnded = false;
	}
});
define('chpgn:PAGE/1 sectnum:SECTION/1 chdate:DATE/ chtime:TIME/', field => (reader, state) => {
	if (!state.onText) {
		const [code, shown] = field.split('/');
		reader.writeField(code, shown);
	}
});
Object.assign(WORDS, {
	lbr: (reader, state, value = 0) => {
		if (!state.onText) {
			state.flow.run(`<w:br w:type="textWrapping" w:clear="${['none', 'left', 'right'][value] ?? 'all'}"/>`, reader.runLook().rpr);
		}
	},
	chftn: (reader, state) => {
		if (state.note) {
			state.flow.run(`<w:${state.note}Ref/>`, reader.runLook().rpr);
		} else {
			reader.noteSignXml = reader.runLook().rpr;
		}
	},
	chatn: (_, state) => {
		if (state.note === 'comment') {
			state.flow.run('<w:annotationRef/>');
		}
	},
	ftnalt: (reader, state) => {
		if (state.note === 'footnote' && state.flow.isEmpty) {
			state.note = 'endnote';
			state.flow = reader.out.newNote('endnote');
		}
	},
} satisfies Record<string, WordHandler>);
// pictures and shapes
define('picw pich picwgoal pichgoal picscalex picscaley piccropl piccropr piccropt piccropb', word => (_, state, value) => {
	if (state.picture) {
		state.picture.numbers[word] = value ?? 0;
	}
});
define('pngblip jpegblip dibitmap wmetafile emfblip', kind => (_, state) => {
	if (state.picture) {
		state.picture.kind = kind;
	}
});
define(
	'shpleft:left shptop:top shpright:right shpbottom:bottom shpwr:wr shpwrk:wrk shpfblwtxt:fblwtxt dpx:left dpy:top dpxsize:w dpysize:h fftype ffres ffdefres',
	name => (_, state, value) => {
		if (state.shape) {
			state.shape.numbers[name] = value ?? 0;
		}
	},
);
define(
	'shpbxcolumn:bx/0 shpbxmargin:bx/1 shpbxpage:bx/2 shpbypara:by/0 shpbymargin:by/1 shpbypage:by/2 dobxcolumn:bx/0 dobxmargin:bx/1 dobxpage:bx/2 dobypara:by/0 dobymargin:by/1 dobypage:by/2 dptxbx:box/1',
	setting => (_, state) => {
		const [name, place] = setting.split('/');
		if (state.shape) {
			state.shape.numbers[name] = +place;
		}
	},
);
define('dprect:1 dpellipse:3 dpline:20', type => (_, state) => {
	if (state.shape) {
		state.shape.settings.shapeType = type;
	}
});
