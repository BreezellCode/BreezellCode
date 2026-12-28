import type { Package } from '../core/zip';

/** The package as another kind of file of the same program: its main part says which, and macros stay behind. */
export function retyped(pkg: Package, type: string): Uint8Array {
	const main = pkg.mainPart();
	const before = pkg.reachable();
	pkg.contentType(main, type);
	pkg.unrelate(main, relation => relation.type === 'vbaProject');
	pkg.removeUnreachable(before);
	return new Uint8Array(pkg.build());
}
