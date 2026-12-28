import { createHash, randomBytes } from 'node:crypto';
import type { Book } from './book';
import { isTrue } from './ooxml';
import type { SheetOp } from './ops';
import type { Guard, Sheet } from './sheet';
import { Problem } from '../core/problem';
import { attribute, childNamed, numberAttribute, parseXml, rawOf, withAttrs, Xml } from '../core/xml';
import { shortHash } from '../old/biff';

/** What people may still do on a protected sheet, as the file calls it. */
const FREE = [
	'formatCells',
	'formatColumns',
	'formatRows',
	'insertColumns',
	'insertRows',
	'insertHyperlinks',
	'deleteColumns',
	'deleteRows',
	'sort',
	'autoFilter',
	'pivotTables',
];

const oldHash = (pass: string): string => shortHash(pass).toString(16).toUpperCase().padStart(4, '0');
const spunHash = (pass: string, salt: string, rounds: number, name: string): string => {
	const algorithm = name.toLowerCase().replace(/[^a-z\d]/g, '');
	let hash = createHash(algorithm).update(Buffer.from(salt, 'base64')).update(Buffer.from(pass, 'utf16le')).digest();
	const counter = Buffer.alloc(4);
	for (let i = 0; i < Math.min(rounds, 1e7); i++) {
		counter.writeUInt32LE(i);
		hash = createHash(algorithm).update(hash).update(counter).digest();
	}
	return hash.toString('base64');
};
export function readGuard(root: Xml): Guard | undefined {
	const element = childNamed(root, 'sheetProtection');
	return element && isTrue(element, 'sheet')
		? {
				raw: rawOf(element),
				allow: [...FREE.filter(right => !isTrue(element, right, true)), ...(isTrue(element, 'objects') ? [] : ['objects'])],
				pass: !!(attribute(element, 'password') || attribute(element, 'hashValue')),
			}
		: undefined;
}
export function doGuard(book: Book, sheet: Sheet, op: Extract<SheetOp, { t: 'guard' }>): void {
	const current = sheet.meta.guard;
	if (current?.pass) {
		const element = parseXml(current.raw).children[0];
		const hash = attribute(element, 'hashValue');
		const pass = op.pass ?? '';
		if (
			hash
				? spunHash(
						pass,
						attribute(element, 'saltValue') ?? '',
						numberAttribute(element, 'spinCount') ?? 0,
						attribute(element, 'algorithmName') ?? 'SHA-512',
					) !== hash
				: oldHash(pass) !== attribute(element, 'password')?.toUpperCase().padStart(4, '0')
		) {
			throw new Problem('wrongPassword');
		}
	}
	if (!op.on) {
		book.meta(sheet, { guard: undefined });
		return;
	}
	const allow = op.allow ?? [];
	const salt = randomBytes(16).toString('base64');
	const attributes: Record<string, string | number> = {
		...(op.pass
			? { algorithmName: 'SHA-512', hashValue: spunHash(op.pass, salt, 100000, 'SHA-512'), saltValue: salt, spinCount: 100000 }
			: {}),
		sheet: 1,
		...(allow.includes('objects') ? {} : { objects: 1, scenarios: 1 }),
	};
	for (const right of FREE) {
		if (allow.includes(right)) {
			attributes[right] = 0;
		}
	}
	book.meta(sheet, { guard: { allow, raw: withAttrs('<sheetProtection/>', attributes), ...(op.pass ? { pass: true } : {}) } });
}
/** What an edit needs on a sheet that is protected; undefined: nothing but open cells. */
export function needs(op: SheetOp): string | undefined {
	switch (op.t) {
		case 'look':
			return 'formatCells';
		case 'merge':
			return 'locked';
		case 'size':
			return op.axis === 'r' ? 'formatRows' : 'formatColumns';
		case 'insert':
			return op.axis === 'r' ? 'insertRows' : 'insertColumns';
		case 'delete':
			return op.axis === 'r' ? 'deleteRows' : 'deleteColumns';
		case 'sort':
			return 'sort';
		case 'filter':
			return 'autoFilter';
		case 'link':
			return 'insertHyperlinks';
		case 'thing':
		case 'chart':
		case 'note':
			return 'objects';
		case 'rule':
		case 'valid':
		case 'table':
		case 'group':
		case 'fold':
		case 'level':
		case 'dedupe':
		case 'split':
		case 'digest':
			return 'locked';
		default:
			return undefined;
	}
}
