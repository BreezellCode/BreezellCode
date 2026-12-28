/** Files on a phone are the app's: nothing is written by a path of the system. */
export async function putFile(): Promise<void> {
	throw new Error('There is no disk here');
}
