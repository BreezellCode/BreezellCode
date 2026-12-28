/** Names and numbers that the older formats have in common. */

const numbered = (pattern: string, from: number, to: number): string[] =>
	Array.from({ length: to - from + 1 }, (_, index) => pattern.replace('#', String(from + index)));
/** The names of Word's own styles, in the order of their numbers in the old files. */
export const STYLE_NAMES: string[] = [
	...['Normal'],
	...numbered('heading #', 1, 9),
	...numbered('index #', 1, 9),
	...numbered('toc #', 1, 9),
	...'Normal Indent|footnote text|annotation text|header|footer|index heading|caption|table of figures|envelope address|envelope return|footnote reference|annotation reference|line number|page number|endnote reference|endnote text|table of authorities|macro|toa heading|List|List Bullet|List Number'.split(
		'|',
	),
	...numbered('List #', 2, 5),
	...numbered('List Bullet #', 2, 5),
	...numbered('List Number #', 2, 5),
	...'Title|Closing|Signature|Default Paragraph Font|Body Text|Body Text Indent|List Continue'.split('|'),
	...numbered('List Continue #', 2, 5),
	...'Message Header|Subtitle|Salutation|Date|Body Text First Indent|Body Text First Indent 2|Note Heading|Body Text 2|Body Text 3|Body Text Indent 2|Body Text Indent 3|Block Text|Hyperlink|FollowedHyperlink|Strong|Emphasis|Document Map|Plain Text|E-mail Signature|HTML Top of Form|HTML Bottom of Form|Normal (Web)|HTML Acronym|HTML Address|HTML Cite|HTML Code|HTML Definition|HTML Keyboard|HTML Preformatted|HTML Sample|HTML Typewriter|HTML Variable|Normal Table|annotation subject|No List|Outline List 1|Outline List 2|Outline List 3'.split(
		'|',
	),
	...['Simple', 'Classic', 'Colorful', 'Columns', 'Grid', 'List', '3D effects'].flatMap(name =>
		numbered(`Table ${name} #`, 1, { Simple: 3, Classic: 4, Colorful: 3, Columns: 5, Grid: 8, List: 8 }[name] ?? 3),
	),
	...'Table Contemporary|Table Elegant|Table Professional|Table Subtle 1|Table Subtle 2|Table Web 1|Table Web 2|Table Web 3|Balloon Text|Table Grid|Table Theme'.split(
		'|',
	),
];
export const LATER_STYLE_NAMES: Record<number, string> = {
	156: 'Placeholder Text',
	157: 'No Spacing',
	179: 'List Paragraph',
	180: 'Quote',
	181: 'Intense Quote',
	260: 'Subtle Emphasis',
	261: 'Intense Emphasis',
	262: 'Subtle Reference',
	263: 'Intense Reference',
	264: 'Book Title',
	265: 'Bibliography',
	266: 'TOC Heading',
};
const KNOWN_NAMES = new Map([...STYLE_NAMES, ...Object.values(LATER_STYLE_NAMES)].map(name => [name.toLowerCase(), name]));
/** A style's name as Word spells its own: also the headings of Word in other languages. */
export const styleName = (name: string): string => {
	const headingMatch = /^(?:heading|標題|标题|見出し|제목|Überschrift|Titre|Título|Titolo|Заголовок|Kop|Nagłówek)\s*([1-9])$/i.exec(name);
	return headingMatch
		? `heading ${headingMatch[1]}`
		: (KNOWN_NAMES.get(name.toLowerCase()) ??
				(/^(?:內文|内文|正文|標準|標準の表示|표준|바탕글|Standard)$/.test(name) ? 'Normal' : name));
};
/** How numbers of lists, pages and notes look, by their number in the old files. */
const FORMATS =
	'decimal upperRoman lowerRoman upperLetter lowerLetter ordinal cardinalText ordinalText hex chicago ideographDigital japaneseCounting aiueo iroha decimalFullWidth decimalHalfWidth japaneseLegal japaneseDigitalTenThousand decimalEnclosedCircle decimalFullWidth2 aiueoFullWidth irohaFullWidth decimalZero bullet ganada chosung decimalEnclosedFullstop decimalEnclosedParen decimalEnclosedCircleChinese ideographEnclosedCircle ideographTraditional ideographZodiac ideographZodiacTraditional taiwaneseCounting ideographLegalTraditional taiwaneseCountingThousand taiwaneseDigital chineseCounting chineseLegalSimplified chineseCountingThousand decimal koreanDigital koreanCounting koreanLegal koreanDigital2 hebrew1 arabicAlpha hebrew2 arabicAbjad hindiVowels hindiConsonants hindiNumbers hindiCounting thaiLetters thaiNumbers thaiCounting vietnameseCounting numberInDash russianLower russianUpper'.split(
		' ',
	);
