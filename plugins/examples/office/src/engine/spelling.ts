import { Names, Node, parse, Token, tokens } from './formula';
import { formulaFunctions } from './functions';

/** Functions newer than the file format's first version are written with a prefix, or Excel does not know them. */
const NEW = new Set(
	'ACOTH ACOT AGGREGATE ARABIC ARRAYTOTEXT BASE BETA.DIST BETA.INV BINOM.DIST.RANGE BINOM.DIST BINOM.INV BITAND BITLSHIFT BITOR BITRSHIFT BITXOR CEILING.MATH CEILING.PRECISE CHISQ.DIST.RT CHISQ.DIST CHISQ.INV.RT CHISQ.INV CHISQ.TEST COMBINA CONCAT CONFIDENCE.NORM CONFIDENCE.T COTH COT COVARIANCE.P COVARIANCE.S CSCH CSC DAYS DECIMAL ENCODEURL ERF.PRECISE ERFC.PRECISE EXPON.DIST F.DIST.RT F.DIST F.INV.RT F.INV F.TEST FILTERXML FLOOR.MATH FLOOR.PRECISE FORECAST.LINEAR FORMULATEXT GAMMA.DIST GAMMA.INV GAMMALN.PRECISE GAMMA GAUSS HYPGEOM.DIST IFNA IFS IMCOSH IMCOT IMCSCH IMCSC IMSECH IMSEC IMSINH IMTAN ISFORMULA ISOMITTED ISOWEEKNUM LET LOGNORM.DIST LOGNORM.INV MAXIFS MINIFS MODE.MULT MODE.SNGL MUNIT NEGBINOM.DIST NORM.DIST NORM.INV NORM.S.DIST NORM.S.INV NUMBERVALUE PDURATION PERCENTOF PERCENTILE.EXC PERCENTILE.INC PERCENTRANK.EXC PERCENTRANK.INC PERMUTATIONA PHI POISSON.DIST QUARTILE.EXC QUARTILE.INC RANK.AVG RANK.EQ REGEXREPLACE REGEXTEST RRI SECH SEC SHEETS SHEET SKEW.P STDEV.P STDEV.S T.DIST.2T T.DIST.RT T.DIST T.INV.2T T.INV T.TEST TEXTAFTER TEXTBEFORE TEXTJOIN UNICHAR UNICODE VALUETOTEXT VAR.P VAR.S WEIBULL.DIST XMATCH XOR Z.TEST ANCHORARRAY BYCOL BYROW CHOOSECOLS CHOOSEROWS DROP EXPAND GROUPBY HSTACK LAMBDA MAKEARRAY MAP PIVOTBY RANDARRAY REDUCE REGEXEXTRACT SCAN SEQUENCE SINGLE SORTBY SWITCH TAKE TEXTSPLIT TOCOL TOROW TRIMRANGE UNIQUE VSTACK WRAPCOLS WRAPROWS XLOOKUP'.split(
		' ',
	),
);
const NEWER = new Set(['FILTER', 'SORT']);
const ANY: Names = { sheetId: () => 0, sheetName: () => '' };
const bare = (name: string) => name.toUpperCase().replace(/^(?:_XLFN\.|_XLWS\.)+/, '');

/** The names a formula gives to its own values, in LET and LAMBDA, in small letters; those that may be left out with their brackets. */
function ownNames(toks: readonly Token[]): Set<string> {
	const names = new Set<string>();
	const add = (node: Node | undefined) => {
		if (node?.k === 'name' || (node?.k === 'table' && node.v[0] === '[')) {
			names.add(node.v.toLowerCase());
		}
	};
	const walk = (node: Node | undefined): void => {
		if (!node) {
			return;
		}
		switch (node.k) {
			case 'fn':
				if (node.name === 'LET' || node.name === 'LAMBDA') {
					node.args.forEach((arg, i) => {
						if (i < node.args.length - 1 && (node.name === 'LAMBDA' || i % 2 === 0)) {
							add(arg);
						}
					});
				}
				node.args.forEach(walk);
				return;
			case 'call':
				walk(node.f);
				node.args.forEach(walk);
				return;
			case 'op':
			case 'span':
				walk(node.l);
				walk(node.r);
				return;
			case 'neg':
			case 'pct':
			case 'one':
				walk(node.x);
				return;
		}
	};
	try {
		walk(parse(toks));
	} catch {
		/* a formula that cannot be read is kept as it is */
	}
	for (const name of [...names]) {
		if (name[0] === '[') {
			names.add(name.slice(1, -1));
		}
	}
	return names;
}
/** Where the value that begins at `i` ends: a place, a name, a call or brackets, with `#` behind it. */
function endOf(list: readonly Token[], i: number): number {
	let end = i;
	if (list[end]?.t === 'fn') {
		end++;
	}
	if (list[end]?.t === 'op' && list[end].v === '(') {
		let depth = 0;
		for (; end < list.length; end++) {
			if (list[end].t === 'op' && list[end].v === '(') {
				depth++;
			} else if (list[end].t === 'op' && list[end].v === ')' && --depth === 0) {
				break;
			}
		}
	}
	return list[end + 1]?.t === 'op' && list[end + 1].v === '#' ? end + 1 : end;
}

