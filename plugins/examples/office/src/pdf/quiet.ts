// What pdf.js looks for when it loads: it only draws with these, and here it does not draw. Its remarks about that are kept back.
const globals = globalThis as Record<string, unknown>;
globals.DOMMatrix ??= class {};
globals.Path2D ??= class {};
globals.ImageData ??= class {};
const { warn, log } = console;
console.warn = console.log = () => {};
export const loud = (): void => {
	console.warn = warn;
	console.log = log;
};
