// What package.json promises: a tile on Box › Models › Sign in for each agent (Claude Code, Antigravity CLI)
// whose switch is off until the user turns it on, a consent that names what is read and where conversations go,
// no permission beyond ui.contribute, chat.agent and chat.events, nothing that passes for Breezell or uses anyone's logo, and
// every text in English, Traditional and Simplified Chinese.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';

const read = path => JSON.parse(readFileSync(new URL(`../${path}`, import.meta.url), 'utf8'));
const pkg = read('package.json');
const tile = pkg.contributes.breezell.ui.signIns[0];
const agy = pkg.contributes.breezell.ui.signIns[1];

test('a tile for each agent, each turned by the plugin\'s own setting, which is off by default and the user\'s alone', () => {
	assert.deepEqual(pkg.contributes.breezell.ui.signIns.map(t => [t.id, t.setting]), [['claudeCode', 'agentBridge.claudeCode.enabled'], ['antigravity', 'agentBridge.antigravity.enabled']]);
	for (const each of [tile, agy]) {
		const setting = pkg.contributes.configuration.properties[each.setting];
		assert.equal(setting.type, 'boolean');
		assert.equal(setting.default, false);
		assert.equal(setting.scope, 'application');
		assert.equal(each.agent, true);
		assert.ok(pkg.contributes.commands.some(c => c.command === each.command), each.id);
	}
	assert.equal(agy.command, 'agentBridge.antigravity.recheck');
});

test('only ui.contribute, chat.agent and chat.events (the tile answers conversations, and hears of deleted ones); runs on the user\'s own computer, where their Claude Code is', () => {
	assert.deepEqual(pkg.breezell.permissions, ['ui.contribute', 'chat.agent', 'chat.events']);
	assert.equal(tile.agent, true);
	assert.deepEqual(pkg.extensionKind, ['ui']);
	assert.deepEqual(pkg.activationEvents, ['onStartupFinished']);
	assert.ok(pkg.contributes.commands.some(c => c.command === tile.command));
});

test('its page in Box is the tile\'s, with a button that brings the conversations in; the command is its own', () => {
	assert.deepEqual(pkg.contributes.breezell.launcher, { signIn: 'claudeCode', sidebar: true });
	assert.deepEqual(tile.actions.map(a => a.command), ['agentBridge.claudeCode.sync', 'agentBridge.keepAlive.configure']);
	assert.deepEqual(Object.keys(tile.actions[0].l10n).sort(), ['zh-CN', 'zh-TW']);
	assert.ok(pkg.contributes.commands.some(c => c.command === 'agentBridge.claudeCode.sync'));
});

test('keeping the agents running between messages: one setting, off by default, a button on both tiles that says what it costs', () => {
	const setting = pkg.contributes.configuration.properties['agentBridge.keepAlive.minutes'];
	assert.deepEqual([setting.type, setting.default, setting.minimum, setting.maximum, setting.scope], ['number', 0, 0, 240, 'application'], 'off until the user sets a time');
	assert.ok(pkg.contributes.commands.some(c => c.command === 'agentBridge.keepAlive.configure'));
	for (const each of pkg.contributes.breezell.ui.signIns) {
		const action = each.actions.find(a => a.command === 'agentBridge.keepAlive.configure');
		assert.ok(action, `${each.id}: its button`);
		assert.ok(each.actions.length <= 3, 'at most three buttons a tile');
		assert.ok(action.title.length <= 40 && Object.values(action.l10n).every(t => t.length <= 40));
		for (const text of [action.description, ...Object.values(action.descriptionL10n)]) {
			assert.ok(text.length <= 600, 'within what Breezell shows of a button\'s note');
		}
		assert.match(action.descriptionL10n['zh-TW'], /200–300 MB/, 'what it costs');
		assert.match(action.descriptionL10n['zh-TW'], /預設關閉/);
		assert.ok(!/breezell/i.test(action.title));
	}
});

