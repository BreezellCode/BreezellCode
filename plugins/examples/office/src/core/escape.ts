const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
export const unescapeXml = (text: string): string =>
	text.includes('&')
		? text.replace(/&(?:#x([0-9a-f]+)|#(\d+)|(\w+));/gi, (whole, hex, dec, name) => {
				if (name) {
					return Object.hasOwn(ENTITIES, name) ? ENTITIES[name] : whole;
				}
				const code = hex ? parseInt(hex, 16) : +dec;
				return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
			})
		: text;
/** Text for an element; what XML cannot hold is left out. */
export const escapeText = (text: string): string =>
	text
		.replace(
			/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g,
			'',
		)
		.replace(/[&<>]/g, char => (char === '&' ? '&amp;' : char === '<' ? '&lt;' : '&gt;'));
export const escapeAttr = (text: string): string =>
	escapeText(text)
		.replace(/"/g, '&quot;')
		.replace(/[\t\n\r]/g, char => `&#${char.charCodeAt(0)};`);
