// Bundles the plugin into dist/: the extension, one worker per kind of file, and the pages. `--test` bundles the tests only.
import { build } from 'esbuild';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const at = (...p) => join(root, ...p);
const test = process.argv.includes('--test');
const debug = process.argv.includes('--debug');
const phone = process.argv.includes('--phone');
const common = {
	absWorkingDir: root,
	bundle: true,
	minify: !debug,
	legalComments: 'none',
	logLevel: 'warning',
	metafile: true,
	sourcemap: debug ? 'inline' : false,
};
const node = { ...common, platform: 'node', format: 'cjs', target: 'node20' };
if (test) {
	await build({
		...node,
		minify: false,
		entryPoints: [at('test/test.ts')],
		outfile: at('dist-test/test.js'),
		alias: { pako: at('src/picture/inflate.ts'), vscode: at('src/alone/vscode.ts') },
	});
	process.exit(0);
}

const found = (...names) => Object.fromEntries(names.filter(([, f]) => existsSync(at(f))).map(([n, f]) => [n, at(f)]));
const used = new Set(['pdfjs-dist']);
const make = async o => {
	for (const f of Object.keys((await build(o)).metafile.inputs)) {
		const m = /^node_modules\/((?:@[^/]+\/)?[^/]+)/.exec(f);
		if (m) {
			used.add(m[1]);
		}
	}
};
/** What pdf.js's decoders are made of, and where the licence of each lies. */
const DECODERS = {
	'pdf.js.jbig2': ['https://github.com/mozilla/pdf.js.jbig2', 'LICENSE_PDFJS_JBIG2'],
	'pdf.js.openjpeg': ['https://github.com/mozilla/pdf.js.openjpeg', 'LICENSE_PDFJS_OPENJPEG'],
	'pdf.js.qcms': ['https://github.com/mozilla/pdf.js.qcms', 'LICENSE_PDFJS_QCMS'],
	pdfium: ['https://pdfium.googlesource.com/pdfium/', 'LICENSE_JBIG2'],
	openjpeg: ['https://github.com/uclouvain/openjpeg', 'LICENSE_OPENJPEG'],
	qcms: ['https://github.com/FirefoxGraphics/qcms', 'LICENSE_QCMS'],
};
/** What others wrote, with its licence; one that is not free enough stops the build. */
const licenseOf = name => {
	const dir = at('node_modules', name);
	const { version, license, homepage } = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
	const file = readdirSync(dir).find(each => /^(licen[cs]e|copying)(\.\w+)?$/i.test(each));
	if (!/^(MIT|Apache-2\.0|0BSD|BSD-[23]-Clause|ISC)$/.test(license) || !file) {
		throw new Error(`${name} is under ${license}${file ? '' : ', without its text'}`);
	}
	return { version, license, homepage, text: readFileSync(join(dir, file), 'utf8').trim() };
};
const POI =
	'Apache POI\nCopyright 2003-2026 The Apache Software Foundation\nThis product includes software developed at The Apache Software Foundation (https://www.apache.org/).\nThe definitions were packed into another form.';
if (phone) {
	await buildForPhone(at('dist-phone'));
	process.exit(0);
}

rmSync(at('dist'), { recursive: true, force: true });
mkdirSync(at('dist'), { recursive: true });
await make({ ...node, entryPoints: { extension: at('src/extension.ts') }, outdir: at('dist'), external: ['vscode'] });
// a window of its own has no editor: a small stand-in takes the place of `vscode`
await make({
	...node,
	entryPoints: { 'window-host': at('src/alone/host.ts') },
	outdir: at('dist'),
	alias: { vscode: at('src/alone/vscode.ts') },
});
await make({
	...node,
	entryPoints: found(
		['sheet-worker', 'src/worker/sheet.ts'],
		['document-worker', 'src/worker/document.ts'],
		['pdf-worker', 'src/worker/pdf.ts'],
		['slides-worker', 'src/worker/slides.ts'],
		['picture-worker', 'src/worker/picture.ts'],
	),
	outdir: at('dist'),
	define: { 'import.meta.url': '"file:///"' },
	alias: { pako: at('src/picture/inflate.ts') },
});
if (existsSync(at('src/pdf/library.ts'))) {
	await make({
		...node,
		entryPoints: { 'pdf-text': at('src/pdf/library.ts') },
		outdir: at('dist'),
		define: { 'import.meta.url': '"file:///"' },
	});
}
await make({
	...common,
	platform: 'browser',
	format: 'iife',
	target: 'chrome128',
	entryPoints: found(
		['sheet', 'src/view/sheet.ts'],
		['document', 'src/view/document.ts'],
		['slides', 'src/view/slides.ts'],
		['picture', 'src/view/picture.ts'],
		['start', 'src/view/start.ts'],
		['alone', 'src/alone/page.ts'],
	),
	outdir: at('dist/view'),
	loader: { '.css': 'text' },
});
if (existsSync(at('src/view/pdf.ts'))) {
	await make({
		...common,
		platform: 'browser',
		format: 'esm',
		target: 'chrome128',
		entryPoints: { pdf: at('src/view/pdf.ts') },
		outdir: at('dist/view'),
		loader: { '.css': 'text' },
	});
}
const lib = at('node_modules/pdfjs-dist');
for (const n of ['worker', 'renderer']) {
	cpSync(join(lib, `build/pdf.${n}.min.mjs`), at(`dist/pdf/${n}.mjs`));
}
for (const d of ['cmaps', 'standard_fonts', 'wasm', 'iccs']) {
	cpSync(join(lib, d), at('dist/pdf', d), { recursive: true, filter: f => !/quickjs|liberation/i.test(f) });
} // Liberation is under the GPL; the system's own fonts stand in for it

