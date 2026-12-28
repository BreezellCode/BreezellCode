import type { Kind } from './kinds';

/*
 * What the phone's app gives a page that shows a file, and what the page gives back. The page is in a
 * frame of the app's own; both sides call each other straight.
 */

/** A file as it lies in its place (a computer's project, a repository, the phone's own). */
export interface PlacedFile {
	readonly bytes: Uint8Array;
	/** The same bytes, the same hash. */ readonly hash: string;
}
/** The files of the place that the shown one lies in, by their paths there (with `/`). */
export interface PhoneFiles {
	/** Tells the place from every other: a file of the same path elsewhere is another file. */ readonly place: string;
	/** As it is there now. Fails with `code: 'ENOENT'` when there is none. */ read(path: string): Promise<PlacedFile>;
	/** `over`: the hash of the bytes that these take the place of; fails with `code: 'changed'` when others are there by now. Without it they go over whatever is there, or make the file. None where files cannot be written. */
	readonly write?: (path: string, bytes: Uint8Array, over?: string) => Promise<{ readonly hash: string }>;
	/** The names of the files in the folder of this one. */ beside(path: string): Promise<readonly string[]>;
}
/** What the page keeps begins with one of these: the unsaved changes of the file that it shows (they are there while there is `/file/unsaved`), or what holds for all files, such as where someone stopped reading. */
export const OF_FILE = '/file';
export const FOR_ALL = '/all';
/** The app's own memory for it. */
export interface PhoneStore {
	get(key: string): Promise<Uint8Array | undefined>;
	set(key: string, bytes: Uint8Array): Promise<void>;
	delete(key: string): Promise<void>;
	/** The keys that begin so, each with when it was written. */ list(start: string): Promise<{ readonly key: string; readonly at: number }[]>;
}
export interface PhoneTheme {
	readonly dark: boolean;
	/** By the names an editor's page knows them (`editor-background`). */ readonly colors: Readonly<Record<string, string>>;
}
export interface PhoneApp {
	readonly path: string;
	readonly files: PhoneFiles;
	readonly store: PhoneStore;
	readonly language: string;
	/** Who is signed in: the name at their comments, until they give another. */ readonly person?: string;
	readonly theme: PhoneTheme;
	/** pdf.js's own files: the address of each, by its folder and name (`cmaps/UniGB-UTF16-H.bcmap`). */ readonly pdfFiles: Readonly<Record<string, string>>;
	/** The address of the script that shows this kind of file. */ page(kind: Kind): string;
	/** A thread: that of a kind of file, or pdf.js's own (`pages`). */ worker(what: Kind | 'pages'): Worker;

	/** Asks for the name of a new file, with one of these endings, and where it goes: its path there. Nothing when it was put away. */
	place(proposed: string, endings: readonly string[]): Promise<string | undefined>;
	/** Shows another file of the same place. */ open(path: string): void;
	/** The number of the answer; nothing when it was put away. */ choose(text: string, answers: readonly string[]): Promise<number | undefined>;
	tell(text: string): void;
	openLink(url: string): void;
	copy(text: string): Promise<void>;
	paste(): Promise<string>;
	/** Files from the phone. */ pick(many: boolean, endings: readonly string[]): Promise<readonly { readonly name: string; readonly bytes: Uint8Array }[]>;
	/** The phone's print dialog, which makes PDFs, too; none where there is none. */
	readonly print?: (job: { readonly title: string; readonly html: string; readonly page?: { readonly width: number; readonly height: number } }) => Promise<void>;
	/** The file, or a part of it, at the message box of the chat; none where there is no chat. */
	readonly refer?: (part?: { readonly label: string; readonly text?: string }) => void;
	/** Whether there are unsaved changes. */ edited(on: boolean): void;
	/** The page takes the whole screen (a show), or gives it back; one that is `wide` is seen larger with the phone on its side. */
	whole(on: boolean, wide?: boolean): void;
}
/** What the app does with an open page. */
export interface PhonePage {
	theme(theme: PhoneTheme): void;
	/** The file may be another one there by now. */ look(): void;
	/** Unsaved changes are where they are found again once this is done. */ keep(): Promise<void>;
	/** Saves; `false` when it was not (why has been said, or the person put a question away). */ save(): Promise<boolean>;
	/** The way back was asked for: `true` when something open in the page (a menu, a panel) took it. */ back(): boolean;
	/** The page goes; its threads end. */ close(): void;
}
/** The page's window has it under the name `openOffice`. */
export type OpenOffice = (app: PhoneApp) => PhonePage;
