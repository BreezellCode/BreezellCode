import { Flow, formField } from './docx-flow';
import type { Level } from './docx-out';
import { hexByte } from './rtf-props';
import { ListOverride, newLetters, newParagraph } from './rtf-state';
import type { WordHandler } from './rtf-words';

/** Groups that are of no use here. */
export const IGNORED_GROUPS = new Set(
	'nonshppict shprslt listname levelnumbers listtext rxe bxe ixe private comment fchars lchars objdata objclass objname panose falt fname creatim revtim printim buptim operator company manager category hlinkbase filetbl themedata ftnsep ftnsepc ftncn aftnsep aftnsepc aftncn template nonesttables xmlns mmathPict'.split(
		' ',
	),
);
/** Groups that begin with these words hold something of their own. */
export const GROUP_WORDS: Record<string, WordHandler> = {
	fonttbl: (reader, state) => {
		state.listOf = 'fonts';
		state.onText = text => {
			if (reader.openFont) {
				reader.openFont.name += text;
			}
		};
		state.onEnd = () => {
			reader.openFont = undefined;
			for (const font of reader.fonts.all.values()) {
				font.name = font.name
					.split(';')[0]
					.replace(/["\u0000-\u001f]/g, '')
					.trim()
					.replace(/ (CE|Cyr|Greek|Tur|Baltic|\((Arabic|Hebrew|Vietnamese|Thai)\))$/i, '')
					.slice(0, 64);
				if (font.name) {
					reader.out.fonts.set(font.name, font);
				}
			}
		};
	},
	colortbl: (reader, state) => {
		state.onText = text => {
			for (const char of text) {
				if (char === ';') {
					reader.colors.push(reader.openColor ? reader.openColor.map(hexByte).join('') : 'auto');
					reader.openColor = undefined;
				}
			}
		};
	},
	stylesheet: (reader, state) => {
		state.listOf = 'styles';
		state.onText = () => {};
		state.onEnd = () => reader.nameStyles();
	},
	revtbl: (reader, state) => {
		let pending = '';
		state.onText = text => {
			pending += text;
			while (pending.includes(';')) {
				const end = pending.indexOf(';');
				reader.authors.push(pending.slice(0, end).trim());
				pending = pending.slice(end + 1);
			}
		};
	},
	listtable: () => {},
	listoverridetable: () => {},
	shppict: () => {},
	shpinst: () => {},
	ud: () => {},
	fldinst: () => {},
	mmath: () => {},
	moMath: () => {},
	moMathPara: () => {},
	list: (reader, state) => {
		const list = { id: 0, levels: [] as Level[] };
		reader.openList = list;
		state.onEnd = () => {
			reader.openList = undefined;
			if (list.levels.length) {
				reader.lists.levels.set(list.id, list.levels);
			}
		};
	},
	listoverride: (reader, state) => {
		const override: ListOverride = { list: 0, number: 0, levels: [] };
		reader.openOverride = override;
		state.onEnd = () => {
			reader.openOverride = undefined;
			reader.lists.write(override);
		};
	},
	lfolevel: (reader, state) => {
		const override: { level: number; start?: number; as?: Level } = { level: reader.openOverride?.levels.length ?? 0 };
		reader.openLevel = override;
		state.onEnd = () => {
			reader.openLevel = undefined;
			if (override.level < 9 && (override.start !== undefined || override.as)) {
				reader.openOverride?.levels.push(override);
			}
		};
	},
	listlevel: (reader, state) => {
		const level: Level = { start: 1, format: 'decimal', text: '', paragraphProps: {}, runProps: {} };
		state.level = level;
		state.letters = newLetters();
		state.paragraph = newParagraph();
		state.onEnd = () => {
			reader.finishLevel(level);
			if (reader.openLevel) {
				reader.openLevel.as = level;
			} else if (reader.openList && reader.openList.levels.length < 9) {
				reader.openList.levels.push(level);
			}
		};
	},
	leveltext: (reader, state) => {
		reader.takeText(text => {
			if (state.level) {
				state.level.text = text.slice(1, 1 + text.charCodeAt(0)).replace(/[\u0000-\u0008]/g, char => `%${char.charCodeAt(0) + 1}`);
			}
		});
	},
	info: (_, state) => {
		state.onText = () => {};
	},
	title: reader =>
		reader.takeText(text => {
			reader.out.info.title = text.trim();
		}),
	subject: reader =>
		reader.takeText(text => {
			reader.out.info.subject = text.trim();
		}),
	author: reader =>
		reader.takeText(text => {
			reader.out.info.creator = text.trim();
		}),
	keywords: reader =>
		reader.takeText(text => {
			reader.out.info.keywords = text.trim();
		}),
	doccomm: reader =>
		reader.takeText(text => {
			reader.out.info.description = text.trim();
		}),
	header: reader => reader.writeHead('header', 'default'),
	headerr: reader => reader.writeHead('header', 'default'),
	headerl: reader => reader.writeHead('header', 'even'),
	headerf: reader => reader.writeHead('header', 'first'),
	footer: reader => reader.writeHead('footer', 'default'),
	footerr: reader => reader.writeHead('footer', 'default'),
	footerl: reader => reader.writeHead('footer', 'even'),
	footerf: reader => reader.writeHead('footer', 'first'),
	footnote: reader => reader.writeNote(),
	annotation: reader => reader.writeComment(),
	atnid: reader =>
		reader.takeText(text => {
			reader.commentParts.short = text.trim();
		}),
	atnauthor: reader =>
		reader.takeText(text => {
			reader.commentParts.author = text.trim();
		}),
	atnref: reader =>
		reader.takeText(text => {
			reader.commentParts.ref = text.trim();
		}),
	atndate: reader =>
		reader.takeText(text => {
			reader.commentParts.date = text.trim();
		}),
	atrfstart: reader => reader.takeText(text => reader.markComment(text, false)),
	atrfend: reader => reader.takeText(text => reader.markComment(text, true)),
	bkmkstart: reader => reader.takeText(text => reader.markBookmark(text, false)),
	bkmkend: reader => reader.takeText(text => reader.markBookmark(text, true)),
	field: (reader, state) => {
		if (state.onText) {
			return;
		}
		const { flow } = state;
		const { rpr, rev } = reader.runLook();
		reader.hasJustEnded = false;
		flow.field('begin', rpr, rev);
		state.onEnd = () => {
			if (state.flow === flow) {
				flow.field('end', rpr, rev);
			}
		};
	},
	fldrslt: (reader, state) => {
		if (!state.onText) {
			const { rpr, rev } = reader.runLook();
			state.flow.field('separate', rpr, rev);
		}
	},
	formfield: (_, state) => {
		const numbers: Record<string, number> = {};
		const texts: Record<string, string> = {};
		state.shape = { numbers, settings: texts };
		state.onText = () => {};
		state.onEnd = outer => {
			const chosen = numbers.ffres === undefined || numbers.ffres === 25 ? (numbers.ffdefres ?? 0) : numbers.ffres;
			outer.flow.form(
				formField({
					kind: numbers.fftype === 1 ? 'check' : numbers.fftype === 2 ? 'list' : 'text',
					name: texts.ffname ?? '',
					help: texts.ffhelptext,
					value: texts.ffdeftext,
					on: chosen === 1,
					items: Object.keys(texts)
						.filter(name => name.startsWith('ffl '))
						.map(name => texts[name]),
					pick: chosen,
				}),
			);
		};
	},
	xe: reader =>
		reader.takeText((text, outer) => {
			const { rpr } = reader.runLook();
			outer.flow.field('begin', rpr);
			outer.flow.text(` XE "${text.replace(/"/g, '')}" `, rpr);
			outer.flow.field('end', rpr);
		}),
	tc: reader =>
		reader.takeText((text, outer) => {
			const { rpr } = reader.runLook();
			outer.flow.field('begin', rpr);
			outer.flow.text(` TC "${text.replace(/"/g, '')}" `, rpr);
			outer.flow.field('end', rpr);
		}),
	pict: reader => reader.readPicture(),
	picprop: (_, state) => {
		const picture = state.picture;
		state.picture = undefined;
		state.shape = { numbers: {}, settings: picture?.texts ?? {} };
		state.inTextBox = false;
	},
	shp: reader => reader.readShape(false),
	shpgrp: reader => reader.readShape(true),
	do: reader => reader.readShape(false),
	sp: () => {},
	sn: reader =>
		reader.takeText((text, outer) => {
			if (outer.shape) {
				outer.shape.settings[''] = text.trim();
			}
		}),
	sv: reader =>
		reader.takeText((text, outer) => {
			const shape = outer.shape;
			if (shape && shape.settings['']) {
				shape.settings[shape.settings['']] = text.trim();
			}
		}),
	shptxt: (reader, state) => {
		const shape = state.shape;
		if (!shape) {
			return;
		}
		shape.text = new Flow(reader.out, state.flow.part);
		state.inTextBox = true;
		reader.writeApart(shape.text, () => {});
	},
	dptxbxtext: (reader, state, value) => GROUP_WORDS.shptxt(reader, state, value),
	pn: (reader, state) => {
		const level: Level = { start: 1, format: 'decimal', text: '', paragraphProps: {}, runProps: {} };
		const sides = { before: '', after: '' };
		state.level = level;
		state.sides = sides;
		state.letters = newLetters();
		state.onEnd = outer => {
			level.text = level.format === 'bullet' ? sides.before || '\u2022' : `${sides.before}%1${sides.after}`;
			reader.finishLevel(level);
			outer.paragraph.oldList = { key: JSON.stringify(level), level };
		};
	},
	pntxtb: reader =>
		reader.takeText((text, outer) => {
			if (outer.sides) {
				outer.sides.before = text;
			}
		}),
	pntxta: reader =>
		reader.takeText((text, outer) => {
			if (outer.sides) {
				outer.sides.after = text;
			}
		}),
	pntext: reader =>
		reader.takeText(text => {
			reader.lists.restartsOld = /^[^0-9a-z]*(0*1|a|i)(?![0-9a-z])/i.test(text);
		}),
	nesttableprops: (_, state) => {
		state.listOf = 'nested';
	},
};
for (const name of ['ffname', 'ffdeftext', 'ffhelptext', 'ffl']) {
	GROUP_WORDS[name] = reader =>
		reader.takeText((text, outer) => {
			const texts = outer.shape?.settings;
			if (texts) {
				texts[name === 'ffl' ? `ffl ${Object.keys(texts).length}` : name] = text;
			}
		});
}
