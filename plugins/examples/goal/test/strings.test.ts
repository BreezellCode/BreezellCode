import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { suite, test } from 'node:test';
import { settingsFrom } from '../src/logic';
import { fill, PERSISTENT_STRINGS, persistentStrings } from '../src/strings';

const root = join(__dirname, '..', '..');

suite('words', () => {
	const walk = (value: unknown, path: string, out: Map<string, string>) => {
		if (typeof value === 'string') {
			out.set(path, value);
		} else if (value && typeof value === 'object') {
			for (const [key, item] of Object.entries(value)) {
				walk(item, path ? `${path}.${key}` : key, out);
			}
		}
		return out;
	};
	const placeholders = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map(match => match[1]).sort();
	const english = walk(PERSISTENT_STRINGS.en, '', new Map());

	test('all eight languages, as Breezell names them', () => {
		assert.deepEqual(Object.keys(PERSISTENT_STRINGS).sort(), ['en', 'es', 'ja', 'ko', 'pt-BR', 'ru', 'zh-CN', 'zh-TW']);
	});
	for (const [language, strings] of Object.entries(PERSISTENT_STRINGS)) {
		test(`${language}: everything said, with the same blanks to fill`, () => {
			const words = walk(strings, '', new Map());
			assert.deepEqual([...words.keys()].sort(), [...english.keys()].sort());
			for (const [path, text] of english) {
				assert.ok(words.get(path)!.trim(), path);
				assert.deepEqual(placeholders(words.get(path)!), placeholders(text), `${language}: ${path}`);
			}
		});
		if (language !== 'en') {
			test(`${language}: it says it in its own words`, () => {
				const words = walk(strings, '', new Map());
				const same = [...english].filter(([path, text]) => words.get(path) === text && !/^\{|^\/goal|^\/persistent|tokens$|^Token|^Persistent/.test(text)).map(([path]) => path);
				assert.ok(same.length <= 8, `${language} left in English: ${same.join(', ')}`);
			});
		}
	}
	test('the mode is named Persistent in every language, a name never translated, with the words around it in each', () => {
		const translatedNames = /持續模式|持续模式|持続モード|지속 모드|[Нн]епрерывн\S* режим|[Pp]ersistente|[Mm]odo persistente/;
		const englishNaming = [...english].filter(([, text]) => /Persistent/.test(text)).map(([path]) => path);
		assert.ok(englishNaming.length >= 15, 'the messages that name it');
		for (const [language, strings] of Object.entries(PERSISTENT_STRINGS)) {
			const words = walk(strings, '', new Map());
			assert.equal(strings.title, 'Persistent', language);
			for (const path of englishNaming) {
				assert.ok(words.get(path)!.includes('Persistent'), `${language}: ${path} does not name it`);
			}
			for (const [path, text] of words) {
				assert.doesNotMatch(text, translatedNames, `${language}: ${path}`);
				// Chinese and Japanese leave a space between it and their own words, none at their punctuation.
				assert.doesNotMatch(text, /[㐀-鿿぀-ヿ]Persistent|Persistent[㐀-鿿぀-ヿ]/, `${language}: ${path}`);
				assert.doesNotMatch(text, /Persistent [　-〿＀-￯]|[　-〿＀-￯] Persistent/, `${language}: ${path}`);
			}
		}
		const files = ['package.json', ...readdirSync(join(root, 'i18n')).map(name => join('i18n', name))];
		for (const file of files) {
			const text = readFileSync(join(root, file), 'utf8');
			assert.doesNotMatch(text, translatedNames, file);
			assert.doesNotMatch(text, /[㐀-鿿぀-ヿ]Persistent|Persistent[㐀-鿿぀-ヿ]/, file);
		}
		for (const language of ['es', 'ja', 'ko', 'pt-br', 'ru', 'zh-cn', 'zh-tw']) {
			assert.equal(JSON.parse(readFileSync(join(root, 'i18n', `package.nls.${language}.json`), 'utf8')).displayName, 'Persistent', language);
		}
	});
	test('languages it is asked for', () => {
		assert.equal(persistentStrings('zh-TW'), PERSISTENT_STRINGS['zh-TW']);
		assert.equal(persistentStrings('zh-tw'), PERSISTENT_STRINGS['zh-TW']);
		assert.equal(persistentStrings('zh-CN'), PERSISTENT_STRINGS['zh-CN']);
		assert.equal(persistentStrings('zh'), PERSISTENT_STRINGS['zh-CN']);
		assert.equal(persistentStrings('pt-BR'), PERSISTENT_STRINGS['pt-BR']);
		assert.equal(persistentStrings('pt'), PERSISTENT_STRINGS['pt-BR']);
		assert.equal(persistentStrings(''), PERSISTENT_STRINGS.en, 'empty for a moment at start');
		assert.equal(persistentStrings(undefined), PERSISTENT_STRINGS.en);
		assert.equal(persistentStrings('de'), PERSISTENT_STRINGS.en);
	});
	test('what fills a blank is text, whatever it holds', () => {
		assert.equal(fill('a {x} b', { x: '$& {y} $1' }), 'a $& {y} $1 b');
		assert.equal(fill('{n}/{max}', { n: 0, max: 5 }), '0/5');
		assert.equal(fill('{unknown}', {}), '{unknown}');
	});
	test('what the manifest shows is in every language', () => {
		const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
		const ui = pkg.contributes.breezell.ui;
		const titled = [...ui.buttons, ...ui.surfaces, ...ui.statusLines, ...ui.statusLines.flatMap((line: { actions: unknown[] }) => line.actions), ui.options, ...ui.options.items, ...ui.options.items.flatMap((item: { choices?: { l10n?: unknown }[] }) => (item.choices ?? []).filter(choice => choice.l10n)), ...ui.slashCommands];
		for (const item of titled) {
			assert.deepEqual(Object.keys(item.l10n).sort(), ['es', 'ja', 'ko', 'pt-BR', 'ru', 'zh-CN', 'zh-TW'], item.title ?? item.name);
		}
		const nls = JSON.parse(readFileSync(join(root, 'package.nls.json'), 'utf8'));
		for (const match of JSON.stringify(pkg).matchAll(/"%([\w.]+)%"/g)) {
			assert.ok(nls[match[1]], match[1]);
		}
	});
	test('every language names every command', () => {
		const keys = Object.keys(JSON.parse(readFileSync(join(root, 'package.nls.json'), 'utf8'))).sort();
		// In lowercase: that is the name VS Code and the market's devkit look for.
		for (const language of ['es', 'ja', 'ko', 'pt-br', 'ru', 'zh-cn', 'zh-tw']) {
			assert.deepEqual(Object.keys(JSON.parse(readFileSync(join(root, 'i18n', `package.nls.${language}.json`), 'utf8'))).sort(), keys, language);
		}
		assert.deepEqual(readdirSync(join(root, 'i18n')).filter(name => name.startsWith('package.nls.') && name !== name.toLowerCase()), [], 'a translation under a name nothing reads');
	});
	test('the slash menu\'s commands are the plugin\'s own', () => {
		const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
		const own = pkg.contributes.commands.map((command: { command: string }) => command.command);
		const rows = pkg.contributes.breezell.ui.slashCommands;
		assert.ok(rows.length <= 8, 'at most 8 rows a plugin');
		for (const row of rows) {
			if (row.command) {
				assert.ok(own.includes(row.command), row.name);
			}
			assert.ok(/^(persistent|goal)( |$)/.test(row.name), row.name);
		}
		assert.equal(rows.find((row: { name: string }) => row.name === 'persistent').command, undefined, '/persistent goes in the box to be written on');
		assert.equal(rows.find((row: { name: string }) => row.name === 'goal').command, undefined, '/goal still works, written on in the box');
	});
	test('the status line\'s actions and the button run the plugin\'s own commands', () => {
		const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
		const own = pkg.contributes.commands.map((command: { command: string }) => command.command);
		const [line] = pkg.contributes.breezell.ui.statusLines;
		assert.deepEqual(line.actions.map((action: { id: string }) => action.id), ['pause', 'go', 'wake', 'off'], 'every action the engine shows');
		for (const action of line.actions) {
			assert.ok(own.includes(action.command), action.id);
		}
		for (const button of pkg.contributes.breezell.ui.buttons) {
			assert.ok(own.includes(button.command), button.id);
		}
	});
	test('the settings agree with the card that sets them', () => {
		const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
		const properties = pkg.contributes.configuration.properties;
		const items = pkg.contributes.breezell.ui.options.items;
		assert.ok(items.length <= 12, 'at most 12 items on a card');
		assert.deepEqual(items.map((item: { setting: string }) => item.setting).sort(), Object.keys(properties).sort(), 'every setting on the card');
		for (const item of items) {
			const setting = properties[item.setting];
			if (setting.enum) {
				assert.deepEqual(item.choices.map((choice: { value: string }) => choice.value), setting.enum, item.setting);
				assert.ok(setting.enum.includes(setting.default), item.setting);
			} else if (setting.type === 'integer' || setting.type === 'number') {
				assert.ok(setting.minimum < setting.maximum && setting.default >= setting.minimum && setting.default <= setting.maximum, item.setting);
				assert.equal(item.choices, undefined, item.setting);
			} else {
				assert.ok(['string', 'boolean'].includes(setting.type), item.setting);
			}
		}
	});
	test('the defaults the manifest gives are the ones the code falls back to', () => {
		const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
		const properties = pkg.contributes.configuration.properties;
		const raw = Object.fromEntries(Object.entries(properties).map(([key, value]) => [key.replace(/^goal\./, ''), (value as { default: unknown }).default]));
		assert.deepEqual(settingsFrom(raw), settingsFrom({}));
	});
});
