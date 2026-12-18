/*
 * What Antigravity CLI's tile page says, in Breezell's display language: its connection, its version and models, and
 * its plan's limits (core/texts.ts has what every tile's page is made of).
 */
import { fill, locationText, usageMeter, type LanguageKey, type SignInStatus } from '../../core/texts';
import type { UsageLine } from '../../core/limits';
import type { AgyCheck, AgyConnection } from './program';

/** What Antigravity CLI's tile says (its page and its conversations), in Breezell's display language. */
export interface AgyTexts {
	readonly notInstalled: string;
	/** Windows, where WSL was looked at too. */
	readonly notInstalledWindows: string;
	readonly wslLocation: string;
	/** {version}; {said}: saidAs, when agy said something when asked for its models. */
	readonly notSignedIn: string;
	/** What agy said, quoted: {said}. */
	readonly saidAs: string;
	readonly failed: string;
	readonly network: string;
	readonly connections: Readonly<Record<AgyConnection['source'], string>>;
	readonly noProxy: string;
	readonly unreachable: string;
	readonly signedInWith: string;
	readonly googleAccount: string;
	readonly version: string;
	readonly location: string;
	readonly models: string;
	/** {count} */
	readonly modelCount: string;
	readonly notConnected: string;
	readonly entanglementNote: string;
	readonly folderUnreachable: string;
	/** Usage bars: a limit of a group of models, {limit} {group}. */
	readonly limitOf: string;
	readonly fiveHourLimit: string;
	readonly weeklyLimit: string;
	readonly geminiModels: string;
	readonly claudeGptModels: string;
	/** {time} */
	readonly resets: string;
	/** The locale a reset time is written in. */
	readonly locale: string;
	/**
	 * Calls agy refused for want of an approval it cannot ask for, and ended its turn on (turn.ts runAgyTurn): the question
	 * card asking to let them through ({tools}) and its answers; why it stopped, when they were not let through.
	 */
	readonly grantQuestion: string;
	readonly grantAllow: string;
	readonly grantDeny: string;
	/** {tools} */
	readonly refusedByUser: string;
	/** {tools}: no question card to ask with (a teammate, a Breezell without one). */
	readonly refusedMcp: string;
	/** {actions}: what else agy refused so. */
	readonly refusedOther: string;
}

