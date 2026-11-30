import type { RouterOutputs } from "@api/trpc/routers/_app";
import type { VerifyPaymentImportInput } from "@api/trpc/schemas/payment-import";

export const IMPORT_CENTER_PATH = "/finance/import";
export const IMPORT_FILE_LIMIT = 2 * 1024 * 1024;
export const IMPORT_FILE_ACCEPT = ".csv,.xlsx";

export type VerifyInput = VerifyPaymentImportInput;
export type Verification = RouterOutputs["finance"]["verifyPaymentImport"];
export type ImportTerm =
	RouterOutputs["finance"]["getImportCenterTerms"]["terms"][number];
export type Category =
	| "Student payments"
	| "Salaries"
	| "Students"
	| "Staff"
	| "Unmapped rows";
export type EntryPoint = "Import" | "Assistant";

export type ImportRow = {
	id: string;
	lineNumber: number;
	category: Category;
	name: string;
	amount: number | null;
	date: string | null;
	recordedDate: string | null;
	type: VerifyInput["rows"][number]["paymentType"] | null;
	payable: boolean;
	feeTerm: string;
	collectionTerm: string;
	bankReference: string | null;
	dependency: string | null;
	classroom: string;
	statusHint: string;
	statusNeedsReview?: boolean;
	source: {
		sheet: string;
		line: number;
		fields: [string, string, number][];
		note: string;
	};
};

export type ImportFile = { name: string; rows: ImportRow[] };
export type ImportDraft = ImportFile & {
	id: string;
	entry: EntryPoint;
	decisions: Record<string, Decision>;
	jobs: Record<string, string[]>;
	/** Rows checked for import, kept so a review can resume later. */
	selection?: string[];
	view?: { category: Category | "All records"; filter: string };
	savedAt?: string;
};

export type Decision = {
	date?: string;
	dateFromRecorded?: boolean;
	counterpartyId?: string;
	streamId?: string;
	itemId?: string | null;
	collectionTermId?: string;
	feeTermId?: string;
	priorPostingReviewed?: boolean;
	allowDuplicate?: boolean;
	skipped?: boolean;
	profileCreated?: string;
};

export type ReviewStatus =
	| "Ready"
	| "Needs decision"
	| "Waiting on another row"
	| "Possible duplicate"
	| "Imported"
	| "Skipped"
	| "Importing";
export const payableLabel = (row: ImportRow) =>
	row.payable ? "Salary payable" : "Salary paid";

export function termLabel(term: ImportTerm) {
	return [term.session, term.title].filter(Boolean).join(" · ");
}

function termKey(text: string) {
	return text
		.normalize("NFKC")
		.trim()
		.toLowerCase()
		.replace(/[·•]/g, " ")
		.replace(/\s+/g, " ");
}

export function resolveTerm(
	value: string,
	terms: ImportTerm[],
	fallback: string | null,
) {
	const key = termKey(value);
	if (!key || key === "current term") return fallback;
	if (key === "previous term" || key === "last term") {
		const started = terms.filter((term) => !term.draft);
		const index = started.findIndex((term) => term.id === fallback);
		return index < 0 ? null : (started[index + 1]?.id ?? null);
	}
	const matches = terms.filter(
		(term) =>
			term.id === value ||
			termKey(termLabel(term)) === key ||
			termKey(term.title) === key,
	);
	return matches.length === 1 ? (matches[0]?.id ?? null) : null;
}

