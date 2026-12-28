import type { Item } from '../slides/deck';
import { ask, el, t } from './kit';

const KINDS: Record<string, string> = {
	mp4: 'video/mp4',
	m4v: 'video/mp4',
	mov: 'video/mp4',
	webm: 'video/webm',
	ogv: 'video/ogg',
	mp3: 'audio/mpeg',
	m4a: 'audio/mp4',
	wav: 'audio/wav',
	ogg: 'audio/ogg',
	aac: 'audio/aac',
	flac: 'audio/flac',
};
/** Films and sounds of the slides. One is read from the file when it is first played, and let go with its slide. */
export class Films {
	private readonly own = new Map<HTMLElement, { m: HTMLMediaElement; url?: string }>();
	private async open(element: HTMLElement, item: Item): Promise<HTMLMediaElement | undefined> {
		const known = this.own.get(element);
		if (known) {
			return known.m;
		}
		const { mv: movie } = item;
		if (!movie?.p && !movie?.u) {
			this.say(element);
			return undefined;
		}
		const media = el(movie.sound ? 'audio' : 'video', { class: 'film', controls: !movie.sound, playsInline: true });
		const film: { m: HTMLMediaElement; url?: string } = { m: media };
		this.own.set(element, film);
		if (movie.p) {
			const kind = KINDS[/\.(\w+)$/.exec(movie.p)?.[1].toLowerCase() ?? ''];
			const bytes = kind ? await ask<Uint8Array | undefined>('film', { part: movie.p }) : undefined;
			if (!bytes || this.own.get(element) !== film) {
				this.say(element);
				return undefined;
			}
			film.url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: kind }));
			media.src = film.url;
		} else {
			media.src = movie.u!;
		}
		media.addEventListener('error', () => {
			media.remove();
			this.say(element);
		});
		media.hidden = true;
		element.append(media);
		return media;
	}
	private say(element: HTMLElement): void {
		this.own.delete(element);
		if (!element.querySelector('.unplayed')) {
			element.append(el('div', { class: 'unplayed', role: 'status' }, t('slides.noFilm')));
		}
	}
	async act(element: HTMLElement, item: Item, what: 'play' | 'pause' | 'stop'): Promise<void> {
		const media = await this.open(element, item);
		if (!media) {
			return;
		}
		if (what === 'play' || (what === 'pause' && media.paused)) {
			media.hidden = media instanceof HTMLAudioElement;
			await media.play().catch(() => {});
		} else {
			media.pause();
			if (what === 'stop') {
				media.currentTime = 0;
			}
		}
	}
	quiet(under: HTMLElement): void {
		for (const [element, film] of this.own) {
			if (under.contains(element)) {
				film.m.pause();
				film.m.remove();
				if (film.url) {
					URL.revokeObjectURL(film.url);
				}
				this.own.delete(element);
			}
		}
	}
}
