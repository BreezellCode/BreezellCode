import type { Overview } from '../worker/picture';
import { ask, focusOnEntry, onAsk, onChanged, onMake, onPrint, onSettle, reportProblem, start } from './kit';
import { PhoneView } from './picture-phone';
import { View } from './picture-view';
import { onPhone } from './touch';

// The bytes are asked for together with everything else: one way to the worker and back, not two
const bytes = ask<Uint8Array>('bytes');
bytes.catch(() => {
	/* told by the start */
});
let view: View | undefined;
const begin = (first?: Promise<Uint8Array>): Promise<unknown> =>
	start<Overview>('picture', file => {
		view ??= onPhone() ? new PhoneView() : new View();
		view.begin(file, first);
		if (first) {
			focusOnEntry(() => view!.stage.focus({ preventScroll: true }));
		}
	});
const begun = begin(bytes);
onChanged(change => void view?.heard(change).catch(reportProblem));
onMake('picture', async ending => {
	await begun;
	return view!.write(String(ending));
});
onPrint(() => view?.print());
onAsk(() => view?.asked());
onSettle(() => view?.flush());
/** In a window of its own the next picture comes to the same page: nothing goes dark in between. */
addEventListener('office-again', event => {
	event.preventDefault();
	void begin();
});