export const AGY_TEXTS: Readonly<Record<LanguageKey, AgyTexts>> = {
	'en': {
		notInstalled: 'Antigravity CLI (agy) was not found on this computer. Install it from antigravity.google, run agy in a terminal and sign in with your Google account, then check again.',
		notInstalledWindows: 'Antigravity CLI (agy) was found neither in Windows nor in WSL. Install it in either from antigravity.google, run agy in its terminal and sign in with your Google account, then check again.',
		wslLocation: 'WSL ({distro}): {path}',
		notSignedIn: 'Antigravity CLI {version} is installed but not signed in. Run agy in a terminal and sign in with your Google account, then check again. {said}',
		saidAs: '(agy: {said})',
		failed: 'Could not read the status of Antigravity CLI: {message}',
		network: 'Gemini connection',
		connections: { original: 'Existing connection', editor: 'Editor proxy', environment: 'Environment proxy', system: 'System proxy', winhttp: 'WinHTTP proxy', wsl: 'WSL proxy', client: 'Local proxy app' },
		noProxy: 'agy could not reach Google. No supported proxy was found. Start your proxy app or set a proxy in your user settings, then check again.',
		unreachable: 'agy could not list models through the existing connection or any of the {count} proxies tested. Check your proxy app and try again.',
		signedInWith: 'Signed in with',
		googleAccount: 'Google account',
		version: 'Antigravity CLI version',
		location: 'Program',
		models: 'Models',
		modelCount: '{count} available',
		notConnected: 'Antigravity CLI is not connected. Turn it on in Box › Models › Sign in, then send again.',
		entanglementNote: 'Antigravity CLI works in Agent mode here. Entanglement is a mode of Breezell\'s own models, so the Entanglement Dashboard does not apply.',
		folderUnreachable: 'The Antigravity CLI connected cannot work in this conversation\'s folder ({folder}). Install agy where the folder is (in WSL for a WSL folder), or open a folder of this computer.',
		limitOf: '{limit} ({group})',
		fiveHourLimit: '5-hour limit',
		weeklyLimit: 'Weekly limit',
		geminiModels: 'Gemini models',
		claudeGptModels: 'Claude and GPT models',
		resets: 'Resets {time}',
		locale: 'en-US',
		grantQuestion: 'Antigravity CLI wants to use {tools}, an MCP tool of its own, and needs your approval: it cannot ask for it here, and stops without it. Allow it and let it go on?',
		grantAllow: 'Allow and go on',
		grantDeny: 'Do not allow',
		refusedByUser: 'Antigravity CLI stopped here: you did not allow {tools}.',
		refusedMcp: 'Antigravity CLI stopped here: it needs your approval to use {tools}, and cannot ask for it in Breezell. Turn on auto-approve for MCP tools, then send again.',
		refusedOther: 'Antigravity CLI stopped here: {actions} needs an approval it cannot ask for in Breezell.',
	},
	'zh-tw': {
		notInstalled: '這台電腦上找不到 Antigravity CLI（agy）。請到 antigravity.google 安裝，在終端機執行 agy 並用 Google 帳號登入，再重新檢查。',
		notInstalledWindows: '在 Windows 和 WSL 中都找不到 Antigravity CLI（agy）。請到 antigravity.google 下載，在其中一邊安裝，在該處的終端機執行 agy 並用 Google 帳號登入，再重新檢查。',
		wslLocation: 'WSL（{distro}）：{path}',
		notSignedIn: '已找到 Antigravity CLI {version}，但尚未登入。請在終端機執行 agy，用 Google 帳號登入，再重新檢查。{said}',
		saidAs: '（agy：{said}）',
		failed: '無法讀取 Antigravity CLI 的狀態：{message}',
		network: 'Gemini 連線',
		connections: { original: '原本的連線', editor: '編輯器代理', environment: '環境變數代理', system: '系統代理', winhttp: 'WinHTTP 代理', wsl: 'WSL 代理', client: '本機代理程式' },
		noProxy: 'agy 無法連到 Google，這台電腦上也找不到支援的代理。請啟動代理程式，或在使用者設定中指定代理，再重新檢查。',
		unreachable: 'agy 使用原本的連線和測試過的 {count} 個代理都無法取得模型清單。請確認代理程式能連到 Google，再重新檢查。',
		signedInWith: '登入方式',
		googleAccount: 'Google 帳號',
		version: 'Antigravity CLI 版本',
		location: '程式位置',
		models: '模型',
		modelCount: '可用 {count} 個',
		notConnected: 'Antigravity CLI 尚未連接。請在 Box › 模型 › 帳號登入 中開啟後再送出。',
		entanglementNote: 'Antigravity CLI 在這裡以「代理」模式運作。「糾纏」是 Breezell 自己模型的模式，所以不會顯示糾纏模式面板。',
		folderUnreachable: '目前連接的 Antigravity CLI 無法在這個對話的資料夾（{folder}）中工作。請在資料夾所在的環境安裝 agy（WSL 資料夾就裝在 WSL 裡），或開啟這台電腦上的資料夾。',
		limitOf: '{limit}（{group}）',
		fiveHourLimit: '5 小時限額',
		weeklyLimit: '每週限額',
		geminiModels: 'Gemini 模型',
		claudeGptModels: 'Claude 與 GPT 模型',
		resets: '重設時間：{time}',
		locale: 'zh-TW',
		grantQuestion: 'Antigravity CLI 要使用它自己的 MCP 工具 {tools}，需要你核准；它在這裡無法自己詢問，沒有核准就會停下。要允許並讓它繼續嗎？',
		grantAllow: '允許並繼續',
		grantDeny: '不允許',
		refusedByUser: 'Antigravity CLI 停在這裡：你沒有允許 {tools}。',
		refusedMcp: 'Antigravity CLI 停在這裡：它需要你核准才能使用 {tools}，但無法在 Breezell 中詢問。請開啟「MCP 工具」自動核准後再送出。',
		refusedOther: 'Antigravity CLI 停在這裡：{actions} 需要核准，但它無法在 Breezell 中詢問。',
	},
	'zh-cn': {
		notInstalled: '这台电脑上找不到 Antigravity CLI（agy）。请到 antigravity.google 安装，在终端执行 agy 并用 Google 账号登录，再重新检查。',
		notInstalledWindows: '在 Windows 和 WSL 中都找不到 Antigravity CLI（agy）。请到 antigravity.google 下载，在其中一边安装，在该处的终端执行 agy 并用 Google 账号登录，再重新检查。',
		wslLocation: 'WSL（{distro}）：{path}',
		notSignedIn: '已找到 Antigravity CLI {version}，但尚未登录。请在终端执行 agy，用 Google 账号登录，再重新检查。{said}',
		saidAs: '（agy：{said}）',
		failed: '无法读取 Antigravity CLI 的状态：{message}',
		network: 'Gemini 连接',
		connections: { original: '原有连接', editor: '编辑器代理', environment: '环境变量代理', system: '系统代理', winhttp: 'WinHTTP 代理', wsl: 'WSL 代理', client: '本机代理程序' },
		noProxy: 'agy 无法连接 Google，这台电脑上也找不到支持的代理。请启动代理程序，或在用户设置中指定代理，然后重新检查。',
		unreachable: 'agy 使用原有连接和测试过的 {count} 个代理都无法获取模型列表。请确认代理程序能连接 Google，然后重新检查。',
		signedInWith: '登录方式',
		googleAccount: 'Google 账号',
		version: 'Antigravity CLI 版本',
		location: '程序位置',
		models: '模型',
		modelCount: '可用 {count} 个',
		notConnected: 'Antigravity CLI 尚未连接。请在 Box › 模型 › 账号登录 中开启后再发送。',
		entanglementNote: 'Antigravity CLI 在这里以“代理”模式运行。“纠缠”是 Breezell 自己模型的模式，所以不会显示纠缠模式面板。',
		folderUnreachable: '当前连接的 Antigravity CLI 无法在这个对话的文件夹（{folder}）中工作。请在文件夹所在的环境安装 agy（WSL 文件夹就装在 WSL 里），或打开这台电脑上的文件夹。',
		limitOf: '{limit}（{group}）',
		fiveHourLimit: '5 小时限额',
		weeklyLimit: '每周限额',
		geminiModels: 'Gemini 模型',
		claudeGptModels: 'Claude 与 GPT 模型',
		resets: '重置时间：{time}',
		locale: 'zh-CN',
		grantQuestion: 'Antigravity CLI 要使用它自己的 MCP 工具 {tools}，需要你批准；它在这里无法自己询问，没有批准就会停下。要允许并让它继续吗？',
		grantAllow: '允许并继续',
		grantDeny: '不允许',
		refusedByUser: 'Antigravity CLI 停在这里：你没有允许 {tools}。',
		refusedMcp: 'Antigravity CLI 停在这里：它需要你批准才能使用 {tools}，但无法在 Breezell 中询问。请开启“MCP 工具”自动批准后再发送。',
		refusedOther: 'Antigravity CLI 停在这里：{actions} 需要批准，但它无法在 Breezell 中询问。',
	},
};