export function getPaymentGroups(
	draft: ImportDraft,
	terms: ImportTerm[],
	current: string | null,
) {
	const groups = new Map<string, VerifyInput>();
	const scopes = new Map<
		string,
		{ collection: string | null; fee: string | null; problem?: string }
	>();
	const referenceCounts = new Map<string, number>();
	for (const row of draft.rows) {
		if (row.bankReference && !draft.decisions[row.id]?.skipped)
			referenceCounts.set(
				row.bankReference,
				(referenceCounts.get(row.bankReference) ?? 0) + 1,
			);
	}
	for (const row of draft.rows) {
		if (row.category !== "Student payments" && row.category !== "Salaries")
			continue;
		const decision = draft.decisions[row.id];
		const collection =
			decision?.collectionTermId ??
			resolveTerm(row.collectionTerm, terms, current);
		const fee =
			row.category === "Student payments"
				? (decision?.feeTermId ?? resolveTerm(row.feeTerm, terms, collection))
				: collection;
		const dependency = row.dependency
			? draft.rows.find((candidate) => candidate.id === row.dependency)
			: null;
		const problem =
			row.dependency &&
			(!dependency || !draft.decisions[dependency.id]?.profileCreated)
				? "Import the linked profile before this payment."
				: !row.type || !row.name || row.amount === null || row.statusNeedsReview
					? "Confirm the mapped fields and payment status."
					: !collection || !fee
						? "Confirm the collection and fee terms."
						: terms.find((term) => term.id === collection)?.draft
							? "The collection term is a draft. Choose an open term."
							: undefined;
		scopes.set(row.id, { collection, fee, problem });
		if (
			problem ||
			!collection ||
			!fee ||
			!row.type ||
			row.amount === null ||
			decision?.skipped
		)
			continue;
		const mode = row.category === "Salaries" ? "STAFF" : "STUDENT";
		const key = JSON.stringify([mode, collection, fee]);
		const group = groups.get(key) ?? {
			mode,
			termId: collection,
			feeTermId: fee,
			reviewLedger: true,
			rows: [],
		};
		group.rows.push({
			lineNumber: row.lineNumber,
			paymentDate: decision?.date ?? row.date,
			counterpartyName: row.name,
			counterpartyId:
				decision?.counterpartyId ??
				(dependency
					? draft.decisions[dependency.id]?.profileCreated
					: undefined),
			paymentType: row.type,
			amount: row.amount,
			paymentStatus: row.payable ? "UNPAID" : "PAID",
			recordedDate: row.recordedDate,
			bankReference: row.bankReference,
			streamId: decision?.streamId,
			itemId: decision?.itemId,
			allowDuplicate: decision?.allowDuplicate,
			sourceNote: [
				row.source.note,
				`${draft.name} · ${row.source.sheet} row ${row.source.line}.`,
				decision?.dateFromRecorded
					? "Transaction date explicitly confirmed from the recorded date."
					: "",
			]
				.filter(Boolean)
				.join(" "),
		});
		groups.set(key, group);
	}
	return { groups, scopes, referenceCounts };
}

const compoundPrefixes = new Set([
	"عبد",
	"أبو",
	"ابو",
	"أم",
	"ام",
	"أمة",
	"امة",
]);
const compoundSuffixes = new Set(["الله", "الدين", "الرحمن"]);

/**
 * Splits a source name into a given name and surname, keeping Arabic
 * compound names such as "عبد السلام" or "صلاح الدين" together.
 */
export function splitStudentName(full: string) {
	const tokens = full.normalize("NFKC").trim().split(/\s+/).filter(Boolean);
	const groups: string[] = [];
	for (let index = 0; index < tokens.length; index++) {
		let group = tokens[index] as string;
		if (compoundPrefixes.has(group) && index + 1 < tokens.length)
			group = `${group} ${tokens[++index]}`;
		const next = tokens[index + 1];
		if (next && compoundSuffixes.has(next) && !group.includes(" ")) {
			group = `${group} ${next}`;
			index++;
		}
		groups.push(group);
	}
	return { name: groups[0] ?? "", surname: groups.slice(1).join(" ") };
}

export const personKey = (name: string) =>
	name.normalize("NFKC").trim().replace(/\s+/g, " ");

