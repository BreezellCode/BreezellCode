import { refuse } from '../core/refuse';
import type { Model, PdfOp } from './model';
import { MARK_ACTIONS } from './plan-marks';
import { PAGE_ACTIONS } from './plan-pages';
import { Action, Input, Planner, Source } from './planner';
import { PRINTED_ACTIONS } from './plan-printed';

const ACTIONS = new Map<unknown, Action>(Object.entries({ ...PRINTED_ACTIONS, ...MARK_ACTIONS, ...PAGE_ACTIONS }));

/** The agent's edits as one operation. Page numbers in an edit count as the pages lie after the edits before it. */
export async function plan(start: Model, input: Input, source: Source): Promise<{ op: PdfOp; said: string }> {
	const edits = input.edits as Input[];
	if (!Array.isArray(edits) || !edits.length) {
		refuse('edits is missing');
	}
	const planner = new Planner(start, source);
	for (const edit of edits) {
		const action = ACTIONS.get(edit.action) ?? refuse(`${String(edit.action)} is not an action`);
		await action(planner, edit);
	}
	const { ops, said, model } = planner;
	return {
		op: ops.length === 1 ? ops[0] : { t: 'many', ops },
		said: `${said.join('; ')}. The file has ${model.leaves.length} pages.`,
	};
}
