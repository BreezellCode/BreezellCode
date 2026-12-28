import { Change, i16, u16 } from './doc-bytes';
import { borderAt, oldBorderAt, oldShadingOf, putIfSet, rgbAt, shadingAt, SIDES } from './doc-colors';
import { ALIGNMENTS } from './doc-paragraphs';
import { XmlAttributes, Props } from './docx-props';
import { Cell, Row } from './docx-table';

/** The end of a row says where its cells are and how they and the table look. `tableStyle`: the name of the style with a number, if it is one for tables. */
export function readRow(changes: readonly Change[], tableStyle: (index: number) => string | undefined): Row {
	const row = new RowReader(tableStyle);
	for (const [code, operand] of changes) {
		row.changeCells(code, operand);
		row.changeTable(code, operand);
		row.placeTable(code, operand);
	}
	return row.finish();
}
class RowReader {
	/** Where the cells begin and end. */
	private edges: number[] = [];
	private cells: Cell[] = [];
	/** For each cell: 0, or that it is one with its neighbours. */
	private mergeFlags: number[] = [];
	private gap: number | undefined;
	private hasUnsetBorder = false;
	private readonly table: Props = {};
	private readonly rowProps: Props = {};

	constructor(private readonly tableStyle: (index: number) => string | undefined) {}

