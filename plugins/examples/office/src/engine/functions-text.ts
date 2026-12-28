import { defineMany, MOST_LETTERS, numberOr, defineSingle, single, singleArguments, raiseError } from './functions';
import { createContext, Script } from 'node:vm';
import { dateLike, Err, isMany, many, NA, numeric, One, toBool, toNum, toText, VALUE, wild } from './values';
import { round } from './functions-math';

// --- text ---
/** Texts put together, unless they are too long for a cell: found out before a text of millions of letters is made. */
const joined = (pieces: string[], delimiter = ''): string => {
	const length = pieces.reduce((sum, piece) => sum + piece.length, delimiter.length * Math.max(0, pieces.length - 1));
	return length > MOST_LETTERS ? raiseError(VALUE) : pieces.join(delimiter);
};
defineSingle('LEN', 1, 1, args => toText(args[0]).length);
defineSingle('LOWER', 1, 1, args => toText(args[0]).toLowerCase());
defineSingle('UPPER', 1, 1, args => toText(args[0]).toUpperCase());
defineSingle('PROPER', 1, 1, args =>
	toText(args[0])
		.toLowerCase()
		.replace(/(^|[^\p{L}])(\p{L})/gu, (_, before, letter) => before + letter.toUpperCase()),
);
defineSingle('TRIM', 1, 1, args => toText(args[0]).replace(/ +/g, ' ').replace(/^ | $/g, ''));
defineSingle('CLEAN', 1, 1, args => toText(args[0]).replace(/[\u0000-\u001f]/g, ''));
const lengthArg = (value: One | undefined, fallback: number) => {
	const n = Math.floor(numberOr(value, fallback));
	if (n < 0) {
		raiseError(VALUE);
	}
	return n;
};
defineSingle('LEFT', 1, 2, args => toText(args[0]).slice(0, lengthArg(args[1], 1)));
defineSingle('RIGHT', 1, 2, args => {
	const length = lengthArg(args[1], 1);
	return length ? toText(args[0]).slice(-length) : '';
});
defineSingle('MID', 3, 3, args => {
	const start = lengthArg(args[1], 1);
	return start < 1 ? VALUE : toText(args[0]).substr(start - 1, lengthArg(args[2], 0));
});
defineSingle('REPT', 2, 2, args => {
	const text = toText(args[0]);
	const times = lengthArg(args[1], 0);
	return !text ? '' : text.length * times > MOST_LETTERS ? VALUE : text.repeat(times);
});
defineSingle('EXACT', 2, 2, args => toText(args[0]) === toText(args[1]));
defineSingle('FIND', 2, 3, args => {
	const index = toText(args[1]).indexOf(toText(args[0]), lengthArg(args[2], 1) - 1);
	return index < 0 ? VALUE : index + 1;
});
defineSingle('SEARCH', 2, 3, args => {
	const from = lengthArg(args[2], 1) - 1;
	const match = new RegExp(wild(toText(args[0])).source.slice(1, -1), 'i').exec(toText(args[1]).slice(from));
	return match ? match.index + from + 1 : VALUE;
});
defineSingle('SUBSTITUTE', 3, 4, args => {
	const text = toText(args[0]);
	const search = toText(args[1]);
	const replacement = toText(args[2]);
	if (!search) {
		return text;
	}
	if (args[3] === undefined) {
		return joined(text.split(search), replacement);
	}
	if (toNum(args[3]) < 1) {
		return VALUE;
	}
	let index = -1;
	for (let remaining = lengthArg(args[3], 1); remaining > 0; remaining--) {
		index = text.indexOf(search, index + 1);
		if (index < 0) {
			return text;
		}
	}
	return text.slice(0, index) + replacement + text.slice(index + search.length);
});
defineSingle('REPLACE', 4, 4, args => {
	const text = toText(args[0]);
	const start = lengthArg(args[1], 1) - 1;
	return text.slice(0, start) + toText(args[3]) + text.slice(start + lengthArg(args[2], 0));
});
defineSingle('CHAR UNICHAR', 1, 1, args => {
	const code = Math.floor(toNum(args[0]));
	return code < 1 || code > 0x10ffff ? VALUE : String.fromCodePoint(code);
});
defineSingle('CODE UNICODE', 1, 1, args => toText(args[0]).codePointAt(0) ?? VALUE);
defineSingle('T', 1, 1, args => (typeof args[0] === 'string' ? args[0] : args[0] instanceof Err ? args[0] : ''));
defineSingle('VALUE', 1, 1, args => toNum(args[0]));
defineSingle('NUMBERVALUE', 1, 3, args => {
	const decimalSign = args[1] ? toText(args[1])[0] : '.';
	const groupSign = args[2] ? toText(args[2])[0] : ',';
	return numeric(toText(args[0]).split(groupSign).join('').replace(decimalSign, '.')) ?? VALUE;
});
defineSingle('TEXT', 2, 2, (args, env) => {
	if (args[0] instanceof Err) {
		return args[0];
	}
	const value = typeof args[0] === 'string' ? (numeric(args[0]) ?? dateLike(args[0])?.v ?? args[0]) : args[0];
	return env.format(value ?? 0, toText(args[1]));
});
const decimalsArg = (value: One | undefined): number => {
	const decimals = Math.floor(numberOr(value, 2));
	return decimals > 127 ? raiseError(VALUE) : decimals;
};
defineSingle('FIXED', 1, 3, (args, env) => {
	const isPlain = args[2] !== undefined && toBool(args[2]);
	const decimals = decimalsArg(args[1]);
	return env.format(
		round(toNum(args[0]), decimals, Math.round),
		`${isPlain ? '0' : '#,##0'}${decimals > 0 ? '.' + '0'.repeat(decimals) : ''}`,
	);
});
defineSingle('DOLLAR', 1, 2, (args, env) => {
	const decimals = decimalsArg(args[1]);
	const format = `$#,##0${decimals > 0 ? '.' + '0'.repeat(decimals) : ''}`;
	return env.format(round(toNum(args[0]), decimals, Math.round), `${format};(${format})`);
});
defineSingle('CONCATENATE', 1, 255, args => joined(args.map(toText)));
defineMany('CONCAT', 1, 255, args => {
	const pieces: string[] = [];
	for (const value of args) {
		if (isMany(value)) {
			value.each(item => {
				pieces.push(toText(item));
			});
		} else {
			pieces.push(toText(value));
		}
	}
	return joined(pieces);
});
defineMany('TEXTJOIN', 3, 255, args => {
	const delimiter = toText(single(args[0]));
	const skipEmpty = toBool(single(args[1]));
	const pieces: string[] = [];
	for (const value of args.slice(2)) {
		if (isMany(value)) {
			for (let r = 0; r < value.rows; r++) {
				for (let c = 0; c < value.cols; c++) {
					const text = toText(value.get(r, c));
					if (text || !skipEmpty) {
						pieces.push(text);
					}
				}
			}
		} else {
			const text = toText(value);
			if (text || !skipEmpty) {
				pieces.push(text);
			}
		}
	}
	return joined(pieces, delimiter);
});
defineSingle('HYPERLINK', 1, 2, args => args[1] ?? args[0]);

