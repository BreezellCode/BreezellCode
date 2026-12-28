import { attribute, childNamed, childrenNamed, localName, parseXml, Xml } from '../core/xml';
import { MAX_COLS, MAX_ROWS } from '../engine/formula';
import { chartOf } from './ods-chart';
import type { OdsFile } from './ods-file';
import { pointsOf } from './ods-styles';
import type { SheetOut } from './xlsx-out';

const PICTURE_FILE = /\.(png|jpe?g|gif|bmp|webp|svg)$/i;
const USUAL_WIDTH = (64.01 * 4) / 3;
const fileOf = (element: Xml | undefined) => (attribute(element, 'href') ?? '').replace(/^\.\//, '');

/** A place inside a cell, in pixels from its corner. */
interface CellPlace {
	r: number;
	c: number;
	x: number;
	y: number;
}
interface Anchor {
	from: CellPlace;
	to: CellPlace;
}

/** Pictures and charts on the cells of a sheet. */
export class OdsDrawings {
	/** `widths`: of the columns, in pixels. */
	constructor(
		private readonly file: OdsFile,
		private readonly sheet: SheetOut,
		private readonly widths: readonly number[],
	) {}
	/** `row`, `col`: the cell it hangs on, or -1 for the sheet itself. */
	add(element: Xml, row: number, col: number): void {
		if (element.name === 'draw:a' || element.name === 'draw:g') {
			for (const child of element.children) {
				if (child.name.startsWith('draw:')) {
					this.add(child, row, col);
				}
			}
			return;
		}
		if (localName(element) !== 'frame') {
			this.file.out.lost.add('drawings');
			return;
		}
		const anchor = this.anchorOf(element, row, col);
		const object = childNamed(element, 'object');
		if (object) {
			this.addChart(`${fileOf(object)}/content.xml`, anchor);
		} else {
			this.addPicture(element, anchor);
		}
	}
	private addChart(name: string, anchor: Anchor): void {
		const { file, sheet } = this;
		const chart = file.pkg.has(name) ? chartOf(parseXml(file.pkg.text(name)).children[0], address => file.place(address)) : undefined;
		if (chart) {
			sheet.ops.push({ t: 'chart', s: sheet.id, ...anchor, set: chart });
		} else {
			file.out.lost.add('charts');
		}
	}
	private addPicture(element: Xml, anchor: Anchor): void {
		const { file, sheet } = this;
		// the same picture may be there in more than one format
		const image = childrenNamed(element, 'image').find(candidate => PICTURE_FILE.test(attribute(candidate, 'href') ?? ''));
		const name = fileOf(image);
		const extension = PICTURE_FILE.exec(name)?.[1].toLowerCase();
		if (!extension || !file.pkg.has(name)) {
			file.out.lost.add('pictures');
			return;
		}
		sheet.ops.push({
			t: 'thing',
			do: 'picture',
			s: sheet.id,
			data: file.pkg.read(name).toString('base64'),
			ext: extension,
			name: attribute(element, 'draw:name'),
			...anchor,
		});
	}

	// --- where it lies ---
	private widthOf(col: number): number {
		return this.widths[col] ?? USUAL_WIDTH;
	}
	private heightOf(row: number): number {
		const rowProps = this.sheet.rows.get(row);
		return rowProps?.hidden ? 0 : (Number(rowProps?.ht ?? this.sheet.defaults.defaultRowHeight) * 4) / 3;
	}
	/** The cell at a distance from the corner of the sheet, and how far into it. */
	private cellAt(x: number, y: number): CellPlace {
		let col = 0;
		let row = 0;
		while (x >= this.widthOf(col) && col < MAX_COLS - 1) {
			x -= this.widthOf(col++);
		}
		while (y >= this.heightOf(row) && row < MAX_ROWS - 1) {
			y -= this.heightOf(row++);
		}
		return { r: row, c: col, x: Math.round(x), y: Math.round(y) };
	}
	private anchorOf(element: Xml, row: number, col: number): Anchor {
		const sizeOf = (key: string) => ((pointsOf(attribute(element, `svg:${key}`)) ?? 0) * 4) / 3;
		let x = sizeOf('x');
		let y = sizeOf('y');
		for (let i = 0; i < col; i++) {
			x += this.widthOf(i);
		}
		for (let i = 0; i < row; i++) {
			y += this.heightOf(i);
		}
		return {
			from: this.cellAt(Math.max(0, x), Math.max(0, y)),
			to: this.cellAt(Math.max(0, x) + sizeOf('width'), Math.max(0, y) + sizeOf('height')),
		};
	}
}