test('deleting in Claude Code too: a switch of its page, off by default, that says what it does and asks before it turns on', () => {
	const [option] = tile.options;
	assert.equal(option.setting, 'agentBridge.claudeCode.deleteSessions');
	const setting = pkg.contributes.configuration.properties[option.setting];
	assert.deepEqual([setting.type, setting.default, setting.scope], ['boolean', false, 'application']);
	assert.deepEqual(Object.keys(option.l10n).sort(), ['zh-CN', 'zh-TW']);
	assert.deepEqual(Object.keys(option.descriptionL10n).sort(), ['zh-CN', 'zh-TW']);
	assert.match(option.descriptionL10n['zh-TW'], /關閉：只刪除 Breezell 這邊/);
	for (const field of ['l10n', 'messageL10n', 'agreeL10n']) {
		assert.deepEqual(Object.keys(option.confirm[field]).sort(), ['zh-CN', 'zh-TW'], `confirm.${field}`);
	}
	assert.match(option.confirm.messageL10n['zh-TW'], /無法復原/);
});

test('a plain codicon, not a brand logo; no name that passes for Breezell; the plugin is not named after Claude Code', () => {
	assert.equal(tile.icon, 'sparkle', 'a codicon: Breezell draws it, no image of anyone\'s logo');
	assert.equal(pkg.icon, 'media/icon.png', 'its market icon is its own drawing (a bridge), no one\'s logo');
	for (const text of [tile.title, ...Object.values(tile.l10n ?? {})]) {
		assert.doesNotMatch(text, /breezell/i);
	}
	for (const nls of ['package.nls.json', 'i18n/package.nls.zh-tw.json', 'i18n/package.nls.zh-cn.json']) {
		assert.doesNotMatch(read(nls).displayName, /claude|anthropic/i, nls);
	}
});

