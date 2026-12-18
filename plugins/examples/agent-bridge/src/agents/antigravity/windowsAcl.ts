// icacls /save writes a filename and a DACL in SDDL. Accept exactly one full-control
// grant, protected on the root and optionally inherited on its two subdirectories.
const explicit = /^D:P(?:AI)?\(A;OICI;FA;;;([^)]+)\)$/;
const inherited = /^D:AI\(A;OICIID;FA;;;([^)]+)\)$/;

export function windowsAclForUser(csv: string, resolveAlias: (alias: string) => string) {
	// whoami /user /fo csv /nh: the account name itself can contain a SID.
	const sid = /^"[^"\r\n]+","(S-1-\d+(?:-\d+)+)"(?:\r?\n)?$/.exec(csv)?.[1];
	if (!sid) return undefined;

	// Cache only a successful match for this identity. Never infer LA from a RID of 500.
	let verifiedAlias: string | undefined;
	return {
		sid,
		accepts(report: string, folder: string, allowInherited: boolean): boolean {
			const rows = report.replace(/^\uFEFF/, '').replace(/\r?\n$/, '').split(/\r?\n/);
			if (rows.length !== 2 || rows[0] !== folder) return false;
			const ace = explicit.exec(rows[1]) ?? (allowInherited ? inherited.exec(rows[1]) : null);
			if (!ace) return false;
			const trustee = ace[1];
			if (trustee === sid || trustee === verifiedAlias) return true;
			if (!/^[A-Z]{2}$/.test(trustee) || resolveAlias(trustee) !== sid) return false;
			verifiedAlias = trustee;
			return true;
		},
	};
}
