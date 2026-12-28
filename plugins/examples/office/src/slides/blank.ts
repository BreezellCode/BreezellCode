import { Package } from '../core/zip';
import { HEAD, NS, TYPE } from './parts';

const WIDTH = 12192000;
const HEIGHT = 6858000;
const box = (x: number, y: number, w: number, h: number) =>
	`<p:spPr><a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${w}" cy="${h}"/></a:xfrm></p:spPr>`;
type Place = [
	type: string,
	idx: number,
	name: string,
	at: [number, number, number, number] | undefined,
	style?: string,
	anchor?: string,
	levels?: boolean,
];
const LEVELS = ['Click to edit Master text styles', 'Second level', 'Third level', 'Fourth level', 'Fifth level']
	.map((text, level) => `<a:p>${level ? `<a:pPr lvl="${level}"/>` : ''}<a:r><a:rPr/><a:t>${text}</a:t></a:r></a:p>`)
	.join('');
const FOOTER_TEXTS: Record<string, string> = {
	dt: '<a:p><a:endParaRPr/></a:p>',
	ftr: '<a:p><a:endParaRPr/></a:p>',
	sldNum: '<a:p><a:fld id="{B1A2C3D4-0002-4A5B-8C6D-000000000002}" type="slidenum"><a:rPr/><a:t>‹#›</a:t></a:fld><a:endParaRPr/></a:p>',
};
const placeXml = ([type, idx, name, at, style = '', anchor, levels]: Place, index: number): string =>
	`<p:sp><p:nvSpPr><p:cNvPr id="${index + 2}" name="${name}"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph${type === 'obj' ? '' : ` type="${type}"`}${idx ? ` idx="${idx}"` : ''}${/^(dt|ftr|sldNum)$/.test(type) ? ' sz="quarter"' : ''}/></p:nvPr></p:nvSpPr>${at ? box(...at) : '<p:spPr/>'}<p:txBody><a:bodyPr${anchor ? ` anchor="${anchor}"` : ''}><a:normAutofit/></a:bodyPr>${style ? `<a:lstStyle>${style}</a:lstStyle>` : '<a:lstStyle/>'}${FOOTER_TEXTS[type] ?? (/itle$/.test(type) && type !== 'subTitle' ? '<a:p><a:r><a:rPr/><a:t>Click to edit Master title style</a:t></a:r></a:p>' : levels === false || type === 'subTitle' || type === 'pic' ? '<a:p><a:r><a:rPr/><a:t>Click to edit Master text styles</a:t></a:r></a:p>' : LEVELS)}</p:txBody></p:sp>`;
const slideTree = (places: Place[]) =>
	`<p:cSld NAME><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>${places.map(placeXml).join('')}</p:spTree></p:cSld>`;
const noBullet = (size: number, bold = '', attributes = '') =>
	`<a:lvl1pPr marL="0" indent="0"${attributes}><a:buNone/><a:defRPr sz="${size}"${bold ? ' b="1"' : ''}/></a:lvl1pPr>`;