test('Antigravity CLI\'s tile: a plain codicon, its note and consent say who signs in, what is read, where conversations go and that agy\'s settings are left alone', () => {
	assert.equal(agy.icon, 'rocket');
	assert.equal(agy.title, 'Antigravity CLI');
	for (const field of ['switchL10n', 'descriptionL10n']) {
		assert.deepEqual(Object.keys(agy[field]).sort(), ['zh-CN', 'zh-TW'], field);
	}
	for (const field of ['l10n', 'messageL10n', 'agreeL10n']) {
		assert.deepEqual(Object.keys(agy.consent[field]).sort(), ['zh-CN', 'zh-TW'], `consent.${field}`);
	}
	for (const note of [agy.description, ...Object.values(agy.descriptionL10n)]) {
		assert.ok(note.length <= 600, 'within Breezell\'s note limit');
		assert.match(note, /Google/);
	}
	for (const consent of [agy.consent.message, agy.consent.messageL10n['zh-TW'], agy.consent.messageL10n['zh-CN']]) {
		assert.ok(consent.length <= 1200, 'within Breezell\'s consent limit');
		assert.match(consent, /Google/);
		assert.match(consent, /(憑證|凭证|credentials)/);
		assert.match(consent, /(對話的資料夾|对话的文件夹|conversation's folder)/, 'says where what is sent goes');
		assert.match(consent, /(自動核准|自动批准|auto-approve)/, 'and what decides its calls');
		assert.match(consent, /(不會寫入 agy 自己的設定|不会写入 agy 自己的设置|writes nothing to agy's own settings)/, 'and that agy\'s settings are left alone');
	}
});

test('files agy may read beyond its project, shared skills and clean update reload: declared and translated in every language', () => {
	const setting = pkg.contributes.configuration.properties['agentBridge.antigravity.readablePaths'];
	assert.deepEqual([setting.type, setting.items, setting.default, setting.scope, setting.description], ['array', { type: 'string' }, [], 'application', '%config.antigravityReadablePaths%']);
	const shared = pkg.contributes.configuration.properties['agentBridge.sharedSkills'];
	assert.deepEqual([shared.type, shared.default, shared.scope, shared.description], ['boolean', true, 'application', '%config.sharedSkills%']);
	const sharedOption = agy.options.find(o => o.setting === 'agentBridge.sharedSkills');
	assert.ok(sharedOption && agy.options.length <= 3);
	assert.deepEqual(Object.keys(sharedOption.l10n).sort(), ['zh-CN', 'zh-TW']);
	assert.deepEqual(Object.keys(sharedOption.descriptionL10n).sort(), ['zh-CN', 'zh-TW']);
	for (const title of [sharedOption.title, ...Object.values(sharedOption.l10n)]) {
		assert.doesNotMatch(title, /breezell/i);
	}
	for (const key of ['afterInstall', 'afterUpdate']) {
		const entry = pkg.contributes.breezell.restart[key];
		assert.equal(entry.scope, 'window', key);
		assert.ok(entry.reason.length > 0 && entry.reason.length <= 300, key);
		assert.equal(entry.force, undefined, key);
		assert.deepEqual(Object.keys(entry.l10n).sort(), ['zh-CN', 'zh-TW'], key);
	}
	for (const nls of ['package.nls.json', 'i18n/package.nls.zh-tw.json', 'i18n/package.nls.zh-cn.json']) {
		assert.ok(read(nls)['config.antigravityReadablePaths'], nls);
		assert.ok(read(nls)['config.sharedSkills'], nls);
	}
});

test('the note and the consent say what the user asked them to say, in every language', () => {
	assert.match(tile.descriptionL10n['zh-TW'], /因為 Anthropic 的規定.*無法採用直接登入帳號的方式.*在 Claude Code 中登入帳號/);
	for (const consent of [tile.consent.messageL10n['zh-TW'], tile.consent.messageL10n['zh-CN'], tile.consent.message]) {
		assert.match(consent, /Anthropic/);
		assert.match(consent, /(電子郵件|电子邮件|email)/);
		assert.match(consent, /(憑證|凭证|credentials)/);
		assert.match(consent, /(對話的資料夾|对话的文件夹|conversation's folder)/, 'says where what is sent goes');
		assert.match(consent, /(自動核准|自动批准|auto-approve)/, 'and what decides its calls');
		assert.match(consent, /(專案的 Claude Code 對話|项目的 Claude Code 对话|Claude Code conversations of the projects)/, 'and that it reads the projects\' conversations');
	}
	for (const field of ['switchL10n', 'descriptionL10n']) {
		assert.deepEqual(Object.keys(tile[field]).sort(), ['zh-CN', 'zh-TW'], field);
	}
	for (const field of ['l10n', 'messageL10n', 'agreeL10n']) {
		assert.deepEqual(Object.keys(tile.consent[field]).sort(), ['zh-CN', 'zh-TW'], `consent.${field}`);
	}
	const en = read('package.nls.json');
	for (const nls of ['i18n/package.nls.zh-tw.json', 'i18n/package.nls.zh-cn.json']) {
		assert.deepEqual(Object.keys(read(nls)).sort(), Object.keys(en).sort(), nls);
	}
});

test('Entanglement Dashboard & Agent Panel Quota: official ui.spaces + surfaces + buttons + slashCommands + options, zero extra permissions, full l10n, and entry HTML exists', () => {
	const ui = pkg.contributes.breezell.ui;
	assert.deepEqual(pkg.breezell.permissions, ['ui.contribute', 'chat.agent', 'chat.events']);
	assert.deepEqual(pkg.breezell.optionalPermissions, ['models.select']);
	assert.equal(pkg.contributes.configuration.properties['agentBridge.usageBar.display'].default, 'statusBarOnly');
	assert.equal(ui.surfaces.length, 2);
	const [bar, usageSurface] = ui.surfaces;
	assert.deepEqual([bar.id, bar.slot, bar.height, bar.entry], ['entanglementBar', 'chat.messages.top', 0, 'media/entanglement-dashboard.html']);
	assert.deepEqual([usageSurface.id, usageSurface.slot, usageSurface.height, usageSurface.entry], ['usageBar', 'chat.input.above', 0, 'media/usage-bar.html']);
	for (const s of ui.surfaces) {
		assert.equal(s.network, undefined, 'zero network origins');
		assert.ok(existsSync(new URL(`../${s.entry}`, import.meta.url)), `surface entry HTML exists: ${s.entry}`);
		assert.deepEqual(Object.keys(s.l10n).sort(), ['zh-CN', 'zh-TW']);
		for (const text of [s.title, ...Object.values(s.l10n)]) {
			assert.doesNotMatch(text, /breezell/i);
			assert.ok(text.length <= 40);
		}
	}

	assert.equal(ui.spaces.length, 1);
	const space = ui.spaces[0];
	assert.equal(space.id, 'entanglement');
	assert.equal(space.icon, 'git-compare');
	assert.ok(space.title.length <= 40 && space.subtitle.length <= 40);
	assert.deepEqual(Object.keys(space.l10n).sort(), ['zh-CN', 'zh-TW']);
	assert.deepEqual(Object.keys(space.subtitleL10n).sort(), ['zh-CN', 'zh-TW']);
	for (const text of [space.title, space.subtitle, ...Object.values(space.l10n), ...Object.values(space.subtitleL10n)]) {
		assert.doesNotMatch(text, /breezell/i);
		assert.ok(text.length <= 40, `space label within 40 chars: ${text}`);
	}
	assert.deepEqual(space.pages.map(p => p.id), ['overview', 'evidence', 'graph', 'sessions', 'quota']);
	const ownCommands = new Set(pkg.contributes.commands.map(c => c.command));
	const stateTypes = new Map();
	for (const page of space.pages) {
		assert.deepEqual(Object.keys(page.l10n).sort(), ['zh-CN', 'zh-TW'], page.id);
		assert.deepEqual(Object.keys(page.descriptionL10n).sort(), ['zh-CN', 'zh-TW'], page.id);
		for (const text of [page.title, ...Object.values(page.l10n)]) {
			assert.doesNotMatch(text, /breezell/i);
			assert.ok(text.length <= 40);
		}
		for (const desc of [page.description, ...Object.values(page.descriptionL10n)]) {
			assert.doesNotMatch(desc, /breezell/i);
			assert.ok(desc.length <= 200);
		}
		if (page.frame) {
			assert.equal(page.frame.entry, 'media/entanglement-dashboard.html');
			assert.equal(page.blocks, undefined);
		} else {
			assert.ok(Array.isArray(page.blocks) && page.blocks.length <= 24);
			for (const block of page.blocks) {
				if (block.command) {
					assert.ok(ownCommands.has(block.command), `command registered: ${block.command}`);
					assert.doesNotMatch(block.command, /breezell/i);
				}
				if (block.state) {
					const prev = stateTypes.get(block.state);
					assert.ok(!prev || prev === block.type, `consistent state type for ${block.state}`);
					stateTypes.set(block.state, block.type);
				}
			}
		}
	}
	assert.ok(ownCommands.has('agentBridge.entanglement.refresh'));
	assert.ok(ownCommands.has('agentBridge.entanglement.select'));
	assert.ok(ownCommands.has('agentBridge.entanglement.toggle'));
	assert.ok(ownCommands.has('agentBridge.usage.refresh'));
	assert.ok(ownCommands.has('agentBridge.usage.togglePanel'));

	// Cross-window Entanglement mode picker entry + toolbar buttons + slash commands + Feature Options (all zero extra permissions).
	assert.equal(ui.modes.length, 1);
	const mode = ui.modes[0];
	assert.deepEqual([mode.id, mode.base, mode.icon, mode.instructions], ['entanglement', 'agent', 'git-compare', 'modes/entanglement.md']);
	assert.deepEqual(Object.keys(mode.l10n).sort(), ['zh-CN', 'zh-TW']);
	assert.deepEqual(Object.keys(mode.descriptionL10n).sort(), ['zh-CN', 'zh-TW']);
	for (const text of [mode.title, ...Object.values(mode.l10n)]) {
		assert.doesNotMatch(text, /breezell/i);
		assert.ok(text.length <= 40, `mode title within 40 chars: ${text}`);
	}
	for (const desc of [mode.description, ...Object.values(mode.descriptionL10n)]) {
		assert.doesNotMatch(desc, /breezell/i);
		assert.ok(desc.length <= 200);
	}
	const modeFile = readFileSync(new URL(`../${mode.instructions}`, import.meta.url), 'utf8');
	assert.ok(modeFile.includes('<!-- agent-bridge:entanglement-mode -->'), 'mode instructions carry sentinel marker');

	assert.equal(ui.buttons.length, 1);
	const [usageBtn] = ui.buttons;
	assert.deepEqual([usageBtn.id, usageBtn.slot, usageBtn.icon, usageBtn.command], ['toggleUsagePanel', 'chat.input.toolbar', 'pulse', 'agentBridge.usage.togglePanel']);
	for (const b of ui.buttons) {
		assert.deepEqual(Object.keys(b.l10n).sort(), ['zh-CN', 'zh-TW']);
		for (const text of [b.title, ...Object.values(b.l10n)]) {
			assert.doesNotMatch(text, /breezell/i);
			assert.ok(text.length <= 40, `button title within 40 chars: ${text}`);
		}
	}

	assert.equal(ui.slashCommands.length, 3);
	const [slash, usageSlash, proxySlash] = ui.slashCommands;
	assert.deepEqual([slash.name, slash.icon, slash.command], ['entanglement', 'git-compare', 'agentBridge.entanglement.toggle']);
	assert.deepEqual([usageSlash.name, usageSlash.icon, usageSlash.command], ['usage', 'pulse', 'agentBridge.usage.togglePanel']);
	assert.deepEqual([proxySlash.name, proxySlash.icon, proxySlash.command], ['proxy', 'globe', 'agentBridge.antigravity.configureProxy']);
	for (const s of ui.slashCommands) {
		assert.deepEqual(Object.keys(s.l10n).sort(), ['zh-CN', 'zh-TW']);
		for (const desc of [s.description, ...Object.values(s.l10n)]) {
			assert.doesNotMatch(desc, /breezell/i);
		}
	}

	const proxyAction = agy.actions.find(a => a.command === 'agentBridge.antigravity.configureProxy');
	assert.ok(proxyAction && agy.actions.length <= 3);
	assert.deepEqual(Object.keys(proxyAction.l10n).sort(), ['zh-CN', 'zh-TW']);
	assert.deepEqual(Object.keys(proxyAction.descriptionL10n).sort(), ['zh-CN', 'zh-TW']);
	assert.ok(ownCommands.has('agentBridge.antigravity.configureProxy'));

	assert.ok(ui.options && Array.isArray(ui.options.items) && ui.options.items.length === 6);
	for (const item of ui.options.items) {
		assert.ok(pkg.contributes.configuration.properties[item.setting], `registered setting: ${item.setting}`);
		assert.doesNotMatch(item.setting, /breezell/i);
		assert.deepEqual(Object.keys(item.l10n).sort(), ['zh-CN', 'zh-TW']);
		assert.deepEqual(Object.keys(item.descriptionL10n).sort(), ['zh-CN', 'zh-TW']);
		for (const t of [item.title, ...Object.values(item.l10n), item.description, ...Object.values(item.descriptionL10n)]) {
			assert.doesNotMatch(t, /breezell/i);
		}
	}
});
