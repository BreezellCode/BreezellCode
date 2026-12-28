import type { State } from '../picture/edits';
import type { Details } from '../picture/exif';
import { exposureText } from '../picture/plan';
import { call, el, reportProblem, t } from './kit';
import type { Shown } from './picture-draw';

export const sizeText = (size: number): string =>
	size >= 1e6 ? `${(size / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(size / 1000))} KB`;

/** What is known about a picture. The edits and what the file says are there for the one that the host has open. */
export function aboutPanel(shown: Shown, edited: State | undefined, known: Details, language: string | undefined): HTMLElement {
	const details = edited && !edited.bare ? known : {};
	const facts = shown.facts;
	const rows: [string, string | undefined | HTMLElement][] = [
		[t('picture.fileName'), shown.name],
		[t('picture.kind'), facts.type?.toUpperCase()],
		[
			t('picture.sizeOf'),
			shown.source &&
				((width, height) => `${width} × ${height} (${((width * height) / 1e6).toFixed(1)} MP)`)(
					edited ? edited.w : shown.source.w,
					edited ? edited.h : shown.source.h,
				),
		],
		[t('picture.weight'), sizeText(shown.bytes)],
		[
			t('picture.date'),
			details.date && !Number.isNaN(Date.parse(details.date))
				? new Intl.DateTimeFormat(language, { dateStyle: 'medium', timeStyle: 'short' }).format(Date.parse(details.date))
				: details.date,
		],
		[t('picture.camera'), details.camera],
		[t('picture.lens'), details.lens],
		[
			t('picture.exposure'),
			[
				details.time && exposureText(details.time),
				details.f && `f/${+details.f.toFixed(1)}`,
				details.iso && `ISO ${details.iso}`,
				details.focal && `${+details.focal.toFixed(1)} mm`,
			]
				.filter(Boolean)
				.join(' · '),
		],
		[t('picture.titleOf'), details.title],
		[t('picture.author'), details.by],
		[
			t('picture.place'),
			details.lat === undefined
				? undefined
				: el(
						'button',
						{
							class: 'link',
							title: t('picture.map'),
							onclick: () =>
								void call(
									'open',
									`https://www.openstreetmap.org/?mlat=${details.lat!.toFixed(6)}&mlon=${details.lon!.toFixed(6)}#map=15/${details.lat!.toFixed(6)}/${details.lon!.toFixed(6)}`,
								).catch(reportProblem),
						},
						`${details.lat.toFixed(5)}, ${details.lon!.toFixed(5)}`,
					),
		],
	];
	return el(
		'aside',
		{ class: 'info' },
		el('dl', {}, ...rows.filter(([, value]) => value).flatMap(([label, value]) => [el('dt', {}, label), el('dd', {}, value)])),
	);
}
