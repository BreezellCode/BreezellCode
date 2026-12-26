/*
 * Claude Code's to-do list as its newer tools keep it: TaskCreate adds one item, TaskUpdate changes one (2.1.353 gives
 * them in place of TodoWrite, which tells the whole list at each call). Breezell's to-do card shows a whole list, so it
 * is kept here from what each call said and returned, and each call is drawn as the list it leaves.
 */
import type { TaskItem } from '../../core/turn';
import { nonEmpty, objectOf, VIEW_LIMITS, type Input, type ToolView } from '../../core/views';

type Status = TaskItem['status'];

const KEPT_ITEMS = 200;
const KEPT_CHARS = 300;

export const isTaskListTool = (name: string): boolean => name === 'TaskCreate' || name === 'TaskUpdate';
const statusOf = (value: unknown): Status | undefined => value === 'pending' || value === 'in_progress' || value === 'completed' ? value : undefined;

export class TaskList {
	/** In the order the calls that added them were made; no id: the call has not returned yet (`call`: which). */
	private items: { id?: string; call?: string; text: string; status: Status; over?: boolean }[];
	/** Changes asked for whose call has not returned yet, by call. */
	private readonly asked = new Map<string, Record<string, unknown>>();

	constructor(kept?: readonly TaskItem[]) {
		this.items = (kept ?? []).map(item => ({ ...item }));
		this.turnStarts();
	}

	/** A new message of the user's: a list that is all done is over, and what is added now is a list of its own. */
	turnStarts(): void {
		const shown = this.items.filter(item => !item.over);
		if (shown.length && shown.every(item => item.status === 'completed')) {
			shown.forEach(item => { item.over = true; });
		}
	}

	/** A call begins: the list as it will leave it. Undefined: not one of the list's, or of an item never heard of. */
	begins(call: string, name: string, input: Input): ToolView | undefined {
		if (name === 'TaskCreate') {
			const text = nonEmpty(input?.subject);
			if (!text || this.items.some(item => item.call === call)) {
				return text ? this.view() : undefined;
			}
			this.items.push({ call, text: text.slice(0, KEPT_CHARS), status: 'pending' });
			return this.view();
		}
		if (name !== 'TaskUpdate' || !input || !this.items.some(item => item.id !== undefined && item.id === String(input.taskId))) {
			return undefined;
		}
		this.asked.set(call, input);
		return this.view();
	}

	/** A call returned: what it did is in the list from now on; a call that failed changed nothing. */
	ends(call: string, failed: boolean, text: string, structured?: unknown): ToolView | undefined {
		const result = objectOf(structured);
		const added = this.items.find(item => item.call === call);
		if (added) {
			const id = failed ? undefined : nonEmpty(objectOf(result?.task)?.id) ?? /^Task #(\S+) created/.exec(text)?.[1];
			if (!id) {
				this.items = this.items.filter(item => item !== added);
				return undefined;
			}
			added.id = id;
			delete added.call;
			return this.view();
		}
		const change = this.asked.get(call);
		if (!change) {
			return undefined;
		}
		this.asked.delete(call);
		if (failed || (result?.success !== true && !/^Updated task #/.test(text))) {
			return undefined;
		}
		this.items = changed(this.items, change);
		return this.view();
	}

	/** What is kept for the session's next turn: the items Claude Code has. */
	kept(): TaskItem[] {
		return this.items.flatMap(({ id, text, status, over }) => id === undefined ? [] : [{ id, text, status, ...(over ? { over } : {}) }]).slice(-KEPT_ITEMS);
	}

	private view(): ToolView | undefined {
		let items = this.items;
		for (const change of this.asked.values()) {
			items = changed(items, change);
		}
		const shown = items.filter(item => !item.over).slice(0, VIEW_LIMITS.todos).map(({ text, status }) => ({ text, status }));
		return shown.length ? { kind: 'todos', items: shown } : undefined;
	}
}

/** The items with what a TaskUpdate asks for: another state, another name, or the item gone (`deleted`). */
function changed<T extends { id?: string; text: string; status: Status; over?: boolean }>(items: T[], change: Record<string, unknown>): T[] {
	const id = String(change.taskId);
	const status = statusOf(change.status);
	const text = nonEmpty(change.subject)?.slice(0, KEPT_CHARS);
	return items.flatMap(item => item.id !== id ? [item] : change.status === 'deleted' ? []
		: [{ ...item, ...(status ? { status } : {}), ...(text ? { text } : {}), ...(status && status !== 'completed' ? { over: undefined } : {}) }]);
}
