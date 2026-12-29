import { Value, writable } from '../pdf/model';
import { ask, el, reportProblem, picker, Picker } from './kit';
import type { View } from './pdf';
import { placeAt, Note, PIXELS_PER_POINT, Sheet } from './pdf-sheet';
import { textPicture } from './pdf-files';
import { onPhone } from './touch';

/** The fields of a form, as boxes that are filled in on the page. */
export class Forms {
	constructor(private readonly view: View) {}
	lay(sheet: Sheet): void {
		for (const note of sheet.notes) {
			if (
				note.subtype !== 'Widget' ||
				!note.fieldName ||
				note.pushButton ||
				note.fieldType === 'Sig' ||
				!note.fieldType ||
				note.annotationFlags & 2 ||
				note.annotationFlags & 32
			) {
				continue;
			}
			const isReadOnly = !this.view.can('fill') || !!note.readOnly;
			const name = note.fieldName;
			const box = sheet.rectInView(note.rect);
			const label = { 'aria-label': name, title: name };
			let field: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement | Picker;
			if (note.checkBox || note.radioButton) {
				const onValue = (note.checkBox ? note.exportValue : note.buttonValue) ?? 'Yes';
				field = el('input', {
					type: note.checkBox ? 'checkbox' : 'radio',
					name: `${name}`,
					class: `fill tick ${note.radioButton ? 'round' : ''}`,
					...label,
					onchange: () => this.put(note, (field as HTMLInputElement).checked ? onValue : 'Off'),
				});
				field.dataset.on = onValue;
				field.dataset.id = note.id;
			} else if (note.fieldType === 'Ch' && note.combo) {
				field = picker(
					name,
					(note.options ?? []).map(option => [option.exportValue, option.displayValue] as const),
					'',
					value => this.put(note, value),
					{ class: 'fill', title: name },
				);
			} else if (note.fieldType === 'Ch') {
				field = el(
					'select',
					{
						class: 'fill',
						multiple: !!note.multiSelect,
						...label,
						onchange: () => {
							const chosen = [...(field as HTMLSelectElement).selectedOptions].map(option => option.value);
							this.put(note, note.multiSelect ? chosen : (chosen[0] ?? ''));
						},
					},
					...(note.options ?? []).map(option => el('option', { value: option.exportValue }, option.displayValue)),
				);
				field.size = Math.max(2, note.options?.length ?? 2);
			} else {
				let timer = 0;
				const putValue = () => {
					clearTimeout(timer);
					this.put(note, field.value);
				};
				field = note.multiLine
					? el('textarea', { class: 'fill', ...label })
					: el('input', { class: 'fill', type: note.password ? 'password' : 'text', ...label });
				if (note.maxLen) {
					field.maxLength = note.maxLen;
				}
				field.spellcheck = false;
				field.autocomplete = 'off';
				if (onPhone() && !note.multiLine) {
					field.enterKeyHint = 'next';
				}
				field.addEventListener('change', putValue);
				field.addEventListener('blur', putValue);
				field.addEventListener('input', () => {
					this.view.acted = Date.now();
					clearTimeout(timer);
					timer = window.setTimeout(putValue, 1500);
				});
				field.style.textAlign = ['left', 'center', 'right'][note.textAlignment ?? 0];
			}
			field.disabled = isReadOnly;
			field.dataset.name = name;
			if (!(note.checkBox || note.radioButton)) {
				field.style.fontSize = `calc(${(this.letters(note) * PIXELS_PER_POINT).toFixed(2)}px * var(--s))`;
			}
			if (note.borderColor && !note.checkBox && !note.radioButton) {
				field.style.borderColor = `rgb(${Array.from(note.borderColor).join()})`;
			}
			/* what the file draws there must not look out behind it */
			if (note.checkBox || note.radioButton) {
				placeAt(field, [box[0] - 0.5, box[1] - 0.5, box[2] + 1, box[3] + 1]);
			} else {
				this.view.turned(sheet, field, note.rect, note.rotation ?? 0);
			}
			sheet.over.append(field);
		}
	}
	/** From the keyboard of a phone to the field that is read next; after the last one the keyboard goes. */
	next(field: HTMLElement): void {
		const fields = [...this.view.pane.querySelectorAll<HTMLElement>('.fill:is(input, textarea):not(.tick):not(:disabled)')];
		const places = fields.map(one => ({ one, box: one.getBoundingClientRect() }));
		places.sort((a, b) => (Math.abs(a.box.top - b.box.top) > a.box.height / 2 ? a.box.top - b.box.top : a.box.left - b.box.left));
		const following = places[places.findIndex(({ one }) => one === field) + 1]?.one;
		if (following) {
			following.focus({ preventScroll: true });
		} else {
			field.blur();
		}
	}
	/** Width and height of a field as one reads it. */
	extent(note: Note): number[] {
		const width = Math.abs(note.rect[2] - note.rect[0]);
		const height = Math.abs(note.rect[3] - note.rect[1]);
		return (note.rotation ?? 0) % 180 ? [height, width] : [width, height];
	}
	letters(note: Note): number {
		const height = this.extent(note)[1];
		return note.defaultAppearanceData?.fontSize || (note.multiLine ? 11 : Math.min(12, height * 0.68));
	}
	value(note: Note): Value {
		return this.view.model.fields[note.fieldName!]?.value ?? note.fieldValue ?? (note.checkBox || note.radioButton ? 'Off' : '');
	}
	put(note: Note, value: Value): void {
		const before = this.value(note);
		const comparable = (one: Value) => (Array.isArray(one) ? one.join('\0') : one.replace(/\r\n?/g, '\n'));
		if (comparable(before) === comparable(value) || comparable([before].flat()) === comparable([value].flat())) {
			return;
		}
		this.view.acted = Date.now();
		void (async () => {
			const text = [value].flat().join('\n');
			const [width, height] = this.extent(note);
			return this.view.run({
				t: 'field',
				name: note.fieldName!,
				value,
				...(writable(text) || (await ask<boolean>('holds', { text }))
					? {}
					: {
							look: await textPicture(text, width, height, this.letters(note), {
								align: note.textAlignment ?? 0,
								many: note.multiLine,
							}),
						}),
			});
		})().catch(reportProblem);
	}
	values(sheet: Sheet): void {
		const notesByName = new Map(sheet.notes.map(note => [note.fieldName, note]));
		sheet.over.querySelectorAll<HTMLInputElement | HTMLSelectElement | Picker>('.fill').forEach(field => {
			const note = notesByName.get(field.dataset.name);
			if (!note) {
				return;
			}
			const value = this.value(note);
			field.classList.toggle('fresh', this.view.fresh.fields.includes(field.dataset.name!));
			if ('show' in field) {
				field.show(String(value));
			} else if (field instanceof HTMLSelectElement) {
				const chosen = [value].flat();
				for (const option of field.options) {
					option.selected = chosen.includes(option.value);
				}
			} else if (field.dataset.on !== undefined) {
				field.checked = value === field.dataset.on;
				sheet.over.querySelectorAll<HTMLElement>(`canvas[data-of="${field.dataset.id}"]`).forEach(canvas => {
					canvas.hidden = canvas.dataset.canvasName !== undefined && (canvas.dataset.canvasName === 'checked') !== field.checked;
				});
			} else if (
				document.activeElement !== field ||
				(this.view.model.fields[note.fieldName!]?.value !== undefined && Date.now() - this.view.acted > 1600)
			) {
				const text = String(value).replace(/\r\n?/g, '\n');
				if (field.value !== text) {
					field.value = text;
				}
			}
		});
	}
}