const parts = [...used].sort().map(name => {
	const { version, license, homepage, text } = licenseOf(name);
	return `${name} ${version} (${license})${homepage ? `\n${homepage}` : ''}\n\n${text}`;
});
parts.push(
	`Shapes of presentations, from presetShapeDefinitions.xml of Apache POI (Apache-2.0; the text of this licence is above, under pdfjs-dist)\nhttps://poi.apache.org/\n\n${POI}`,
	`Character maps, fonts, decoders and a colour profile that come with pdfjs-dist\nTheir licences lie beside them in dist/pdf: cmaps (BSD, Adobe), standard_fonts (BSD, PDFium), wasm (OpenJPEG: BSD-2-Clause, JBig2: BSD, QCMS: MIT), iccs (CC0).`,
);
writeFileSync(
	at('dist/THIRD-PARTY-NOTICES.txt'),
	`The Office plugin contains work of others:\n\n${parts.join(`\n\n${'-'.repeat(78)}\n\n`)}\n`,
);

/**
 * `--phone [--first=<file>]`: the pages and the workers for the phone's app, for engines from Chromium 95 and Safari 15 on. What the
 * plugin takes from Node and from `vscode` on a computer is done by src/phone there.
 */
async function buildForPhone(to) {
	const node = name => at(`src/phone/node/${name}.ts`);
	const stand = {
		'node:buffer': node('buffer'),
		'node:crypto': node('crypto'),
		'node:fs': node('files'),
		'node:fs/promises': node('files-promises'),
		'node:os': node('files'),
		'node:path': node('path'),
		'node:v8': node('v8'),
		'node:vm': node('vm'),
		'node:worker_threads': node('threads'),
		'node:zlib': node('zlib'),
		vscode: at('src/phone/vscode.ts'),
		pako: at('src/picture/inflate.ts'),
	};
	const legacy = join(root, 'node_modules/pdfjs-dist/legacy/build');
	rmSync(to, { recursive: true, force: true });
	const all = {
		...common,
		platform: 'browser',
		target: ['chrome95', 'safari15'],
		outdir: to,
		loader: { '.css': 'text' },
		define: { __dirname: '"/"', 'process.platform': '"phone"', 'process.pid': '0' },
		plugins: [
			{
				name: 'phone',
				setup(builder) {
					builder.onResolve({ filter: /^(node:|vscode$|pako$)/ }, ({ path }) => ({ path: stand[path] }));
					builder.onResolve({ filter: /\/(load-library|pdf-engine|put)$/ }, ({ path }) => ({ path: at(`src/phone/${path.split('/').pop()}.ts`) }));
					builder.onResolve({ filter: /^pdfjs-dist$/ }, () => ({ path: join(legacy, 'pdf.mjs') }));
				},
			},
		],
	};
	const kinds = ['sheet', 'document', 'slides', 'pdf', 'picture'];
	/* what the app fills in for its oldest engines comes before everything else, once in each page and thread */
	const first = process.argv.filter(argument => argument.startsWith('--first=')).map(argument => argument.slice('--first='.length));
	const inject = [...first, node('buffer')];
	const named = (name, folder, of) => Object.fromEntries(of.map(kind => [name(kind), at(`${folder}/${kind}.ts`)]));
	await Promise.all([
		make({ ...all, format: 'iife', entryPoints: { 'office-page': at('src/phone/page.ts') }, inject }),
		make({ ...all, format: 'iife', entryPoints: named(kind => `office-${kind}`, 'src/view', kinds.filter(kind => kind !== 'pdf')) }),
		/* pdf.js waits for what it loads at its top level, which only a module can */
		make({ ...all, format: 'esm', entryPoints: { 'office-pdf': at('src/view/pdf.ts') } }),
		make({
			...all,
			format: 'iife',
			entryPoints: { ...named(kind => `office-${kind}-worker`, 'src/worker', kinds), 'office-pdf-worker': at('src/phone/pdf-worker.ts') },
			inject,
			define: { ...all.define, 'import.meta.url': 'self.location.href' },
		}),
	]);
	/* what the app loads beside the scripts; the character maps are in the app already */
	const decoders = join(root, 'node_modules/pdfjs-dist/wasm');
	mkdirSync(join(to, 'wasm'));
	for (const name of ['jbig2.wasm', 'openjpeg.wasm', 'qcms_bg.wasm']) {
		cpSync(join(decoders, name), join(to, 'wasm', name));
	}
	/* each: the name, its version or address, an empty line, the words */
	const apache = readFileSync(at('node_modules/pdfjs-dist/LICENSE'), 'utf8').trim();
	const notices = [...used].sort().map(name => [`${name} ${licenseOf(name).version}`, licenseOf(name).text]);
	notices.push(
		['apache-poi (https://poi.apache.org/)', `${POI}\n\n${apache}`],
...Object.entries(DECODERS).map(([name, [address, license]]) => [`${name} (${address})`, readFileSync(join(decoders, license), 'utf8').trim()]),
	);
	writeFileSync(join(to, 'notices.txt'), notices.map(part => `${part.join('\n\n')}\n`).join(`\n${'-'.repeat(80)}\n\n`));
	/* the words between the app and the page, and which files there is a page for */
	for (const [from, name] of [['src/phone/app.ts', 'app.ts'], ['src/core/kinds.ts', 'kinds.ts']]) {
		cpSync(at(from), join(to, name));
	}
}