const MARGIN = 838200;
const FULL_WIDTH = 10515600;
const FOOTERS: Place[] = [
	['dt', 10, 'Date Placeholder', undefined],
	['ftr', 11, 'Footer Placeholder', undefined],
	['sldNum', 12, 'Slide Number Placeholder', undefined],
];
const LAYOUTS: [name: string, type: string, places: Place[]][] = [
	[
		'Title Slide',
		'title',
		[
			['ctrTitle', 0, 'Title', [1524000, 1122363, 9144000, 2387600], '<a:lvl1pPr algn="ctr"><a:defRPr sz="6000"/></a:lvl1pPr>', 'b'],
			['subTitle', 1, 'Subtitle', [1524000, 3602038, 9144000, 1655762], noBullet(2400, '', ' algn="ctr"')],
		],
	],
	[
		'Title and Content',
		'obj',
		[
			['title', 0, 'Title', undefined],
			['obj', 1, 'Content Placeholder', undefined],
		],
	],
	[
		'Section Header',
		'secHead',
		[
			['title', 0, 'Title', [831850, 1709738, FULL_WIDTH, 2852737], '<a:lvl1pPr><a:defRPr sz="6000"/></a:lvl1pPr>', 'b'],
			['body', 1, 'Text Placeholder', [831850, 4589463, FULL_WIDTH, 1500187], noBullet(2400), undefined, false],
		],
	],
	[
		'Two Content',
		'twoObj',
		[
			['title', 0, 'Title', undefined],
			['obj', 1, 'Content Placeholder', [MARGIN, 1825625, 5181600, 4351338]],
			['obj', 2, 'Content Placeholder', [6172200, 1825625, 5181600, 4351338]],
		],
	],
	[
		'Comparison',
		'twoTxTwoObj',
		[
			['title', 0, 'Title', [839788, 365125, FULL_WIDTH, 1325563]],
			['body', 1, 'Text Placeholder', [839788, 1681163, 5157787, 823912], noBullet(2400, 'b'), 'b', false],
			['obj', 2, 'Content Placeholder', [839788, 2505075, 5157787, 3684588]],
			['body', 3, 'Text Placeholder', [6172200, 1681163, 5183188, 823912], noBullet(2400, 'b'), 'b', false],
			['obj', 4, 'Content Placeholder', [6172200, 2505075, 5183188, 3684588]],
		],
	],
	['Title Only', 'titleOnly', [['title', 0, 'Title', undefined]]],
	['Blank', 'blank', []],
	[
		'Content with Caption',
		'objTx',
		[
			['title', 0, 'Title', [839788, 457200, 3932237, 1600200], '<a:lvl1pPr><a:defRPr sz="3200"/></a:lvl1pPr>', 'b'],
			['obj', 1, 'Content Placeholder', [5183188, 987425, 6172200, 4873625]],
			['body', 2, 'Text Placeholder', [839788, 2057400, 3932237, 3811588], noBullet(1600), undefined, false],
		],
	],
	[
		'Picture with Caption',
		'picTx',
		[
			['title', 0, 'Title', [839788, 457200, 3932237, 1600200], '<a:lvl1pPr><a:defRPr sz="3200"/></a:lvl1pPr>', 'b'],
			['pic', 1, 'Picture Placeholder', [5183188, 987425, 6172200, 4873625], noBullet(3200)],
			['body', 2, 'Text Placeholder', [839788, 2057400, 3932237, 3811588], noBullet(1600), undefined, false],
		],
	],
];
const COLORS: Record<string, string> = {
	dk1: '000000',
	lt1: 'FFFFFF',
	dk2: '1F2A44',
	lt2: 'E9ECF2',
	accent1: '2F6DB5',
	accent2: 'E07B39',
	accent3: '3F9C6D',
	accent4: 'E2B23B',
	accent5: '7A5BA7',
	accent6: '3BA3B8',
	hlink: '0B63C5',
	folHlink: '7A5BA7',
};
const fontsXml = (name: string, lightSuffix: string) =>
	`<a:latin typeface="${name}"/><a:ea typeface=""/><a:cs typeface=""/><a:font script="Jpan" typeface="游ゴシック${lightSuffix}"/><a:font script="Hang" typeface="맑은 고딕"/><a:font script="Hans" typeface="等线${lightSuffix}"/><a:font script="Hant" typeface="微軟正黑體"/>`;
const themeFill = '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>';
const lineXml = (width: number) =>
	`<a:ln w="${width}" cap="flat" cmpd="sng" algn="ctr">${themeFill}<a:prstDash val="solid"/><a:miter lim="800000"/></a:ln>`;
export const THEME = `${HEAD}<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Office Theme"><a:themeElements><a:clrScheme name="Breezell">${Object.entries(
	COLORS,
)
	.map(([slot, rgb]) => `<a:${slot}><a:srgbClr val="${rgb}"/></a:${slot}>`)
	.join(
		'',
	)}</a:clrScheme><a:fontScheme name="Breezell"><a:majorFont>${fontsXml('Calibri Light', ' Light')}</a:majorFont><a:minorFont>${fontsXml('Calibri', '')}</a:minorFont></a:fontScheme><a:fmtScheme name="Office"><a:fillStyleLst>${themeFill.repeat(3)}</a:fillStyleLst><a:lnStyleLst>${lineXml(6350)}${lineXml(12700)}${lineXml(19050)}</a:lnStyleLst><a:effectStyleLst>${'<a:effectStyle><a:effectLst/></a:effectStyle>'.repeat(3)}</a:effectStyleLst><a:bgFillStyleLst>${themeFill.repeat(3)}</a:bgFillStyleLst></a:fmtScheme></a:themeElements><a:objectDefaults/><a:extraClrSchemeLst/></a:theme>`;
