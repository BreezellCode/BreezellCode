declare module 'utif2' {
	const UTIF: {
		decode: {
			(b: ArrayBuffer, how?: { parseMN: boolean }): object[];
			_decodeLZW(b: Uint8Array, from: number, n: number, out: Uint8Array, at: number): void;
		};
		decodeImage(b: ArrayBuffer, page: object, all: object[]): void;
		toRGBA8(page: object): Uint8Array;
	};
	export default UTIF;
}