/** A formula as files hold it. `whole`: it is worked out with whole ranges, so that `@` has to be said; `table`: the table the cell is in. */
export function forFile(text: string, whole = false, table?: string): string {
	if (!/[A-Za-z]/.test(text)) {
		return text;
	}
	const toks = tokens(text, 0, 0, ANY);
	const declared = /\b(?:LET|LAMBDA)\s*\(/i.test(text) ? ownNames(toks) : undefined;
	const isParameter = (v: string) => declared?.has(v.toLowerCase()) && !/^_xl/i.test(v);
	/** A function's bare name may stand for the function. */
	const takesFunctions = /\b(?:MAP|REDUCE|SCAN|BYROW|BYCOL|MAKEARRAY|GROUPBY|PIVOTBY)\s*\(/i.test(text);
	const spell = (from: number, to: number): string => {
		let spelled = '';
		for (let i = from; i < to; i++) {
			const token = toks[i];
			switch (token.t) {
				case 'fn': {
					const upper = bare(token.v);
					spelled += isParameter(token.v)
						? `_xlpm.${token.v}`
						: NEWER.has(upper)
							? `_xlfn._xlws.${upper}`
							: NEW.has(upper)
								? `_xlfn.${upper}`
								: token.v;
					break;
				}
				case 'name':
					spelled += isParameter(token.v)
						? `_xlpm.${token.v}`
						: takesFunctions && formulaFunctions[token.v.toUpperCase()]
							? `_xleta.${token.v.toUpperCase()}`
							: token.v;
					break;
				case 'table': {
					if (declared?.has(token.v.toLowerCase())) {
						spelled += `_xlop.${token.v.slice(1, -1)}`;
						break;
					}
					const match = /^([^[]*)\[@(?:\[((?:'.|[^\]'])*)\](?::\[((?:'.|[^\]'])*)\])?|((?:'.|[^\]'])*))\]$/.exec(token.v);
					spelled += !match
						? token.v[0] === '[' && table && !/^\[\[?#/.test(token.v)
							? table + token.v
							: token.v
						: `${match[1] || table || ''}[[#This Row]${(match[2] ?? match[4]) ? `,[${match[2] ?? match[4]}]${match[3] ? `:[${match[3]}]` : ''}` : ''}]`;
					break;
				}
				case 'op':
					if (token.v === '@') {
						const end = endOf(toks, i + 1);
						const inner = spell(i + 1, end + 1);
						spelled += whole ? `_xlfn.SINGLE(${inner})` : inner;
						i = end;
						break;
					}
					spelled += token.v;
					break;
				default:
					spelled += token.v;
			}
			if (toks[i + 1]?.t === 'op' && toks[i + 1].v === '#' && i + 1 < to && (token.t === 'ref' || token.t === 'name')) {
				spelled = `${spelled.slice(0, spelled.length - token.v.length)}_xlfn.ANCHORARRAY(${token.v})`;
				i++;
			}
		}
		return spelled;
	};
	return spell(0, toks.length);
}
/** A formula as people read and type it. */
export function forPeople(text: string): string {
	if (!/_xl|#This Row/i.test(text)) {
		return text;
	}
	let spelled = text
		.replace(/"(?:[^"]|"")*"|_xlop\.([\w.\u0080-\uffff]+)|_xl(?:fn|ws|pm|udf|eta)\./g, (m, opt?: string) =>
			m[0] === '"' ? m : opt ? `[${opt}]` : '',
		)
		.replace(/"(?:[^"]|"")*"|\bANCHORARRAY\(([^()]*)\)/g, (m, ref?: string) => (ref ? `${ref}#` : m))
		.replace(
			/\[\[#This Row\](?:,\s*(?:\[((?:'.|[^\]'])*)\](:\[(?:'.|[^\]'])*\])?|([^\][,]*)))?\]/gi,
			(_, col?: string, lastCol?: string, plainCol?: string) => {
				const name = col ?? plainCol;
				return name === undefined
					? '[@]'
					: lastCol
						? `[@[${name}]${lastCol}]`
						: /^[\p{L}\p{N}_]+$/u.test(name)
							? `[@${name}]`
							: `[@[${name}]]`;
			},
		);
	for (let i = spelled.search(/\bSINGLE\(/); i >= 0; i = spelled.search(/\bSINGLE\(/)) {
		let depth = 0;
		let end = i + 6;
		let inQuotes = false;
		for (; end < spelled.length; end++) {
			if (spelled[end] === '"') {
				inQuotes = !inQuotes;
			} else if (!inQuotes && spelled[end] === '(') {
				depth++;
			} else if (!inQuotes && spelled[end] === ')' && --depth === 0) {
				break;
			}
		}
		spelled = `${spelled.slice(0, i)}@${spelled.slice(i + 7, end)}${spelled.slice(end + 1)}`;
	}
	return spelled;
}
/** Function names in capitals, as Excel writes them. */
export const tidy = (text: string): string =>
	text.replace(
		/"(?:[^"]|"")*"|'(?:[^']|'')*'|\[[^\]]*\]|[A-Za-z][\w.]*(?=\()|(?<![\w.$\u0080-\uffff])\$?[A-Za-z]{1,3}\$?\d+(?![\w(.!\u0080-\uffff])/g,
		m => (/^["'[]/.test(m) ? m : m.toUpperCase()),
	);
