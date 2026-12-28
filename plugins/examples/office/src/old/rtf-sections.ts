import { XmlAttributes, propsXml, Props } from './docx-props';
import type { SectionState } from './rtf-state';

type Numbers = Readonly<Record<string, number>>;

const NOTE_FORMATS = ['decimal', 'lowerLetter', 'upperLetter', 'lowerRoman', 'upperRoman', 'chicago'];
/** The pages of a section, as Word has them. */
export function sectionXml({ numbers, props: ownProps, columns, headRefs, borders }: SectionState, docNumbers: Numbers): string {
	const sectionProps: Props = { ...ownProps };
	const width = numbers.pgwsxn ?? docNumbers.paperw ?? 12240;
	const height = numbers.pghsxn ?? docNumbers.paperh ?? 15840;
	const isLandscape = !!(ownProps.pgSz ?? docNumbers.landscape);
	const colCount = Math.max(1, Math.min(45, numbers.cols ?? 1));
	sectionProps.pgSz = { w: Math.max(144, width), h: Math.max(144, height), orient: isLandscape ? 'landscape' : undefined };
	sectionProps.pgMar = {
		top: numbers.margtsxn ?? docNumbers.margt ?? 1440,
		right: Math.max(0, numbers.margrsxn ?? docNumbers.margr ?? 1800),
		bottom: numbers.margbsxn ?? docNumbers.margb ?? 1440,
		left: Math.max(0, numbers.marglsxn ?? docNumbers.margl ?? 1800),
		header: Math.max(0, numbers.headery ?? docNumbers.headery ?? 720),
		footer: Math.max(0, numbers.footery ?? docNumbers.footery ?? 720),
		gutter: Math.max(0, numbers.guttersxn ?? docNumbers.gutter ?? 0),
	};
	const separator = ownProps.cols ? { sep: 1 } : {};
	sectionProps.cols =
		colCount > 1 && columns.length
			? `<w:cols w:num="${colCount}"${separator.sep ? ' w:sep="1"' : ''} w:equalWidth="0">${Array.from({ length: colCount }, (_, index) => `<w:col w:w="${Math.max(1, columns[index]?.[0] || 720)}"${columns[index]?.[1] ? ` w:space="${Math.max(0, columns[index][1])}"` : ''}/>`).join('')}</w:cols>`
			: { ...(colCount > 1 ? { num: colCount } : {}), ...separator, space: Math.max(0, numbers.colsx ?? 720) };
	if (numbers.pgnstarts !== undefined && numbers.pgnrestart) {
		sectionProps.pgNumType = { ...(sectionProps.pgNumType as XmlAttributes | undefined), start: Math.max(0, numbers.pgnstarts) };
	}
	if (numbers.linemod) {
		sectionProps.lnNumType = {
			countBy: numbers.linemod,
			start: (numbers.linestarts ?? 1) > 1 ? numbers.linestarts - 1 : undefined,
			distance: numbers.linex,
			restart: ['newPage', 'newSection', 'continuous'][numbers.lines ?? 1],
		};
	}
	if (numbers.sectlinegrid && sectionProps.docGrid) {
		sectionProps.docGrid = {
			...(sectionProps.docGrid as XmlAttributes),
			linePitch: numbers.sectlinegrid,
			charSpace: numbers.sectexpand,
		};
	} else {
		delete sectionProps.docGrid;
	}
	const bordersXml = ['top', 'left', 'bottom', 'right']
		.map(side => (borders[side] && (borders[side] as XmlAttributes).val !== 'nil' ? propsXml({ [side]: borders[side] }, 'row') : ''))
		.join('');
	if (bordersXml) {
		sectionProps.pgBorders = `<w:pgBorders${(docNumbers.pgbrdropt ?? 0) & 32 ? ' w:offsetFrom="page"' : ''}>${bordersXml}</w:pgBorders>`;
	}
	addNoteProps(sectionProps, 'footnotePr', 'ftn', 'decimal', numbers, docNumbers);
	addNoteProps(sectionProps, 'endnotePr', 'aftn', 'lowerRoman', numbers, docNumbers);
	return `<w:sectPr>${['header even', 'header default', 'footer even', 'footer default', 'header first', 'footer first'].map(kind => headRefs[kind] ?? '').join('')}${propsXml(sectionProps, 's')}</w:sectPr>`;
}
/** `word`: what the names of the file begin with for these notes. */
function addNoteProps(
	sectionProps: Props,
	element: string,
	word: string,
	defaultFormat: string,
	numbers: Numbers,
	docNumbers: Numbers,
): void {
	const start = numbers[`s${word}start`] ?? docNumbers[`${word}start`];
	const restart = docNumbers[`${word}rstpg`] ? 'eachPage' : docNumbers[`${word}restart`] ? 'eachSect' : undefined;
	const format = NOTE_FORMATS[docNumbers[`${word}nfc`] ?? -1];
	if (format && format !== defaultFormat) {
		sectionProps[`${element}/numFmt`] = { val: format };
	}
	if (start !== undefined && start > 1) {
		sectionProps[`${element}/numStart`] = { val: start };
	}
	if (restart) {
		sectionProps[`${element}/numRestart`] = { val: restart };
	}
}