	changeCells(code: number, operand: Buffer): void {
		switch (code) {
			case 0xd608:
				this.defineCells(operand);
				break;
			case 0x9601: {
				const shift = i16(operand, 0) - (this.edges[0] ?? 0) - (this.gap ?? 0);
				this.edges = this.edges.map(edge => edge + shift);
				this.cells.forEach((cell, index) => {
					cell.right = this.edges[index + 1];
				});
				break;
			}
			case 0x9602:
				if (this.edges.length && this.gap !== undefined) {
					this.edges[0] += this.gap - i16(operand, 0);
				}
				this.gap = i16(operand, 0);
				break;
			case 0xd609:
				this.cells.forEach((cell, index) => {
					putIfSet(cell.props, 'shd', index * 2 + 2 <= operand.length ? oldShadingOf(u16(operand, index * 2)) : undefined);
				});
				break;
			case 0xd612:
			case 0xd616:
			case 0xd60c: {
				const firstCell = code === 0xd612 ? 0 : code === 0xd616 ? 22 : 44;
				for (let index = 0; index * 10 < operand.length; index++) {
					const shading = shadingAt(operand, index * 10);
					const cell = this.cells[firstCell + index];
					if (shading && cell) {
						cell.props.shd = shading;
					}
				}
				break;
			}
			case 0xd61a:
			case 0xd61b:
			case 0xd61c:
			case 0xd61d:
				this.cells.forEach((cell, index) => {
					const key = `tcBorders/${SIDES[code - 0xd61a]}`;
					const border = cell.props[key] as XmlAttributes | undefined;
					if (border && border.val !== 'nil' && index * 4 + 4 <= operand.length) {
						cell.props[key] = { ...border, color: rgbAt(operand, index * 4) };
					}
				});
				break;
			case 0xd620:
				this.forCells(operand, cell => setCellBorders(cell, operand[2], oldBorderAt(operand, 3)));
				break;
			case 0xd62f:
				this.forCells(operand, cell => setCellBorders(cell, operand[2], borderAt(operand, 3)));
				break;
			case 0xd62d: {
				const shading = shadingAt(operand, 2);
				this.forCells(operand, cell => putIfSet(cell.props, 'shd', shading));
				break;
			}
			case 0xd62b: {
				const cell = this.cells[operand[0]];
				if (cell) {
					cell.merge = operand[1] === 1 ? 'continue' : operand[1] ? 'restart' : undefined;
				}
				break;
			}
			case 0xd62c:
				this.forCells(operand, cell => {
					setFlow(cell, 0, operand[2]);
				});
				break;
			case 0x7629:
				this.forCells(operand, cell => {
					setFlow(cell, u16(operand, 2), 0);
				});
				break;
			case 0xd639:
				this.forCells(operand, cell => {
					cell.props.noWrap = operand[2] ? {} : { val: 0 };
				});
				break;
			case 0x5624:
				this.cells.forEach((_, index) => {
					if (index >= operand[0] && index < operand[1]) {
						this.mergeFlags[index] = index === operand[0] ? 3 : 2;
					}
				});
				break;
			case 0xd632:
				this.forCells(operand, cell => setMargins(cell.props, 'tcMar', operand));
				break;
		}
	}
	/** Where the cells of the row are, with their merging, direction and lines. */
	private defineCells(operand: Buffer): void {
		const count = Math.min(63, operand[0]);
		this.edges = Array.from({ length: count + 1 }, (_, index) => i16(operand, 1 + index * 2));
		this.mergeFlags = [];
		this.cells = this.edges.slice(1).map((right, index) => {
			const offset = 1 + (count + 1) * 2 + index * 20;
			const cell: Cell = { right, props: {} };
			if (offset + 20 > operand.length) {
				return cell;
			}
			const flags = u16(operand, offset);
			const verticalMerge = (flags >> 5) & 3;
			this.mergeFlags[index] = flags & 3;
			if (verticalMerge) {
				cell.merge = verticalMerge === 1 ? 'continue' : 'restart';
			}
			setFlow(cell, (flags >> 2) & 7, (flags >> 7) & 3);
			if (flags & 0x2000) {
				cell.props.noWrap = {};
			}
			if (flags & 0x4000) {
				cell.props.hideMark = {};
			}
			for (let side = 0; side < 4; side++) {
				const border = oldBorderAt(operand, offset + 4 + side * 4);
				this.hasUnsetBorder = this.hasUnsetBorder || !border;
				if (border) {
					cell.props[`tcBorders/${SIDES[side]}`] = border;
				}
			}
			return cell;
		});
	}
	private forCells(operand: Buffer, apply: (cell: Cell) => void): void {
		this.cells.slice(operand[0], operand[1]).forEach(apply);
	}
	changeTable(code: number, operand: Buffer): void {
		const { table, rowProps } = this;
		switch (code) {
			case 0x548a:
			case 0x5400:
				if (u16(operand, 0)) {
					table.jc = { val: ALIGNMENTS[u16(operand, 0)] ?? 'left' };
				} else {
					delete table.jc;
				}
				break;
			case 0x3403:
			case 0x3466:
				rowProps.cantSplit = operand[0] ? {} : { val: 0 };
				break;
			case 0x3404:
				rowProps.tblHeader = operand[0] ? {} : { val: 0 };
				break;
			case 0x9407: {
				const height = i16(operand, 0);
				if (height) {
					rowProps.trHeight = { val: Math.abs(height), hRule: height < 0 ? 'exact' : 'atLeast' };
				}
				break;
			}
			case 0xd605:
				this.setTableBorders(operand, oldBorderAt, 4);
				break;
			case 0xd613:
				this.setTableBorders(operand, borderAt, 8);
				break;
			case 0xd660:
				putIfSet(table, 'shd', shadingAt(operand, 0));
				break;
			case 0xd634:
			case 0xd63e:
				setMargins(table, 'tblCellMar', operand);
				break;
			case 0xd633:
				if (operand[3] === 3 && u16(operand, 4)) {
					table.tblCellSpacing = { w: u16(operand, 4), type: 'dxa' };
				}
				break;
			case 0xf614:
				if (operand[0] === 2 && u16(operand, 1)) {
					table.tblW = { w: u16(operand, 1), type: 'pct' };
				}
				break;
			case 0x3615:
				table.tblLayout = { type: operand[0] ? 'autofit' : 'fixed' };
				break;
			case 0x563a: {
				const styleId = this.tableStyle(u16(operand, 0));
				if (styleId !== undefined) {
					table.tblStyle = { val: styleId };
				}
				break;
			}
			case 0x740a:
				table.tblLook = { val: (u16(operand, 2) & 0x7e0).toString(16).toUpperCase().padStart(4, '0') };
				break;
			case 0x560b:
			case 0x5664:
				if (u16(operand, 0)) {
					table.bidiVisual = {};
				}
				break;
		}
	}
	private setTableBorders(operand: Buffer, readBorder: (bytes: Buffer, offset: number) => XmlAttributes | undefined, size: number): void {
		SIDES.forEach((side, index) => putIfSet(this.table, `tblBorders/${side}`, readBorder(operand, index * size)));
	}
	/** A table that stands on the page by itself: where, and how far from the text. */
	placeTable(code: number, operand: Buffer): void {
		switch (code) {
			case 0x360d:
				this.setPosition({
					vertAnchor: ['margin', 'page', 'text'][(operand[0] >> 4) & 3],
					horzAnchor: ['text', 'margin', 'page'][(operand[0] >> 6) & 3],
				});
				break;
			case 0x940e: {
				const value = i16(operand, 0);
				const alignment = [0, -4, -8, -12, -16].indexOf(value);
				this.setPosition(
					alignment < 0 ? { tblpX: value } : { tblpXSpec: ['left', 'center', 'right', 'inside', 'outside'][alignment] },
				);
				break;
			}
			case 0x940f: {
				const value = i16(operand, 0);
				const alignment = [-4, -8, -12, -16, -20].indexOf(value);
				this.setPosition(
					alignment < 0 ? { tblpY: value } : { tblpYSpec: ['top', 'center', 'bottom', 'inside', 'outside'][alignment] },
				);
				break;
			}
			case 0x9410:
				this.setPosition({ leftFromText: u16(operand, 0) });
				break;
			case 0x941e:
				this.setPosition({ rightFromText: u16(operand, 0) });
				break;
			case 0x9411:
				this.setPosition({ topFromText: u16(operand, 0) });
				break;
			case 0x941f:
				this.setPosition({ bottomFromText: u16(operand, 0) });
				break;
			case 0x3465:
				if (operand[0]) {
					this.table.tblOverlap = { val: 'never' };
				}
				break;
		}
	}
	private setPosition(position: XmlAttributes): void {
		this.table.tblpPr = { ...(this.table.tblpPr as XmlAttributes | undefined), ...position };
	}
	finish(): Row {
		const { table, cells, mergeFlags, gap } = this;
		if (!this.hasUnsetBorder) {
			for (const cell of cells) {
				for (const side of SIDES) {
					const border = cell.props[`tcBorders/${side}`] as XmlAttributes | undefined;
					if (border?.val === 'nil') {
						delete cell.props[`tcBorders/${side}`];
					}
				}
			}
		} // Word 97 has no way to say "not set": an empty line takes the table's
		if (gap !== undefined) {
			for (const side of ['left', 'right']) {
				table[`tblCellMar/${side}`] ??= { w: Math.max(0, gap), type: 'dxa' };
			}
		}
		const floating = table.tblpPr as XmlAttributes | undefined;
		if (floating && floating.tblpX === undefined && !floating.tblpXSpec && floating.tblpY === undefined && !floating.tblpYSpec) {
			delete table.tblpPr;
		}
		const firstJoin = mergeFlags.find(flag => flag);
		cells.forEach((cell, index) => {
			cell.joined =
				index > 0 && !!mergeFlags[index] && !!mergeFlags[index - 1] && mergeFlags[index] !== 3 && mergeFlags[index] !== firstJoin;
		});
		return { left: this.edges[0] ?? 0, props: this.rowProps, tableProps: table, cells };
	}
}
const setMargins = (target: Props, group: string, operand: Buffer): void =>
	SIDES.slice(0, 4).forEach((side, index) => {
		if ((operand[2] >> index) & 1 && operand[3] === 3) {
			target[`${group}/${side}`] = { w: u16(operand, 4), type: 'dxa' };
		}
	});
const setCellBorders = (cell: Cell, sides: number, border: XmlAttributes | undefined): void => {
	if (border) {
		[...SIDES.slice(0, 4), 'tl2br', 'tr2bl'].forEach((side, index) => {
			if ((sides >> index) & 1) {
				cell.props[`tcBorders/${side}`] = border;
			}
		});
	}
};
function setFlow(cell: Cell, flowCode: number, alignCode: number): void {
	const direction = ({ 1: 'tbRl', 3: 'btLr', 4: 'lrTbV', 5: 'tbRlV' } as Record<number, string>)[flowCode];
	if (direction) {
		cell.props.textDirection = { val: direction };
	}
	if (alignCode) {
		cell.props.vAlign = { val: alignCode === 1 ? 'center' : 'bottom' };
	}
}