/** Default account per payment type, named to match the verifier's suggestions. */
export const accountDefaults = {
	SCHOOL_FEE: {
		name: "Tuition Fee",
		accountType: "CREDIT",
		label: "school fee",
	},
	ENTRANCE_FORM: {
		name: "Admission Form",
		accountType: "CREDIT",
		label: "admission form",
	},
	BOOK: { name: "Books", accountType: "CREDIT", label: "book" },
	UNIFORM: { name: "Uniform", accountType: "CREDIT", label: "uniform" },
	WAGE: { name: "Salaries & Wages", accountType: "DEBIT", label: "salary" },
} as const;

const titlePattern =
	/^(أ\.|ا\.|الأستاذة?|الاستاذة?|أستاذة?|استاذة?|الشيخ|شيخ|Mr\.?|Mrs\.?|Ms\.?|Mallam|Malam|Ustaz|Ustadh|Alhaji|Sheikh)\s+/i;

/** Splits a leading title such as "أ." from a staff name. */
export function splitStaffTitle(full: string) {
	const trimmed = full.normalize("NFKC").trim();
	const match = trimmed.match(titlePattern);
	return match
		? { title: match[1] ?? "", name: trimmed.slice(match[0].length).trim() }
		: { title: "", name: trimmed };
}

/** Builds the per-student rows that replace one shared receipt. */
export function splitImportRow(
	draft: ImportDraft,
	row: ImportRow,
	parts: Array<{ name: string; amount: number }>,
	type: NonNullable<ImportRow["type"]>,
): ImportDraft {
	const lastLine = Math.max(...draft.rows.map((other) => other.lineNumber));
	const created: ImportRow[] = parts.map((part, index) => ({
		...row,
		id: `${row.id}/${index + 1}`,
		lineNumber: lastLine + index + 1,
		category: "Student payments",
		name: part.name.trim(),
		amount: part.amount,
		type,
		payable: false,
		statusNeedsReview: false,
		dependency: null,
		// Parts of one receipt are not duplicates of each other.
		bankReference: null,
		source: {
			...row.source,
			note: [
				row.source.note,
				`Part ${index + 1} of ${parts.length} of ${row.id}.`,
			]
				.filter(Boolean)
				.join(" "),
		},
	}));
	const at = draft.rows.findIndex((other) => other.id === row.id);
	return {
		...draft,
		rows: [
			...draft.rows.slice(0, at + 1),
			...created,
			...draft.rows.slice(at + 1),
		],
		decisions: {
			...draft.decisions,
			[row.id]: { ...draft.decisions[row.id], skipped: true },
		},
	};
}

type Totals = { file: number; ready: number; imported: number; open: number };

/** Sums the draft's money by collection term and kind, so a reviewer can
 * check the ledger against the source record before and after importing. */
export function reconcile(
	draft: ImportDraft,
	termOf: (row: ImportRow) => string | null,
	statusOf: (row: ImportRow) => ReviewStatus,
) {
	const totals = new Map<string, Totals>();
	for (const row of draft.rows) {
		if (row.amount === null || draft.decisions[row.id]?.skipped) continue;
		const kind =
			row.category === "Salaries"
				? "Wages"
				: row.category === "Student payments"
					? "Payments"
					: "Unassigned";
		const key = JSON.stringify([termOf(row) ?? "", kind]);
		const entry = totals.get(key) ?? {
			file: 0,
			ready: 0,
			imported: 0,
			open: 0,
		};
		const status = statusOf(row);
		entry.file += row.amount;
		if (status === "Imported") entry.imported += row.amount;
		else if (status === "Ready") entry.ready += row.amount;
		else entry.open += row.amount;
		totals.set(key, entry);
	}
	return [...totals]
		.map(([key, value]) => {
			const [term, kind] = JSON.parse(key) as [string, string];
			return { term, kind, ...value };
		})
		.sort(
			(left, right) =>
				left.term.localeCompare(right.term) ||
				left.kind.localeCompare(right.kind),
		);
}
