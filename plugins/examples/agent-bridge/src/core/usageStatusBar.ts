/*
 * Multi-surface 5h / 7d usage quota hub for Agent Bridge tiles (Antigravity CLI, Claude Code).
 *
 * Renders live 5h/7d usage quotas across BOTH IDE mode and Agent Panel mode with zero extra permissions:
 *   1. Agent Panel & Chat Box inline strip (`contributes.breezell.ui.surfaces`, id: "usageBar",
 *      slot: "chat.input.above", height: 0, entry: "media/usage-bar.html") — visible in full-screen
 *      Agent Panel mode where VS Code's bottom workbench status bar is hidden; expandable into a full
 *      multi-group quota drawer, minimizable in 1 click, and re-openable via toolbar button or `/usage`.
 *   2. Editor bottom-right `StatusBarItem` with localized Markdown hover tooltip and click-to-refresh.
 *   3. Compact quota summary & native `meters` / `rows` blocks for Entanglement Top Bar & Box Space.
 */
import * as vscode from 'vscode';
import { resetInstant, type UsageLine } from './limits';
import { languageKey, resetText, type LanguageKey } from './texts';

/** Command invoked when the user clicks the status bar usage indicator. */
export const USAGE_REFRESH_COMMAND = 'agentBridge.usage.refresh';
/** Command invoked from the chat input toolbar `pulse` button or `/usage` slash command. */
export const USAGE_TOGGLE_PANEL_COMMAND = 'agentBridge.usage.togglePanel';
/** Surface id declared in `contributes.breezell.ui.surfaces` (`slot: "chat.input.above"`). */
export const USAGE_BAR_SURFACE_ID = 'usageBar';
/** Setting under `agentBridge`: where the inline Agent Panel quota strip shows (`always` | `entanglementOnly` | `statusBarOnly`). */
export const USAGE_DISPLAY_SETTING = 'usageBar.display';

export type UsageDisplayMode = 'always' | 'entanglementOnly' | 'statusBarOnly';

export interface TileUsageState {
	readonly connected: boolean;
	readonly limits?: readonly UsageLine[];
	readonly updatedAt?: number;
	readonly busy?: boolean;
}

interface UsageBarStrings {
	readonly tileNames: Readonly<Record<string, string>>;
	readonly shortTileNames: Readonly<Record<string, string>>;
	readonly fiveHour: string;
	readonly weekly: string;
	readonly session: string;
	readonly weekAll: string;
	readonly weekModel: string;
	readonly geminiGroup: string;
	readonly claudeGptGroup: string;
	readonly used: string;
	readonly left: string;
	readonly resets: string;
	readonly inPrefix: string;
	readonly inSuffix: string;
	readonly unitDay: string;
	readonly unitHour: string;
	readonly unitMin: string;
	readonly refreshing: string;
	readonly updatedAt: string;
	readonly clickHint: string;
	readonly noConnectedNotice: string;
	readonly statusToastPrefix: string;
	readonly locale: string;
}

const STRINGS: Readonly<Record<LanguageKey, UsageBarStrings>> = {
	en: {
		tileNames: { antigravity: 'Antigravity CLI', claudeCode: 'Claude Code' },
		shortTileNames: { antigravity: 'Gemini', claudeCode: 'Claude' },
		fiveHour: '5-hour limit',
		weekly: 'Weekly limit (7d)',
		session: 'Current session (5h)',
		weekAll: 'Weekly limit (all models)',
		weekModel: 'Weekly ({model})',
		geminiGroup: 'Gemini models',
		claudeGptGroup: 'Claude & GPT models',
		used: '{used}% used',
		left: '{left}% left',
		resets: 'Resets {time}',
		inPrefix: 'in ',
		inSuffix: '',
		unitDay: 'd',
		unitHour: 'h',
		unitMin: 'm',
		refreshing: 'Refreshing usage…',
		updatedAt: 'Updated {time}',
		clickHint: 'Click to refresh usage limits now',
		noConnectedNotice: 'No connected Agent Bridge usage limits yet. Enable Antigravity CLI or Claude Code in Box › Models › Sign in.',
		statusToastPrefix: 'Agent Usage: ',
		locale: 'en-US',
	},
	'zh-cn': {
		tileNames: { antigravity: 'Antigravity CLI', claudeCode: 'Claude Code' },
		shortTileNames: { antigravity: 'Gemini', claudeCode: 'Claude' },
		fiveHour: '5 小时限额',
		weekly: '每周限额 (7d)',
		session: '当前会话 (5h)',
		weekAll: '每周限额（所有模型）',
		weekModel: '每周（{model}）',
		geminiGroup: 'Gemini 模型',
		claudeGptGroup: 'Claude 与 GPT 模型',
		used: '已用 {used}%',
		left: '剩余 {left}%',
		resets: '重置：{time}',
		inPrefix: '',
		inSuffix: '后',
		unitDay: '天',
		unitHour: '小时',
		unitMin: '分钟',
		refreshing: '正在刷新用量…',
		updatedAt: '更新于 {time}',
		clickHint: '点击立即刷新 5h / 7d 用量',
		noConnectedNotice: '当前尚无已连接的外部代理额度。请在 Box › 模型 › 账号登录 中开启 Antigravity CLI 或 Claude Code。',
		statusToastPrefix: '代理实时额度：',
		locale: 'zh-CN',
	},
	'zh-tw': {
		tileNames: { antigravity: 'Antigravity CLI', claudeCode: 'Claude Code' },
		shortTileNames: { antigravity: 'Gemini', claudeCode: 'Claude' },
		fiveHour: '5 小時限額',
		weekly: '每週限額 (7d)',
		session: '目前工作階段 (5h)',
		weekAll: '每週限額（所有模型）',
		weekModel: '每週（{model}）',
		geminiGroup: 'Gemini 模型',
		claudeGptGroup: 'Claude 與 GPT 模型',
		used: '已用 {used}%',
		left: '剩餘 {left}%',
		resets: '重設：{time}',
		inPrefix: '',
		inSuffix: '後',
		unitDay: '天',
		unitHour: '小時',
		unitMin: '分鐘',
		refreshing: '正在重新整理用量…',
		updatedAt: '更新於 {time}',
		clickHint: '點擊立即重新整理 5h / 7d 用量',
		noConnectedNotice: '目前尚無已連接的外部代理額度。請在 Box › 模型 › 帳號登入 中開啟 Antigravity CLI 或 Claude Code。',
		statusToastPrefix: '代理即時額度：',
		locale: 'zh-TW',
	},
};

