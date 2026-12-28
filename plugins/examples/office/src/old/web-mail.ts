export interface PageFile {
	type: string;
	location: string;
	id: string;
	body: Buffer;
}
/** What a file begins with that is written like a mail. */
export const MAIL_START = /^(?:[\w-]+:[^\n]*\r?\n(?:[ \t][^\n]*\r?\n)*)*MIME-Version:/i;
/** The files in one that is written like a mail. */
export function mailFiles(text: string, depth = 0): PageFile[] {
	const headerEnd = /\r?\n\r?\n/.exec(text);
	if (!headerEnd || depth > 5) {
		return [];
	}
	const header = text.slice(0, headerEnd.index).replace(/\r?\n[ \t]+/g, ' ');
	const body = text.slice(headerEnd.index + headerEnd[0].length);
	const headerValue = (name: string) => new RegExp(`^${name}:\\s*(.*)$`, 'im').exec(header)?.[1].trim() ?? '';
	const type = headerValue('Content-Type');
	const encoding = headerValue('Content-Transfer-Encoding').toLowerCase();
	const boundary = /boundary="?([^";]+)/i.exec(type)?.[1];
	if (boundary) {
		return body
			.split(`--${boundary}`)
			.slice(1)
			.filter(part => !part.startsWith('--'))
			.flatMap(part => mailFiles(part.replace(/^[ \t]*\r?\n/, ''), depth + 1));
	}
	return [
		{
			type,
			location: headerValue('Content-Location'),
			id: headerValue('Content-ID').replace(/[<>]/g, ''),
			body:
				encoding === 'base64'
					? Buffer.from(body, 'base64')
					: Buffer.from(
							encoding === 'quoted-printable'
								? body
										.replace(/=[ \t]*\r?\n/g, '')
										.replace(/=([\da-f]{2})/gi, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)))
								: body,
							'latin1',
						),
		},
	];
}
