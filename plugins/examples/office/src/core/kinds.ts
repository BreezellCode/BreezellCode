/** Which page shows a file, by the ending of its name. */
export type Kind = 'sheet' | 'document' | 'pdf' | 'slides' | 'picture';
export const ENDINGS: Record<Kind, readonly string[]> = {
	sheet: ['xlsx', 'xlsm', 'xltx', 'xltm', 'csv', 'tsv', 'tab', 'xls', 'xlt', 'ods', 'xlsb', 'et', 'ett'],
	document: ['docx', 'docm', 'dotx', 'dotm', 'doc', 'dot', 'rtf', 'odt', 'ott', 'fodt', 'wps', 'wpt'],
	pdf: ['pdf'],
	slides: ['pptx', 'pptm', 'ppsx', 'ppsm', 'potx', 'potm', 'ppt', 'pps', 'dps', 'dpt'],
	picture: ['png', 'jpg', 'jpeg', 'jfif', 'gif', 'webp', 'bmp', 'avif', 'svg', 'ico', 'tif', 'tiff'],
};
export const extensionOf = (name: string): string => /\.([^./\\]+)$/.exec(name)?.[1]?.toLowerCase() ?? '';
const KIND_OF_ENDING = new Map(
	Object.entries(ENDINGS).flatMap(([kind, endings]) => endings.map(ending => [ending, kind as Kind] as const)),
);
export const kindOf = (name: string): Kind | undefined => KIND_OF_ENDING.get(extensionOf(name));

/** Formats that are read but not written: such a file is saved as a new one of the present format, and the old one stays as it is. */
const PRESENT_FORMAT: Record<string, string> = {
	xls: 'xlsx',
	xlt: 'xlsx',
	ods: 'xlsx',
	xlsb: 'xlsx',
	et: 'xlsx',
	ett: 'xlsx',
	doc: 'docx',
	dot: 'docx',
	rtf: 'docx',
	odt: 'docx',
	ott: 'docx',
	fodt: 'docx',
	wps: 'docx',
	wpt: 'docx',
	ppt: 'pptx',
	pps: 'pptx',
	dps: 'pptx',
	dpt: 'pptx',
	svg: 'png',
	ico: 'png',
	tif: 'png',
	tiff: 'png',
	avif: 'png',
};
export const newerName = (name: string): string | undefined => {
	const extension = PRESENT_FORMAT[extensionOf(name)];
	return extension && `${name.slice(0, -extensionOf(name).length)}${extension}`;
};
/** What a file of this kind can be saved as, the first one unless its name says another. */
export const WRITABLE_EXTENSIONS: Record<Kind, readonly string[]> = {
	sheet: ['xlsx', 'xlsm', 'xltx', 'csv', 'tsv'],
	document: ['docx', 'docm', 'dotx'],
	pdf: ['pdf'],
	slides: ['pptx', 'pptm', 'ppsx', 'potx'],
	picture: ['png', 'jpg', 'webp'],
};
