export const clamp = (value: number, least: number, most: number) => Math.max(least, Math.min(most, value));
/** The end of a line that turns in steps of 45 degrees. */
export const snapLine = (startX: number, startY: number, x: number, y: number): [number, number] => {
	const length = Math.hypot(x - startX, y - startY);
	const angle = (Math.round(Math.atan2(y - startY, x - startX) / (Math.PI / 4)) * Math.PI) / 4;
	return [startX + length * Math.cos(angle), startY + length * Math.sin(angle)];
};
