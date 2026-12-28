/** Follows the mouse, wherever it goes, until its button is let go or the window loses the keyboard. */
export function followMouse(onMove: (event: MouseEvent) => void, onDone: (event: Event) => void): void {
	const onEnd = (event: Event) => {
		removeEventListener('mousemove', onMove);
		removeEventListener('mouseup', onEnd);
		removeEventListener('blur', onEnd);
		onDone(event);
	};
	addEventListener('mousemove', onMove);
	addEventListener('mouseup', onEnd);
	addEventListener('blur', onEnd);
}