const TILE_ORDER: readonly string[] = ['antigravity', 'claudeCode'];

function tileRank(tile: string): number {
	const idx = TILE_ORDER.indexOf(tile);
	return idx >= 0 ? idx : TILE_ORDER.length;
}

function tileIcon(tile: string): string {
	return tile === 'antigravity' ? '$(rocket)' : tile === 'claudeCode' ? '$(sparkle)' : '$(pulse)';
}

function formatPercent(percent: number): string {
	const clamped = Math.max(0, Math.min(100, percent));
	const rounded = Math.round(clamped * 10) / 10;
	return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

/** Short pill tag for a usage line (`5h`, `7d`, etc.). */
export function shortWindowTag(line: UsageLine): string {
	const name = line.name.trim();
	if (/^five[\s-]?hour\b|^5[\s-]?hour\b|^current session$/i.test(name)) {
		return '5h';
	}
	if (/^week(?:ly)?\b|^current week\b/i.test(name)) {
		return '7d';
	}
	if (/^daily\b|^1[\s-]?day\b/i.test(name)) {
		return '1d';
	}
	const m = /(\d+)\s*([hdm])/i.exec(name);
	if (m) {
		return `${m[1]}${m[2].toLowerCase()}`;
	}
	return name.slice(0, 6);
}

function isFiveHourLine(line: UsageLine): boolean {
	return /^five[\s-]?hour\b|^5[\s-]?hour\b|^current session$/i.test(line.name.trim());
}

function isWeeklyPrimaryLine(line: UsageLine): boolean {
	const name = line.name.trim();
	return /^weekly limit$/i.test(name) || /^current week\s*\(all models\)$/i.test(name) || /^current week$/i.test(name);
}

/**
 * Parses a `vscode.breezell.ModelChoice` from `models.list()` to determine whether the user's currently
 * selected chat model belongs to Agent Bridge (`antigravity` / Gemini CLI, or `claudeCode`).
 */
export function parseAgentBridgeModelChoice(
	choice: { readonly provider?: string; readonly model?: string } | undefined,
): { readonly tile: 'antigravity' | 'claudeCode'; readonly modelId: string } | undefined {
	if (!choice) {
		return undefined;
	}
	const combined = `${choice.provider ?? ''}/${choice.model ?? ''}`;
	const m = /(?:^|[/:])breezell\.agent-bridge[/:](antigravity|claudeCode)[/:]([^/:]+)$/i.exec(combined)
		?? /^(?:plugin[A-Za-z]*\/)?(antigravity|claudeCode)[/:](.+)$/i.exec(combined);
	if (!m) {
		return undefined;
	}
	const tile = m[1].toLowerCase() === 'antigravity' ? 'antigravity' : 'claudeCode';
	return { tile, modelId: m[2] };
}

/**
 * Picks the primary 1–2 usage lines (5h + 7d) to show compactly for a tile.
 * For Antigravity CLI, automatically selects the `Claude and GPT models` pool when `activeModelId` is a Claude/GPT
 * model under Antigravity CLI, and defaults to the `Gemini Models` pool otherwise.
 */
export function primaryLimitsForTile(tile: string, limits: readonly UsageLine[], activeModelId?: string): readonly UsageLine[] {
	if (!limits.length) {
		return [];
	}
	let pool = limits;
	if (tile === 'antigravity') {
		const wantsClaudeGptPool = Boolean(activeModelId && /^(?:claude|gpt)\b/i.test(activeModelId.trim()));
		const preferred = wantsClaudeGptPool
			? limits.filter(l => /claude|gpt/i.test(l.group ?? ''))
			: limits.filter(l => /^gemini\b/i.test(l.group ?? ''));
		const fallbackGemini = limits.filter(l => /^gemini\b/i.test(l.group ?? ''));
		if (preferred.length > 0) {
			pool = preferred;
		} else if (fallbackGemini.length > 0) {
			pool = fallbackGemini;
		} else if (limits[0]?.group) {
			const firstGroup = limits[0].group;
			pool = limits.filter(l => l.group === firstGroup);
		}
	}
	const fiveH = pool.find(isFiveHourLine);
	const weekly = pool.find(isWeeklyPrimaryLine) ?? pool.find(l => l !== fiveH && /^week/i.test(l.name.trim()));
	const picked: UsageLine[] = [];
	if (fiveH) {
		picked.push(fiveH);
	}
	if (weekly) {
		picked.push(weekly);
	}
	if (picked.length > 0) {
		return picked;
	}
	return pool.slice(0, 2);
}

function localizedLineLabel(tile: string, line: UsageLine, t: UsageBarStrings): string {
	const name = line.name.trim();
	if (tile === 'antigravity') {
		if (/^five[\s-]?hour limit$|^5[\s-]?hour limit$/i.test(name)) {
			return t.fiveHour;
		}
		if (/^weekly limit$/i.test(name)) {
			return t.weekly;
		}
		return name;
	}
	if (/^current session$/i.test(name)) {
		return t.session;
	}
	if (/^current week\s*\(all models\)$/i.test(name)) {
		return t.weekAll;
	}
	const model = /^current week\s*\((.+)\)$/i.exec(name);
	if (model) {
		return t.weekModel.replace('{model}', model[1].replace(/\s+only$/i, '').trim());
	}
	return name;
}

function localizedGroupLabel(group: string, t: UsageBarStrings): string {
	if (/^gemini models$/i.test(group)) {
		return t.geminiGroup;
	}
	if (/^claude and gpt models$/i.test(group)) {
		return t.claudeGptGroup;
	}
	return group;
}

function progressBar(percent: number): string {
	const clamped = Math.max(0, Math.min(100, percent));
	const filled = Math.round(clamped / 10);
	return `${'█'.repeat(filled)}${'░'.repeat(10 - filled)}`;
}

/** Relative countdown until a reset instant (`in 47m`, `3天 18小时后`). */
export function relativeCountdown(at: Date, now: Date, t: UsageBarStrings): string | undefined {
	const diffMs = at.getTime() - now.getTime();
	if (diffMs < 60_000) {
		return undefined;
	}
	const totalMins = Math.round(diffMs / 60_000);
	const days = Math.floor(totalMins / (60 * 24));
	const hours = Math.floor((totalMins % (60 * 24)) / 60);
	const mins = totalMins % 60;
	const parts: string[] = [];
	if (days > 0) {
		parts.push(`${days}${t.unitDay}`);
	}
	if (hours > 0) {
		parts.push(`${hours}${t.unitHour}`);
	}
	if (days === 0 && mins > 0) {
		parts.push(`${mins}${t.unitMin}`);
	}
	if (!parts.length) {
		return undefined;
	}
	return `${t.inPrefix}${parts.join(' ')}${t.inSuffix}`;
}

export interface RenderedUsageStatus {
	readonly visible: boolean;
	readonly text: string;
	/** Plain-text compact summary without VS Code `$(icon)` tokens (for HTML surfaces, toasts, and dashboard headers). */
	readonly plainText: string;
	readonly tooltipMarkdown: string;
	readonly severity: 'normal' | 'warning' | 'error';
}

export interface UsagePrimaryMetricView {
	readonly tag: string;
	readonly label: string;
	readonly percent: number;
	readonly percentText: string;
	readonly countdown?: string;
	readonly severity: 'normal' | 'warning' | 'error';
}

export interface UsageDetailLineView {
	readonly tag: string;
	readonly label: string;
	readonly percent: number;
	readonly usedText: string;
	readonly leftText: string;
	readonly resetLine?: string;
	readonly severity: 'normal' | 'warning' | 'error';
}

export interface UsageTileCardView {
	readonly tile: string;
	readonly shortName: string;
	readonly fullName: string;
	readonly busy: boolean;
	readonly severity: 'normal' | 'warning' | 'error';
	readonly primary: readonly UsagePrimaryMetricView[];
	readonly groups: readonly { readonly groupLabel?: string; readonly lines: readonly UsageDetailLineView[] }[];
}

export interface UsageSurfacePayload {
	readonly active: boolean;
	readonly language: LanguageKey;
	readonly severity: 'normal' | 'warning' | 'error';
	readonly anyBusy: boolean;
	readonly updatedClock?: string;
	readonly forceExpanded?: boolean;
	readonly tiles: readonly UsageTileCardView[];
}

function severityOfPercent(percent: number): 'normal' | 'warning' | 'error' {
	return percent >= 95 ? 'error' : percent >= 80 ? 'warning' : 'normal';
}

/**
 * Pure presentation builder for the bottom status bar item & hover tooltip.
 * Severity tracks only the primary displayed bars so a maxed-out secondary model group
 * (e.g. Claude/GPT at 100% while Gemini is at 24%) does not falsely turn the bar red.
 */
export function buildUsageStatusView(
	entries: ReadonlyMap<string, TileUsageState>,
	language: LanguageKey,
	now: Date = new Date(),
	options?: {
		readonly onlyTiles?: ReadonlySet<string>;
		readonly activeModelId?: string;
	},
): RenderedUsageStatus {
	const t = STRINGS[language] ?? STRINGS.en;
	const active = [...entries.entries()]
		.filter(([tile, state]) => (!options?.onlyTiles || options.onlyTiles.has(tile)) && state.connected && (state.limits?.length || state.busy))
		.sort((a, b) => tileRank(a[0]) - tileRank(b[0]));

	if (active.length === 0) {
		return { visible: false, text: '', plainText: '', tooltipMarkdown: '', severity: 'normal' };
	}

	const segments: string[] = [];
	const plainSegments: string[] = [];
	const sections: string[] = [];
	let maxPrimaryPercent = 0;
	let latestUpdatedAt = 0;

	for (const [tile, state] of active) {
		const limits = state.limits ?? [];
		const primary = primaryLimitsForTile(tile, limits, options?.activeModelId);
		const icon = state.busy ? '$(sync~spin)' : tileIcon(tile);
		const isClaudePoolOnAgy = tile === 'antigravity' && Boolean(options?.activeModelId && /^(?:claude|gpt)\b/i.test(options.activeModelId.trim())) && primary.some(l => /claude|gpt/i.test(l.group ?? ''));
		const shortName = isClaudePoolOnAgy ? 'Agy·Claude' : (t.shortTileNames[tile] ?? tile);
		if (primary.length > 0) {
			const pills = primary.map(line => {
				maxPrimaryPercent = Math.max(maxPrimaryPercent, line.percent);
				return `${shortWindowTag(line)} ${formatPercent(line.percent)}%`;
			});
			segments.push(`${icon} ${shortName} ${pills.join(' · ')}`);
			plainSegments.push(`${shortName} ${pills.join(' · ')}`);
		} else if (state.busy) {
			segments.push(`${icon} ${shortName} …`);
			plainSegments.push(`${shortName} …`);
		}

		if (state.updatedAt && state.updatedAt > latestUpdatedAt) {
			latestUpdatedAt = state.updatedAt;
		}

		const fullName = t.tileNames[tile] ?? tile;
		const lines: string[] = [`**${fullName}**${state.busy ? ` · *${t.refreshing}*` : ''}`];
		if (limits.length > 0) {
			const hasGroups = limits.some(l => Boolean(l.group));
			let lastGroup: string | undefined;
			for (const line of limits) {
				if (hasGroups && line.group && line.group !== lastGroup) {
					lastGroup = line.group;
					lines.push(`- **${localizedGroupLabel(line.group, t)}**`);
				}
				const usedStr = formatPercent(line.percent);
				const leftStr = formatPercent(100 - line.percent);
				const label = localizedLineLabel(tile, line, t);
				const usedPart = t.used.replace('{used}', usedStr);
				const leftPart = t.left.replace('{left}', leftStr);
				let resetPart = '';
				if (line.resets) {
					const at = resetInstant(line.resets, now);
					const baseReset = resetText(line.resets, { resets: t.resets, locale: t.locale }, now);
					const rel = at ? relativeCountdown(at, now, t) : undefined;
					resetPart = rel ? ` · ${baseReset} (${rel})` : ` · ${baseReset}`;
				}
				const indent = hasGroups && line.group ? '  - ' : '- ';
				lines.push(`${indent}${label}: \`${progressBar(line.percent)}\` **${usedPart}** (${leftPart})${resetPart}`);
			}
		}
		sections.push(lines.join('\n'));
	}

	const footerParts: string[] = [];
	if (latestUpdatedAt > 0) {
		const clock = new Date(latestUpdatedAt).toLocaleTimeString(t.locale, { hour: '2-digit', minute: '2-digit' });
		footerParts.push(t.updatedAt.replace('{time}', clock));
	}
	footerParts.push(t.clickHint);
	const tooltipMarkdown = `${sections.join('\n\n---\n\n')}\n\n---\n\n*${footerParts.join(' · ')}*`;
	const severity = severityOfPercent(maxPrimaryPercent);

	return {
		visible: segments.length > 0,
		text: segments.join('  |  '),
		plainText: plainSegments.join('  |  '),
		tooltipMarkdown,
		severity,
	};
}

/**
 * Builds the structured payload pushed to the Agent Panel inline quota surface (`media/usage-bar.html`,
 * `slot: "chat.input.above"`). Returns `{ active: false, tiles: [] }` whenever hidden so the frame collapses to 0px.
 */
export function buildUsageSurfacePayload(
	entries: ReadonlyMap<string, TileUsageState>,
	language: LanguageKey,
	now: Date = new Date(),
	options?: {
		readonly visible?: boolean;
		readonly forceExpanded?: boolean;
		readonly onlyTiles?: ReadonlySet<string>;
		readonly activeModelId?: string;
	},
): UsageSurfacePayload {
	const t = STRINGS[language] ?? STRINGS.en;
	const active = [...entries.entries()]
		.filter(([tile, state]) => (!options?.onlyTiles || options.onlyTiles.has(tile)) && state.connected && (state.limits?.length || state.busy))
		.sort((a, b) => tileRank(a[0]) - tileRank(b[0]));

	if (options?.visible === false || active.length === 0) {
		return {
			active: false,
			language,
			severity: 'normal',
			anyBusy: false,
			tiles: [],
		};
	}

	const tiles: UsageTileCardView[] = [];
	let maxPrimaryPercent = 0;
	let latestUpdatedAt = 0;
	let anyBusy = false;

	for (const [tile, state] of active) {
		if (state.busy) {
			anyBusy = true;
		}
		if (state.updatedAt && state.updatedAt > latestUpdatedAt) {
			latestUpdatedAt = state.updatedAt;
		}
		const limits = state.limits ?? [];
		const primaryLines = primaryLimitsForTile(tile, limits, options?.activeModelId);
		const isClaudePoolOnAgy = tile === 'antigravity' && Boolean(options?.activeModelId && /^(?:claude|gpt)\b/i.test(options.activeModelId.trim())) && primaryLines.some(l => /claude|gpt/i.test(l.group ?? ''));
		let tileMaxPrimary = 0;
		const primary: UsagePrimaryMetricView[] = primaryLines.map(line => {
			tileMaxPrimary = Math.max(tileMaxPrimary, line.percent);
			maxPrimaryPercent = Math.max(maxPrimaryPercent, line.percent);
			const at = line.resets ? resetInstant(line.resets, now) : undefined;
			const countdown = at ? relativeCountdown(at, now, t) : undefined;
			return {
				tag: shortWindowTag(line),
				label: localizedLineLabel(tile, line, t),
				percent: Math.max(0, Math.min(100, line.percent)),
				percentText: formatPercent(line.percent),
				...(countdown ? { countdown } : {}),
				severity: severityOfPercent(line.percent),
			};
		});

		const groups: { groupLabel?: string; lines: UsageDetailLineView[] }[] = [];
		const hasGroups = limits.some(l => Boolean(l.group));
		for (const line of limits) {
			const groupLabel = hasGroups && line.group ? localizedGroupLabel(line.group, t) : undefined;
			let group = groups[groups.length - 1];
			if (!group || group.groupLabel !== groupLabel) {
				group = { ...(groupLabel ? { groupLabel } : {}), lines: [] };
				groups.push(group);
			}
			const usedStr = formatPercent(line.percent);
			const leftStr = formatPercent(100 - line.percent);
			let resetLine: string | undefined;
			if (line.resets) {
				const at = resetInstant(line.resets, now);
				const baseReset = resetText(line.resets, { resets: t.resets, locale: t.locale }, now);
				const rel = at ? relativeCountdown(at, now, t) : undefined;
				resetLine = rel ? `${baseReset} (${rel})` : baseReset;
			}
			group.lines.push({
				tag: shortWindowTag(line),
				label: localizedLineLabel(tile, line, t),
				percent: Math.max(0, Math.min(100, line.percent)),
				usedText: t.used.replace('{used}', usedStr),
				leftText: t.left.replace('{left}', leftStr),
				...(resetLine ? { resetLine } : {}),
				severity: severityOfPercent(line.percent),
			});
		}

		if (primary.length > 0 || state.busy) {
			tiles.push({
				tile,
				shortName: isClaudePoolOnAgy ? 'Agy·Claude' : (t.shortTileNames[tile] ?? tile),
				fullName: t.tileNames[tile] ?? tile,
				busy: Boolean(state.busy),
				severity: severityOfPercent(tileMaxPrimary),
				primary,
				groups,
			});
		}
	}

	const updatedClock = latestUpdatedAt > 0
		? new Date(latestUpdatedAt).toLocaleTimeString(t.locale, { hour: '2-digit', minute: '2-digit' })
		: undefined;

	return {
		active: tiles.length > 0,
		language,
		severity: severityOfPercent(maxPrimaryPercent),
		anyBusy,
		...(updatedClock ? { updatedClock } : {}),
		...(typeof options?.forceExpanded === 'boolean' ? { forceExpanded: options.forceExpanded } : {}),
		tiles,
	};
}

interface TrackedUsageSurface {
	readonly surface: vscode.breezell.PluginSurface;
	conversationId: string | undefined;
	readonly disposables: vscode.Disposable[];
}

type BreezellSurfaceUi = {
	readonly onDidOpenSurface?: vscode.Event<vscode.breezell.PluginSurface>;
};

export const DEFAULT_COUNTDOWN_TICK_MS = 60_000;
export const DEFAULT_MODEL_POLL_MS = 2_500;
const GEMINI_ONLY_TILES: ReadonlySet<string> = new Set(['antigravity']);
const NO_TILES: ReadonlySet<string> = new Set();

export interface SelectedModelSnapshot {
	readonly knownFromPicker: boolean;
	/**
	 * - `'explicitPlugin'`: `models.list()` explicitly returned an Agent Bridge `current: true` entry.
	 * - `'pluginAgent'`: `models.list()` returned built-in/custom options with NO `current: true`, meaning Breezell's active `modelSelectionOfFeature.Chat` is a plugin agent (`providerName === pluginAgent`, which `_modelOptions` omits).
	 * - `'otherProvider'`: `models.list()` returned a non-Agent-Bridge model with `current: true` (e.g. Breezell, OpenAI Codex, GitHub Copilot, DeepSeek, OpenAI-Compatible).
	 */
	readonly source?: 'explicitPlugin' | 'pluginAgent' | 'otherProvider';
	readonly tile?: 'antigravity' | 'claudeCode';
	readonly modelId?: string;
}

export interface UsageStatusBarOptions {
	readonly now?: () => number;
	/** In-memory countdown refresh interval in ms while connected reset timestamps are active (`0` disables). Default: `60_000`. */
	readonly countdownTickMs?: number;
	/** Lightweight in-memory `models.list()` poll interval while window is focused (`0` disables). Default: `2_500`. */
	readonly modelPollMs?: number;
	readonly isEntangledConversation?: (conversationId: string | undefined) => boolean;
	readonly onRefreshRequest?: () => void | Promise<void>;
	readonly onDidChange?: (entries: ReadonlyMap<string, TileUsageState>, selectedModel: SelectedModelSnapshot) => void;
}

/**
 * Coordinates 5h/7d usage displays across both the Agent Panel inline surface (`chat.input.above`)
 * and the IDE bottom-right `StatusBarItem`, plus Box Space notifications.
 *
 * Automatic passive displays (bottom status bar, chat input drawer, Entanglement top-bar pill) appear
 * ONLY when an Antigravity CLI (Gemini CLI) model is currently selected, keeping other models clutter-free.
 */
export class UsageStatusBar implements vscode.Disposable {
	private readonly states = new Map<string, TileUsageState>();
	private readonly conversationModels = new Map<string, { readonly tile: string; readonly modelId?: string }>();
	private readonly surfaces = new Set<TrackedUsageSurface>();
	/** Last payload each quota surface was sent, as JSON (unchanged ones are not sent again). */
	private readonly lastUsagePayload = new Map<TrackedUsageSurface, string>();
	private readonly listeners: vscode.Disposable[] = [];
	private readonly item: vscode.StatusBarItem | undefined;
	private readonly nowFn: () => number;
	private readonly tickMs: number;
	private readonly modelPollMs: number;
	private countdownTimer: ReturnType<typeof setInterval> | undefined;
	private modelPollTimer: ReturnType<typeof setInterval> | undefined;
	private pickerModel: SelectedModelSnapshot = { knownFromPicker: false };
	private lastPluginTurn: { readonly tile: string; readonly modelId?: string } | undefined;
	private activeConversationId: string | undefined;
	private editorFocused = true;
	private modelSyncInFlight = false;
	private isEntangledFn: ((conversationId: string | undefined) => boolean) | undefined;
	private onRefreshFn: (() => void | Promise<void>) | undefined;
	private onChangeFn: ((entries: ReadonlyMap<string, TileUsageState>, selectedModel: SelectedModelSnapshot) => void) | undefined;
	private minimized = false;
	private manualOpen = false;
	private expandedOverride: boolean | undefined;
	private disposed = false;

	constructor(options?: UsageStatusBarOptions) {
		this.nowFn = options?.now ?? (() => Date.now());
		this.tickMs = options?.countdownTickMs ?? DEFAULT_COUNTDOWN_TICK_MS;
		this.modelPollMs = options?.modelPollMs ?? DEFAULT_MODEL_POLL_MS;
		this.isEntangledFn = options?.isEntangledConversation;
		this.onRefreshFn = options?.onRefreshRequest;
		this.onChangeFn = options?.onDidChange;
		const create = (vscode.window as unknown as {
			createStatusBarItem?: (id: string, alignment?: vscode.StatusBarAlignment, priority?: number) => vscode.StatusBarItem;
		} | undefined)?.createStatusBarItem;
		if (typeof create === 'function') {
			const right = (vscode as unknown as { StatusBarAlignment?: { Right?: number } }).StatusBarAlignment?.Right ?? 2;
			this.item = create.call(vscode.window, 'agentBridge.usageStatus', right as vscode.StatusBarAlignment, 100);
			this.item.name = 'Agent Bridge Usage';
			this.item.command = USAGE_REFRESH_COMMAND;
			this.item.hide();
		}
		const ui = (vscode.breezell as unknown as { ui?: BreezellSurfaceUi } | undefined)?.ui;
		if (typeof ui?.onDidOpenSurface === 'function') {
			this.listeners.push(ui.onDidOpenSurface(surface => this.attachSurface(surface)));
		}
		const chatApi = (vscode.breezell as unknown as {
			chat?: {
				onDidStartTurn?: vscode.Event<{ readonly conversationId: string }>;
				onDidFinishTurn?: vscode.Event<{ readonly conversationId: string }>;
			};
		} | undefined)?.chat;
		if (typeof chatApi?.onDidStartTurn === 'function') {
			this.listeners.push(chatApi.onDidStartTurn(e => {
				if (typeof e?.conversationId === 'string' && e.conversationId) {
					this.activeConversationId = e.conversationId;
				}
				void this.syncSelectedModel();
			}));
		}
		if (typeof chatApi?.onDidFinishTurn === 'function') {
			this.listeners.push(chatApi.onDidFinishTurn(() => {
				void this.syncSelectedModel();
			}));
		}
		const appApi = (vscode.breezell as unknown as {
			app?: { onDidChangeFocus?: vscode.Event<{ readonly editorFocused: boolean }> };
		} | undefined)?.app;
		if (typeof appApi?.onDidChangeFocus === 'function') {
			this.listeners.push(appApi.onDidChangeFocus(focus => {
				this.editorFocused = focus?.editorFocused !== false;
				this.syncModelPollTimer();
				if (this.editorFocused) {
					void this.syncSelectedModel();
				}
			}));
		}
		const configChanged = vscode.workspace?.onDidChangeConfiguration;
		if (typeof configChanged === 'function') {
			this.listeners.push(configChanged(e => {
				if (!this.disposed && e.affectsConfiguration(`agentBridge.${USAGE_DISPLAY_SETTING}`)) {
					this.manualOpen = false;
					this.expandedOverride = false;
					if (this.displayMode() !== 'statusBarOnly') {
						this.minimized = false;
					}
					this.render();
				}
			}));
		}
		const languageChanged = vscode.breezell?.onDidChangeLanguage;
		if (typeof languageChanged === 'function') {
			this.listeners.push(languageChanged(() => {
				if (!this.disposed) {
					this.render();
				}
			}));
		}
		void this.syncSelectedModel();
		this.syncModelPollTimer();
	}

	/** Binds runtime callbacks after `CausalDashboardHub` & bridges are created. */
	bind(handlers: {
		readonly isEntangledConversation?: (conversationId: string | undefined) => boolean;
		readonly onRefreshRequest?: () => void | Promise<void>;
		readonly onDidChange?: (entries: ReadonlyMap<string, TileUsageState>, selectedModel: SelectedModelSnapshot) => void;
	}): void {
		if (handlers.isEntangledConversation) {
			this.isEntangledFn = handlers.isEntangledConversation;
		}
		if (handlers.onRefreshRequest) {
			this.onRefreshFn = handlers.onRefreshRequest;
		}
		if (handlers.onDidChange) {
			this.onChangeFn = handlers.onDidChange;
		}
		this.render();
	}

	/** Records which Agent Bridge tile & model answered a conversation turn. */
	noteConversationModel(conversationId: string | undefined, tile: string, modelId?: string): void {
		if (this.disposed || !conversationId) {
			return;
		}
		this.activeConversationId = conversationId;
		this.lastPluginTurn = { tile, ...(modelId ? { modelId } : {}) };
		this.conversationModels.set(conversationId, { tile, ...(modelId ? { modelId } : {}) });
		if (this.conversationModels.size > 300) {
			const oldest = this.conversationModels.keys().next().value;
			if (oldest) {
				this.conversationModels.delete(oldest);
			}
		}
		void this.syncSelectedModel();
		this.render();
	}

	/**
	 * Queries `vscode.breezell.models.list()` (pure in-memory normal permission) to track the live model picker choice.
	 *
	 * Important Breezell host invariant (`BreezellSettingsService._modelOptions`):
	 * `_modelOptions` lists built-in & custom providers (`Breezell`, `OpenAI Codex`, `GitHub Copilot`, `DeepSeek`,
	 * `OpenAI-Compatible`), whereas plugin agent selections (`Antigravity CLI`, `Claude Code`) use `providerName: pluginAgent`
	 * outside `_modelOptions`. Therefore:
	 * - `current !== undefined` (not matching Agent Bridge) => user selected a non-plugin provider (`otherProvider`).
	 * - `choices.length > 0 && current === undefined` => user selected a plugin agent model (`pluginAgent`)!
	 */
	async syncSelectedModel(): Promise<void> {
		if (this.disposed || this.modelSyncInFlight) {
			return;
		}
		const listFn = (vscode.breezell as unknown as {
			models?: { list?: () => Thenable<readonly { readonly provider: string; readonly model: string; readonly current: boolean }[]> };
		} | undefined)?.models?.list;
		if (typeof listFn !== 'function') {
			return;
		}
		this.modelSyncInFlight = true;
		try {
			const choices = await Promise.resolve(listFn());
			if (this.disposed || !Array.isArray(choices)) {
				return;
			}
			const current = choices.find(c => c?.current);
			let next: SelectedModelSnapshot;
			if (current) {
				const parsed = parseAgentBridgeModelChoice(current);
				next = parsed
					? { knownFromPicker: true, source: 'explicitPlugin', tile: parsed.tile, modelId: parsed.modelId }
					: { knownFromPicker: true, source: 'otherProvider' };
			} else if (choices.length > 0) {
				const resolved = this.resolveActivePluginTile();
				next = {
					knownFromPicker: true,
					source: 'pluginAgent',
					...(resolved ? { tile: resolved.tile, ...(resolved.modelId ? { modelId: resolved.modelId } : {}) } : {}),
				};
			} else {
				next = { knownFromPicker: false };
			}
			if (
				next.knownFromPicker !== this.pickerModel.knownFromPicker
				|| next.source !== this.pickerModel.source
				|| next.tile !== this.pickerModel.tile
				|| next.modelId !== this.pickerModel.modelId
			) {
				this.pickerModel = next;
				if (next.source === 'otherProvider' || (next.tile && next.tile !== 'antigravity')) {
					this.manualOpen = false;
					this.expandedOverride = false;
				}
				this.render();
			}
		} catch {
			// Graceful fallback when permission is disabled or host is older.
		} finally {
			this.modelSyncInFlight = false;
		}
	}

	private resolveActivePluginTile(conversationId?: string): { readonly tile: 'antigravity' | 'claudeCode'; readonly modelId?: string } | undefined {
		const convKey = conversationId || this.activeConversationId;
		const conv = convKey ? this.conversationModels.get(convKey) : undefined;
		if (conv && (conv.tile === 'antigravity' || conv.tile === 'claudeCode')) {
			return { tile: conv.tile, ...(conv.modelId ? { modelId: conv.modelId } : {}) };
		}
		const agyOn = this.states.get('antigravity')?.connected === true;
		const claudeOn = this.states.get('claudeCode')?.connected === true;
		if (agyOn && !claudeOn) {
			return { tile: 'antigravity', ...(this.lastPluginTurn?.tile === 'antigravity' && this.lastPluginTurn.modelId ? { modelId: this.lastPluginTurn.modelId } : {}) };
		}
		if (claudeOn && !agyOn) {
			return { tile: 'claudeCode', ...(this.lastPluginTurn?.tile === 'claudeCode' && this.lastPluginTurn.modelId ? { modelId: this.lastPluginTurn.modelId } : {}) };
		}
		if (this.lastPluginTurn && (this.lastPluginTurn.tile === 'antigravity' || this.lastPluginTurn.tile === 'claudeCode')) {
			return { tile: this.lastPluginTurn.tile, ...(this.lastPluginTurn.modelId ? { modelId: this.lastPluginTurn.modelId } : {}) };
		}
		return agyOn ? { tile: 'antigravity' } : undefined;
	}

	/** Snapshot of current picker selection state. */
	selectedModelSnapshot(): SelectedModelSnapshot {
		return this.pickerModel;
	}

	/** Resolves whether an Antigravity CLI (Gemini CLI) model is currently selected for passive quota displays. */
	isGeminiCliSelected(conversationId?: string): { readonly selected: boolean; readonly modelId?: string } {
		if (this.pickerModel.knownFromPicker) {
			if (this.pickerModel.source === 'otherProvider') {
				return { selected: false };
			}
			if (this.pickerModel.source === 'explicitPlugin') {
				return {
					selected: this.pickerModel.tile === 'antigravity',
					...(this.pickerModel.tile === 'antigravity' && this.pickerModel.modelId ? { modelId: this.pickerModel.modelId } : {}),
				};
			}
			const resolved = this.resolveActivePluginTile(conversationId);
			return {
				selected: resolved?.tile === 'antigravity',
				...(resolved?.tile === 'antigravity' && resolved.modelId ? { modelId: resolved.modelId } : {}),
			};
		}
		const resolved = this.resolveActivePluginTile(conversationId);
		return {
			selected: resolved?.tile === 'antigravity',
			...(resolved?.tile === 'antigravity' && resolved.modelId ? { modelId: resolved.modelId } : {}),
		};
	}

	/** Snapshot of current tile usage states for Box Space & Entanglement Dashboard sync. */
	entriesSnapshot(): ReadonlyMap<string, TileUsageState> {
		return new Map(this.states);
	}

	/** Updates a tile's connection/usage snapshot and re-renders all quota surfaces. */
	update(tile: string, state: TileUsageState): void {
		if (this.disposed) {
			return;
		}
		const prev = this.states.get(tile);
		const keepPrevLimits = state.connected && state.limits === undefined;
		this.states.set(tile, {
			connected: state.connected,
			limits: keepPrevLimits ? prev?.limits : state.limits,
			updatedAt: state.updatedAt ?? (keepPrevLimits ? prev?.updatedAt : undefined),
			busy: state.busy ?? (state.connected ? (prev?.busy ?? false) : false),
		});
		this.syncModelPollTimer();
		void this.syncSelectedModel();
		this.render();
	}

	/** Sets the refreshing spinner state for a tile while keeping its previous numbers visible. */
	setBusy(tile: string, busy: boolean): void {
		if (this.disposed) {
			return;
		}
		const prev = this.states.get(tile);
		if (!prev || prev.busy === busy) {
			return;
		}
		this.states.set(tile, { ...prev, busy });
		this.render();
	}

	/** Removes a tile (turned off, disconnected, or disposed). */
	clear(tile: string): void {
		if (this.disposed) {
			return;
		}
		if (this.states.delete(tile)) {
			this.syncModelPollTimer();
			this.render();
		}
	}

	/** Re-pushes inline surface visibility (e.g. when a conversation toggles Entanglement mode). */
	refreshSurfaces(): void {
		if (!this.disposed) {
			this.pushAllSurfaces();
		}
	}

	/**
	 * Invoked by the chat input toolbar `pulse` button or `/usage` slash command:
	 * directly opens (or collapses) the full detailed multi-group quota card (`media/usage-bar.html`)
	 * above the chat input box (`forceExpanded: true`) and refreshes limits in the background.
	 */
	async togglePanel(_arg?: string | { readonly conversationId?: string }): Promise<void> {
		if (this.disposed) {
			return;
		}
		await this.syncSelectedModel();
		const lang = this.language();
		const t = STRINGS[lang] ?? STRINGS.en;
		const hasAnyConnected = [...this.states.values()].some(s => s.connected);
		if (!hasAnyConnected) {
			if (this.onRefreshFn) {
				await Promise.resolve(this.onRefreshFn()).catch(() => undefined);
			}
			if (![...this.states.values()].some(s => s.connected)) {
				void vscode.window?.showInformationMessage?.(t.noConnectedNotice);
				return;
			}
		}

		if (this.minimized || !this.manualOpen) {
			this.minimized = false;
			this.manualOpen = true;
			this.expandedOverride = true;
		} else {
			this.manualOpen = false;
			this.expandedOverride = false;
		}
		this.pushAllSurfaces(this.expandedOverride);

		// Trigger background `/usage` refresh so opening the detailed card always fetches fresh numbers.
		if (this.onRefreshFn) {
			void Promise.resolve(this.onRefreshFn()).catch(() => undefined);
		}

		// Only fall back to an information message when no chat input surface is mounted at all (e.g. Command Palette with chat closed).
		if (this.manualOpen && this.surfaces.size === 0) {
			const latest = buildUsageStatusView(this.states, lang, new Date(this.nowFn()));
			if (latest.plainText) {
				void vscode.window?.showInformationMessage?.(`${t.statusToastPrefix}${latest.plainText}`);
			}
		}
	}

	/** Current rendered view for the IDE bottom status bar (visible ONLY when a Gemini CLI model is selected). */
	currentView(): RenderedUsageStatus {
		const sel = this.isGeminiCliSelected();
		return buildUsageStatusView(this.states, this.language(), new Date(this.nowFn()), {
			onlyTiles: sel.selected ? GEMINI_ONLY_TILES : NO_TILES,
			...(sel.modelId ? { activeModelId: sel.modelId } : {}),
		});
	}

	private displayMode(): UsageDisplayMode {
		const raw = vscode.workspace?.getConfiguration?.('agentBridge')?.get<string>(USAGE_DISPLAY_SETTING, 'statusBarOnly');
		return raw === 'always' || raw === 'entanglementOnly' || raw === 'statusBarOnly' ? raw : 'statusBarOnly';
	}

	private isSurfaceAllowed(conversationId: string | undefined): boolean {
		// Explicit user click on toolbar `pulse` button or `/usage` ALWAYS opens the detailed breakdown card!
		if (this.manualOpen) {
			return true;
		}
		const sel = this.isGeminiCliSelected(conversationId);
		if (!sel.selected) {
			return false;
		}
		if (this.minimized) {
			return false;
		}
		const mode = this.displayMode();
		if (mode === 'statusBarOnly') {
			return false;
		}
		const entangled = Boolean(this.isEntangledFn?.(conversationId));
		if (mode === 'entanglementOnly') {
			return entangled;
		}
		// In `always` mode, avoid stacking a second framed plugin box when the Entanglement Top Bar is already showing quota at the top.
		return !entangled;
	}

	private attachSurface(surface: vscode.breezell.PluginSurface): void {
		if (this.disposed || surface.surfaceId !== USAGE_BAR_SURFACE_ID) {
			return;
		}
		const initialConv = typeof surface.context?.conversationId === 'string' && surface.context.conversationId
			? surface.context.conversationId
			: undefined;
		const tracked: TrackedUsageSurface = { surface, conversationId: initialConv, disposables: [] };
		this.surfaces.add(tracked);

		if (typeof surface.onDidReceiveMessage === 'function') {
			tracked.disposables.push(surface.onDidReceiveMessage(raw => {
				if (this.disposed || !raw || typeof raw !== 'object') {
					return;
				}
				const msg = raw as Record<string, unknown>;
				if (msg.type === 'ready') {
					// A (re)loaded surface has nothing on screen yet: always sent.
					this.lastUsagePayload.delete(tracked);
					this.pushSurface(tracked);
				} else if (msg.type === 'surface.context') {
					const nextConv = typeof msg.conversationId === 'string' && msg.conversationId ? msg.conversationId : undefined;
					tracked.conversationId = nextConv;
					if (nextConv) {
						this.activeConversationId = nextConv;
					}
					void this.syncSelectedModel();
					this.pushSurface(tracked);
				} else if (msg.type === 'refresh') {
					if (this.onRefreshFn) {
						void Promise.resolve(this.onRefreshFn()).catch(() => undefined);
					}
				} else if (msg.type === 'minimize') {
					this.minimized = true;
					this.manualOpen = false;
					this.expandedOverride = false;
					this.pushAllSurfaces(false);
				} else if (msg.type === 'setExpanded' && typeof msg.expanded === 'boolean') {
					this.expandedOverride = msg.expanded;
				}
			}));
		}
		if (typeof surface.onDidClose === 'function') {
			tracked.disposables.push(surface.onDidClose(() => {
				this.detachSurface(tracked);
			}));
		}
		this.pushSurface(tracked);
	}

	private detachSurface(tracked: TrackedUsageSurface): void {
		this.surfaces.delete(tracked);
		this.lastUsagePayload.delete(tracked);
		for (const d of tracked.disposables) {
			d.dispose();
		}
		tracked.disposables.length = 0;
	}

	private pushSurface(tracked: TrackedUsageSurface, forceExpanded?: boolean): void {
		const lang = this.language();
		const now = new Date(this.nowFn());
		const sel = this.isGeminiCliSelected(tracked.conversationId);
		const visible = this.isSurfaceAllowed(tracked.conversationId);
		const onlyTiles = this.manualOpen
			? (this.states.get('antigravity')?.connected ? GEMINI_ONLY_TILES : undefined)
			: (sel.selected ? GEMINI_ONLY_TILES : NO_TILES);
		const payload = buildUsageSurfacePayload(this.states, lang, now, {
			visible,
			...(onlyTiles ? { onlyTiles } : {}),
			...(sel.modelId ? { activeModelId: sel.modelId } : {}),
			...(typeof forceExpanded === 'boolean' ? { forceExpanded } : this.manualOpen ? { forceExpanded: true } : {}),
		});
		// An unchanged quota strip is not sent again (no re-render, no flicker); an explicit expand/collapse always is.
		const json = JSON.stringify(payload);
		if (typeof forceExpanded !== 'boolean' && this.lastUsagePayload.get(tracked) === json) {
			return;
		}
		this.lastUsagePayload.set(tracked, json);
		Promise.resolve(tracked.surface.postMessage({ type: 'usage.state', payload })).catch(() => { this.lastUsagePayload.delete(tracked); });
	}

	private pushAllSurfaces(forceExpanded?: boolean): void {
		for (const tracked of this.surfaces) {
			this.pushSurface(tracked, forceExpanded);
		}
	}

	private render(): void {
		if (this.disposed) {
			return;
		}
		const view = this.currentView();
		if (this.item) {
			if (!view.visible) {
				this.item.hide();
			} else {
				this.item.text = view.text;
				const MarkdownCtor = (vscode as unknown as { MarkdownString?: new (value?: string) => vscode.MarkdownString }).MarkdownString;
				if (typeof MarkdownCtor === 'function') {
					const md = new MarkdownCtor(view.tooltipMarkdown);
					md.supportThemeIcons = true;
					this.item.tooltip = md;
				} else {
					this.item.tooltip = view.tooltipMarkdown;
				}
				const ThemeColorCtor = (vscode as unknown as { ThemeColor?: new (id: string) => vscode.ThemeColor }).ThemeColor;
				if (typeof ThemeColorCtor === 'function') {
					this.item.backgroundColor = view.severity === 'error'
						? new ThemeColorCtor('statusBarItem.errorBackground')
						: view.severity === 'warning'
							? new ThemeColorCtor('statusBarItem.warningBackground')
							: undefined;
				}
				this.item.show();
			}
		}
		this.pushAllSurfaces();
		try {
			this.onChangeFn?.(this.entriesSnapshot(), this.pickerModel);
		} catch {
			// Dashboard observer failures must never disrupt usage rendering.
		}
		this.syncCountdownTimer();
	}

	private syncModelPollTimer(): void {
		const listFn = (vscode.breezell as unknown as {
			models?: { list?: unknown };
		} | undefined)?.models?.list;
		const agyConnected = this.states.get('antigravity')?.connected === true;
		const needsPoll = !this.disposed && this.modelPollMs > 0 && this.editorFocused && agyConnected && typeof listFn === 'function';
		if (needsPoll && !this.modelPollTimer) {
			this.modelPollTimer = setInterval(() => {
				if (!this.disposed && this.editorFocused) {
					void this.syncSelectedModel();
				}
			}, this.modelPollMs);
			this.modelPollTimer.unref?.();
		} else if (!needsPoll && this.modelPollTimer) {
			clearInterval(this.modelPollTimer);
			this.modelPollTimer = undefined;
		}
	}

	private syncCountdownTimer(): void {
		const needsTick = !this.disposed
			&& this.tickMs > 0
			&& [...this.states.values()].some(s => s.connected && s.limits?.some(l => Boolean(l.resets)));
		if (needsTick && !this.countdownTimer) {
			this.countdownTimer = setInterval(() => {
				if (!this.disposed) {
					this.render();
				}
			}, this.tickMs);
			this.countdownTimer.unref?.();
		} else if (!needsTick && this.countdownTimer) {
			clearInterval(this.countdownTimer);
			this.countdownTimer = undefined;
		}
	}

	private language(): LanguageKey {
		return languageKey(vscode.breezell?.language || vscode.env.language);
	}

	dispose(): void {
		this.disposed = true;
		if (this.countdownTimer) {
			clearInterval(this.countdownTimer);
			this.countdownTimer = undefined;
		}
		if (this.modelPollTimer) {
			clearInterval(this.modelPollTimer);
			this.modelPollTimer = undefined;
		}
		this.states.clear();
		this.conversationModels.clear();
		this.item?.dispose();
		for (const tracked of [...this.surfaces]) {
			this.detachSurface(tracked);
		}
		for (const l of this.listeners) {
			l.dispose();
		}
		this.listeners.length = 0;
	}
}