const masterXml = (): string => {
	const footerStyle = (align: string) =>
		`<a:lvl1pPr algn="${align}"><a:defRPr sz="1200"><a:solidFill><a:schemeClr val="tx1"><a:tint val="75000"/></a:schemeClr></a:solidFill></a:defRPr></a:lvl1pPr>`;
	const footers: Place[] = [
		['dt', 2, 'Date Placeholder', [MARGIN, 6356350, 2743200, 365125], footerStyle('l'), 'ctr'],
		['ftr', 3, 'Footer Placeholder', [4038600, 6356350, 4114800, 365125], footerStyle('ctr'), 'ctr'],
		['sldNum', 4, 'Slide Number Placeholder', [8610600, 6356350, 2743200, 365125], footerStyle('r'), 'ctr'],
	];
	const levelXml = (no: number, size: number, isBody: boolean) =>
		`<a:lvl${no}pPr marL="${isBody ? 228600 + 457200 * (no - 1) : 457200 * (no - 1)}"${isBody ? ' indent="-228600"' : ''} algn="l" defTabSz="914400" rtl="0" eaLnBrk="1" latinLnBrk="0" hangingPunct="1">${isBody ? `<a:lnSpc><a:spcPct val="90000"/></a:lnSpc><a:spcBef><a:spcPts val="${no === 1 ? 1000 : 500}"/></a:spcBef><a:buFont typeface="Arial"/><a:buChar char="•"/>` : ''}<a:defRPr sz="${size}" kern="1200"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill><a:latin typeface="+mn-lt"/><a:ea typeface="+mn-ea"/><a:cs typeface="+mn-cs"/></a:defRPr></a:lvl${no}pPr>`;
	return `${HEAD}<p:sldMaster ${NS}>${slideTree([
		['title', 0, 'Title Placeholder', [MARGIN, 365125, FULL_WIDTH, 1325563], '', 'ctr'],
		['body', 1, 'Text Placeholder', [MARGIN, 1825625, FULL_WIDTH, 4351338]],
		...footers,
	])
		.replace(' NAME', '')
		.replace(
			'<p:spTree>',
			'<p:bg><p:bgRef idx="1001"><a:schemeClr val="bg1"/></p:bgRef></p:bg><p:spTree>',
		)}<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/><p:sldLayoutIdLst>${LAYOUTS.map((_layout, index) => `<p:sldLayoutId id="${2147483649 + index}" r:id="rId${index + 1}"/>`).join('')}</p:sldLayoutIdLst><p:txStyles><p:titleStyle><a:lvl1pPr algn="l" defTabSz="914400" rtl="0" eaLnBrk="1" latinLnBrk="0" hangingPunct="1"><a:lnSpc><a:spcPct val="90000"/></a:lnSpc><a:spcBef><a:spcPct val="0"/></a:spcBef><a:buNone/><a:defRPr sz="4400" kern="1200"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill><a:latin typeface="+mj-lt"/><a:ea typeface="+mj-ea"/><a:cs typeface="+mj-cs"/></a:defRPr></a:lvl1pPr></p:titleStyle><p:bodyStyle>${[2800, 2400, 2000, 1800, 1800, 1800, 1800, 1800, 1800].map((size, index) => levelXml(index + 1, size, true)).join('')}</p:bodyStyle><p:otherStyle>${Array.from({ length: 9 }, (_none, index) => levelXml(index + 1, 1800, false)).join('')}</p:otherStyle></p:txStyles></p:sldMaster>`;
};
/** A presentation with the usual layouts and one title slide; without slides when others put theirs in. */
export function newDeck(withTitleSlide = true, width = WIDTH, height = HEIGHT): Package {
	const pkg = Package.empty();
	const xmlType = 'application/xml';
	pkg.set(
		'[Content_Types].xml',
		`${HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="${xmlType}"/></Types>`,
	);
	const add = (part: string, text: string, type: string) => {
		pkg.set(part, text);
		pkg.contentType(part, type);
	};
	const masterPart = 'ppt/slideMasters/slideMaster1.xml';
	const mainPart = 'ppt/presentation.xml';
	const themePart = 'ppt/theme/theme1.xml';
	pkg.relate('', 'officeDocument', mainPart);
	LAYOUTS.forEach(([name, type, places], index) => {
		const part = `ppt/slideLayouts/slideLayout${index + 1}.xml`;
		add(
			part,
			`${HEAD}<p:sldLayout ${NS} type="${type}" preserve="1">${slideTree([...places, ...FOOTERS]).replace('NAME', `name="${name}"`)}<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>`,
			`${TYPE}slideLayout+xml`,
		);
		pkg.relate(part, 'slideMaster', masterPart);
		pkg.relate(masterPart, 'slideLayout', part);
	});
	pkg.relate(masterPart, 'theme', themePart);
	add(masterPart, masterXml(), `${TYPE}slideMaster+xml`);
	add(themePart, THEME, 'application/vnd.openxmlformats-officedocument.theme+xml');
	const masterRelation = pkg.relate(mainPart, 'slideMaster', masterPart);
	const slideRelation = withTitleSlide ? pkg.relate(mainPart, 'slide', 'ppt/slides/slide1.xml') : '';
	if (withTitleSlide) {
		add(
			'ppt/slides/slide1.xml',
			`${HEAD}<p:sld ${NS}>${slideTree(LAYOUTS[0][2].map(([type, idx, name]): Place => [type, idx, name, undefined]))
				.replace(' NAME', '')
				.replace(/<a:normAutofit\/>/g, '')
				.replace(/<a:p>.*?<\/a:p>/g, '<a:p><a:endParaRPr/></a:p>')}<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`,
			`${TYPE}slide+xml`,
		);
		pkg.relate('ppt/slides/slide1.xml', 'slideLayout', 'ppt/slideLayouts/slideLayout1.xml');
	}
	add(
		mainPart,
		`${HEAD}<p:presentation ${NS} saveSubsetFonts="1"><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="${masterRelation}"/></p:sldMasterIdLst>${withTitleSlide ? `<p:sldIdLst><p:sldId id="256" r:id="${slideRelation}"/></p:sldIdLst>` : ''}<p:sldSz cx="${width}" cy="${height}"/><p:notesSz cx="6858000" cy="9144000"/><p:defaultTextStyle>${Array.from({ length: 9 }, (_, level) => `<a:lvl${level + 1}pPr marL="${457200 * level}" algn="l" defTabSz="914400" rtl="0" eaLnBrk="1" latinLnBrk="0" hangingPunct="1"><a:defRPr sz="1800" kern="1200"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill><a:latin typeface="+mn-lt"/><a:ea typeface="+mn-ea"/><a:cs typeface="+mn-cs"/></a:defRPr></a:lvl${level + 1}pPr>`).join('')}</p:defaultTextStyle></p:presentation>`,
		`${TYPE}presentation.main+xml`,
	);
	add('ppt/presProps.xml', `${HEAD}<p:presentationPr ${NS}/>`, `${TYPE}presProps+xml`);
	pkg.relate(mainPart, 'presProps', 'ppt/presProps.xml');
	add(
		'ppt/tableStyles.xml',
		`${HEAD}<a:tblStyleLst xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" def="{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}"/>`,
		`${TYPE}tableStyles+xml`,
	);
	pkg.relate(mainPart, 'tableStyles', 'ppt/tableStyles.xml');
	add(
		'docProps/app.xml',
		`${HEAD}<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>Breezell</Application></Properties>`,
		'application/vnd.openxmlformats-officedocument.extended-properties+xml',
	);
	pkg.relate('', 'extended-properties', 'docProps/app.xml');
	return pkg;
}