// --- bytes, widths and patterns ---
const isWide = (char: string) => char > '\u00ff' && !(char >= '\uff61' && char <= '\uff9f');
const byteLength = (text: string) => {
	let length = 0;
	for (const char of text) {
		length += isWide(char) ? 2 : 1;
	}
	return length;
};
const byteSlice = (text: string, from: number, length: number) => {
	let position = 0;
	let slice = '';
	for (const char of text) {
		const width = isWide(char) ? 2 : 1;
		if (position >= from && position + width <= from + length) {
			slice += char;
		}
		position += width;
	}
	return slice;
};
defineSingle('LENB', 1, 1, args => byteLength(toText(args[0])));
defineSingle('LEFTB', 1, 2, args => {
	const length = numberOr(args[1], 1);
	return length < 0 ? VALUE : byteSlice(toText(args[0]), 0, length);
});
defineSingle('RIGHTB', 1, 2, args => {
	const text = toText(args[0]);
	const length = numberOr(args[1], 1);
	return length < 0 ? VALUE : byteSlice(text, Math.max(0, byteLength(text) - length), length);
});
defineSingle('MIDB', 3, 3, args => {
	const start = toNum(args[1]);
	const length = toNum(args[2]);
	return start < 1 || length < 0 ? VALUE : byteSlice(toText(args[0]), start - 1, length);
});
/** Letters of half and of full width, for Chinese, Japanese and Korean. */
let halfWidthLetters: Map<string, string> | undefined;
const halfWidthMap = (): Map<string, string> => {
	if (!halfWidthLetters) {
		halfWidthLetters = new Map();
		for (let i = 0xff61; i <= 0xff9f; i++) {
			const letter = String.fromCharCode(i);
			halfWidthLetters.set(i === 0xff9e ? '\u3099' : i === 0xff9f ? '\u309a' : letter.normalize('NFKC'), letter);
		}
		halfWidthLetters.set('\u309b', '\uff9e');
		halfWidthLetters.set('\u309c', '\uff9f');
	}
	return halfWidthLetters;
};
defineSingle('ASC', 1, 1, args =>
	toText(args[0])
		.replace(/[\uff01-\uff5e]/g, char => String.fromCharCode(char.charCodeAt(0) - 0xfee0))
		.replace(/\u3000/g, ' ')
		.replace(/[\u3001-\u30ff]/g, char => {
			const parts = [...char.normalize('NFD')].map(part => halfWidthMap().get(part));
			return parts.every(Boolean) ? parts.join('') : char;
		}),
);
defineSingle('DBCS JIS', 1, 1, args =>
	toText(args[0])
		.replace(/[!-~]/g, char => String.fromCharCode(char.charCodeAt(0) + 0xfee0))
		.replace(/ /g, '\u3000')
		.replace(/[\uff61-\uff9f]+/g, letters => letters.normalize('NFKC')),
);
defineSingle('ENCODEURL', 1, 1, args =>
	encodeURIComponent(toText(args[0])).replace(/[!'()*]/g, char => `%${char.charCodeAt(0).toString(16).toUpperCase()}`),
);
/** Some patterns take longer than anybody waits, on short texts too: one gets this long, and is not tried again. */
const PATTERN_MS = 300;
const hopeless = new Set<string>();
const sandbox = createContext({});
const searchScript = new Script('re.global ? [...s.matchAll(re)] : re.exec(s)');
function inTime(regex: RegExp, text: string): RegExp {
	const repetitions = regex.source.match(/[*+{]/g)?.length ?? 0; // one repetition alone is always quick
	if (repetitions < 2) {
		return regex;
	}
	const key = String(regex);
	if (!hopeless.has(key)) {
		try {
			searchScript.runInContext(Object.assign(sandbox, { re: regex, s: text }), { timeout: PATTERN_MS });
			regex.lastIndex = 0;
			return regex;
		} catch {
			hopeless.add(key);
		}
	}
	return raiseError(VALUE);
}
const pattern = (value: One, ignoreCase: One | undefined, isGlobal = false): RegExp => {
	try {
		return new RegExp(
			toText(value),
			`u${isGlobal ? 'g' : ''}${ignoreCase !== undefined && ignoreCase !== null && toNum(ignoreCase) === 1 ? 'i' : ''}`,
		);
	} catch {
		return raiseError(VALUE);
	}
};
defineSingle('REGEXTEST', 2, 3, args => inTime(pattern(args[1], args[2]), toText(args[0])).test(toText(args[0])));
defineMany('REGEXEXTRACT', 2, 4, args => {
	const text = toText(single(args[0]));
	const mode = Math.trunc(numberOr(single(args[2]), 0));
	const found = [...text.matchAll(inTime(pattern(single(args[1]), single(args[3]), true), text))];
	if (!found.length) {
		return NA;
	}
	return mode === 1
		? many(found.map(match => [match[0]]))
		: mode === 2
			? many([found[0].slice(1).map(group => group ?? '')])
			: found[0][0];
});
singleArguments('REGEXEXTRACT', [0, 1]);
defineSingle('REGEXREPLACE', 3, 5, args => {
	const text = toText(args[0]);
	const replacement = toText(args[2]).replace(/\$0/g, '$$&');
	const instance = Math.trunc(numberOr(args[3], 0));
	const regex = inTime(pattern(args[1], args[4], true), text);
	if (!instance) {
		return text.replace(regex, replacement);
	}
	const matches = [...text.matchAll(regex)];
	const match = matches[instance > 0 ? instance - 1 : matches.length + instance];
	return match
		? text.slice(0, match.index) +
				match[0].replace(new RegExp(regex.source, regex.flags.replace('g', '')), replacement) +
				text.slice(match.index + match[0].length)
		: text;
});