export const numberFormat = (code: number): string => (code === 255 ? 'none' : (FORMATS[code] ?? 'decimal'));
/** The shapes of the drawing layer, by their number in the old files. */
const SHAPES =
	' rect roundRect ellipse diamond triangle rtTriangle parallelogram trapezoid hexagon octagon plus star5 rightArrow rightArrow homePlate cube wedgeRoundRectCallout star16 arc line plaque can donut            straightConnector1 bentConnector2 bentConnector3 bentConnector4 bentConnector5 curvedConnector2 curvedConnector3 curvedConnector4 curvedConnector5 callout1 callout2 callout3 accentCallout1 accentCallout2 accentCallout3 borderCallout1 borderCallout2 borderCallout3 accentBorderCallout1 accentBorderCallout2 accentBorderCallout3 ribbon ribbon2 chevron pentagon noSmoking star8 star16 star32 wedgeRectCallout wedgeRoundRectCallout wedgeEllipseCallout wave foldedCorner leftArrow downArrow upArrow leftRightArrow upDownArrow irregularSeal1 irregularSeal2 lightningBolt heart rect quadArrow leftArrowCallout rightArrowCallout upArrowCallout downArrowCallout leftRightArrowCallout upDownArrowCallout quadArrowCallout bevel leftBracket rightBracket leftBrace rightBrace leftUpArrow bentUpArrow bentArrow star24 stripedRightArrow notchedRightArrow blockArc smileyFace verticalScroll horizontalScroll circularArrow circularArrow uturnArrow curvedRightArrow curvedLeftArrow curvedUpArrow curvedDownArrow cloudCallout ellipseRibbon ellipseRibbon2 flowChartProcess flowChartDecision flowChartInputOutput flowChartPredefinedProcess flowChartInternalStorage flowChartDocument flowChartMultidocument flowChartTerminator flowChartPreparation flowChartManualInput flowChartManualOperation flowChartConnector flowChartPunchedCard flowChartPunchedTape flowChartSummingJunction flowChartOr flowChartCollate flowChartSort flowChartExtract flowChartMerge flowChartOfflineStorage flowChartOnlineStorage flowChartMagneticTape flowChartMagneticDisk flowChartMagneticDrum flowChartDisplay flowChartDelay'.split(
		' ',
	);
export const shapeName = (code: number): string =>
	SHAPES[code] ||
	(
		{
			176: 'flowChartAlternateProcess',
			177: 'flowChartOffpageConnector',
			183: 'sun',
			184: 'moon',
			185: 'bracketPair',
			186: 'bracePair',
			187: 'star4',
			188: 'doubleWave',
		} as Record<number, string>
	)[code] ||
	'rect';
/** Whether Word knows a shape by this name. */
export const isShape = (name: string): boolean => !!name && SHAPES.includes(name);
/** The colours a text marker has in Word. */
export const HIGHLIGHT_NAMES: Record<string, string> = {
	'000000': 'black',
	'0000FF': 'blue',
	'00FFFF': 'cyan',
	'00FF00': 'green',
	FF00FF: 'magenta',
	FF0000: 'red',
	FFFF00: 'yellow',
	FFFFFF: 'white',
	'000080': 'darkBlue',
	'008080': 'darkCyan',
	'008000': 'darkGreen',
	'800080': 'darkMagenta',
	'800000': 'darkRed',
	'808000': 'darkYellow',
	'808080': 'darkGray',
	C0C0C0: 'lightGray',
};
const PERCENTS = [5, 10, 12, 15, 20, 25, 30, 35, 37, 40, 45, 50, 55, 60, 62, 65, 70, 75, 80, 85, 87, 90, 95];
/** A shading of so many hundredths. */
export const shadingPattern = (hundredths: number): string =>
	hundredths <= 0
		? 'clear'
		: hundredths >= 100
			? 'solid'
			: `pct${PERCENTS.reduce((best, candidate) => (Math.abs(candidate - hundredths) < Math.abs(best - hundredths) ? candidate : best))}`;

/** Whether a byte begins a sign of two bytes on this code page. */
export const isLeadByte = (byte: number, codePage: number): boolean =>
	codePage === 932
		? (byte > 0x80 && byte < 0xa0) || (byte > 0xdf && byte < 0xfd)
		: (codePage === 936 || codePage === 949 || codePage === 950) && byte > 0x80 && byte < 0xff;
const LANGUAGES: Record<number, string> = {
	0x401: 'ar-SA',
	0x402: 'bg-BG',
	0x403: 'ca-ES',
	0x404: 'zh-TW',
	0x405: 'cs-CZ',
	0x406: 'da-DK',
	0x407: 'de-DE',
	0x408: 'el-GR',
	0x409: 'en-US',
	0x40a: 'es-ES',
	0x40b: 'fi-FI',
	0x40c: 'fr-FR',
	0x40d: 'he-IL',
	0x40e: 'hu-HU',
	0x410: 'it-IT',
	0x411: 'ja-JP',
	0x412: 'ko-KR',
	0x413: 'nl-NL',
	0x414: 'nb-NO',
	0x415: 'pl-PL',
	0x416: 'pt-BR',
	0x418: 'ro-RO',
	0x419: 'ru-RU',
	0x41a: 'hr-HR',
	0x41b: 'sk-SK',
	0x41d: 'sv-SE',
	0x41e: 'th-TH',
	0x41f: 'tr-TR',
	0x421: 'id-ID',
	0x422: 'uk-UA',
	0x42a: 'vi-VN',
	0x804: 'zh-CN',
	0x807: 'de-CH',
	0x809: 'en-GB',
	0x80a: 'es-MX',
	0x816: 'pt-PT',
	0xc04: 'zh-HK',
	0xc07: 'de-AT',
	0xc09: 'en-AU',
	0xc0a: 'es-ES',
	0xc0c: 'fr-CA',
	0x1004: 'zh-SG',
	0x1009: 'en-CA',
};
export const languageCode = (code: number): string | undefined => LANGUAGES[code];
/** A moment as Word writes it, from the packed form of the old files. */
export const dateOf = (packed: number): string | undefined => {
	const twoDigits = (value: number) => String(value).padStart(2, '0');
	const month = (packed >>> 16) & 15;
	const day = (packed >>> 11) & 31;
	const hour = (packed >>> 6) & 31;
	const minute = packed & 63;
	return month < 1 || month > 12 || !day || hour > 23 || minute > 59
		? undefined
		: `${1900 + ((packed >>> 20) & 511)}-${twoDigits(month)}-${twoDigits(day)}T${twoDigits(hour)}:${twoDigits(minute)}:00Z`;
};