/** A limit agy's `/usage` names, in the page's language: `5-hour limit (Gemini models)`; one it names otherwise as it is. */
export function agyLimitLabel(line: UsageLine, texts: AgyTexts): string {
	return agyLimit(line, texts).label;
}

function agyLimit(line: UsageLine, texts: AgyTexts) {
	const fiveHour = /^(?:five|5)[\s-]?hour limit$/i.test(line.name);
	const weekly = /^weekly limit$/i.test(line.name);
	const limit = fiveHour ? texts.fiveHourLimit : weekly ? texts.weeklyLimit : line.name;
	const scope = /^gemini models$/i.test(line.group ?? '') ? { group: texts.geminiModels, families: ['gemini'] }
		: /^claude and gpt models$/i.test(line.group ?? '') ? { group: texts.claudeGptModels, families: ['claude', 'openai'] } : undefined;
	const group = scope?.group ?? line.group;
	const label = group ? fill(texts.limitOf, { limit, group }) : limit;
	// Keep the CLI's scope separate from its translated label. A named subgroup (e.g. Gemini Pro)
	// must never be mistaken for the general Gemini quota.
	const restriction = scope ? { families: scope.families }
		: line.group && !/^all models$/i.test(line.group) ? { modelScope: line.group.replace(/\s+models?$/i, '') } : {};
	const windowMinutes = fiveHour ? 300 : weekly ? 10080 : /^daily limit$/i.test(line.name) ? 1440 : undefined;
	if (windowMinutes) {
		return { label, windowMinutes, ...restriction };
	}
	const shortLabel = line.name.replace(/\s+(limit|quota)$/i, '').trim();
	return { label, shortLabel, ...restriction };
}

/** What Antigravity CLI's tile page shows of a check, and of its limits (agy's `/usage`) while connected. */
export function agyStatusOf(check: AgyCheck, texts: AgyTexts, usage?: readonly UsageLine[], now: Date = new Date()): SignInStatus {
	switch (check.kind) {
		case 'notInstalled':
			return { connected: false, detail: check.lookedInWsl ? texts.notInstalledWindows : texts.notInstalled };
		case 'notSignedIn':
			return { connected: false, detail: fill(texts.notSignedIn, { version: check.version, said: check.message ? texts.saidAs.replace('{said}', check.message) : '' }).slice(0, 300) };
		case 'networkError':
			return { connected: false, detail: check.attempted ? fill(texts.unreachable, { count: String(check.attempted) }) : texts.noProxy };
		case 'failed':
			return { connected: false, detail: fill(texts.failed, { message: check.message }).slice(0, 300) };
		case 'signedIn':
			return {
				connected: true,
				account: [
					{ label: texts.signedInWith, value: texts.googleAccount },
					...(check.version ? [{ label: texts.version, value: check.version }] : []),
					{ label: texts.location, value: locationText(check, texts.wslLocation) },
					{ label: texts.models, value: fill(texts.modelCount, { count: String(check.models.length) }) },
					...(check.connection ? [{ label: texts.network, value: texts.connections[check.connection.source] }] : []),
				],
				...(usage?.length ? { usage: usage.slice(0, 6).map(line => usageMeter(line, agyLimit(line, texts), texts, now)) } : {}),
			};
	}
}
