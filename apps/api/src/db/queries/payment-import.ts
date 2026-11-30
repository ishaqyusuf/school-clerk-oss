import { createHash } from "node:crypto";
import { requireVerifiedSchoolModules } from "../../lib/module-access";
import type { TRPCContext } from "@api/trpc/init";
import type {
	PaymentImportSourceRow,
	StartPaymentImportJobInput,
	VerifyPaymentImportInput,
} from "@api/trpc/schemas/payment-import";
import {
	applicableStudentAudiences,
	applicableStudentGenderAudiences,
	Prisma,
	recordActivitySafely,
} from "@school-clerk/db";
import {
	type StudentNameFormat,
	formatStudentName,
} from "@school-clerk/utils/student-name";
import { processFinancePaymentImportJobTaskId } from "@school-clerk/utils/task-contracts";
import { tasks } from "@trigger.dev/sdk";
import { TRPCError } from "@trpc/server";
import {
	assertTermLedgerWritable,
	requireFinanceWriteAccess,
	reverseFinancePaymentInTransaction,
} from "./finance";

const PAYMENT_TYPE_TITLES = {
	SCHOOL_FEE: "School Fee",
	ENTRANCE_FORM: "Entrance Form",
	BOOK: "Book",
	UNIFORM: "Uniform",
	WAGE: "Staff Wage",
} as const;

const STREAM_KEYWORDS: Record<
	keyof typeof PAYMENT_TYPE_TITLES,
	readonly string[]
> = {
	SCHOOL_FEE: ["tuition", "school fee", "madrasah", "رسوم"],
	ENTRANCE_FORM: ["entrance", "admission", "form", "registration", "قبول"],
	BOOK: ["book", "books", "كتاب", "كتب"],
	UNIFORM: ["uniform", "school wear", "زي"],
	WAGE: ["salary", "wage", "payroll", "teacher"],
};

type PaymentImportCandidate = {
	id: string;
	name: string;
	detail: string | null;
	score: number;
	/** Class in the current workspace term, or null when not enrolled there. */
	currentClass: string | null;
	currentClassroomDepartmentId: string | null;
	studentTermFormId: string | null;
	classroomDepartmentId: string | null;
	studentGender: "Male" | "Female" | null;
	admissionType: "UNCLASSIFIED" | "NEW_ADMISSION" | "RETURNING" | null;
};

type PaymentImportItem = {
	id: string;
	name: string;
	type: "TUITION_FEE" | "BOOK" | "SERVICE" | "SALARY" | "OTHER";
	streamId: string;
	amount: number;
	collectable: boolean;
	studentAudience:
		| "ALL_STUDENTS"
		| "NEW_ADMISSIONS_ONLY"
		| "RETURNING_STUDENTS_ONLY";
	studentGenderAudience: "ALL_GENDERS" | "MALE_ONLY" | "FEMALE_ONLY";
	applicableClassroomDepartmentIds: string[];
};

type PersistedPaymentImportRow = PaymentImportSourceRow & {
	counterpartyId: string | null;
	streamId: string | null;
	studentTermFormId?: string | null;
	feeTermId?: string;
	feeSessionId?: string;
	reviewLedger?: boolean;
	createdCharge?: boolean;
};

type PaymentImportDb = TRPCContext["db"];
type PaymentImportJobRecord = Prisma.FinancePaymentImportJobGetPayload<object>;
type PaymentImportJobRowRecord =
	Prisma.FinancePaymentImportJobRowGetPayload<object>;

function toNumber(value: unknown) {
	return value == null ? 0 : Number(value);
}

function normalizeArabic(value: string) {
	const replacements: Record<string, string> = {
		أ: "ا",
		إ: "ا",
		آ: "ا",
		ٱ: "ا",
		ى: "ي",
		ئ: "ي",
		ؤ: "و",
		ة: "ه",
	};

	return value
		.normalize("NFKC")
		.replace(/[\u064B-\u065F\u0670]/g, "")
		.replace(/[أإآٱىئؤة]/g, (character) => replacements[character] ?? character)
		.replace(/[،,.;:()[\]{}'"`~!@#$%^&*_=+?/\\|-]/g, " ")
		.replace(/\s+/g, " ")
		.trim()
		.toLowerCase();
}

// Titles that precede names in school records, e.g. "أ. محمد" or "Mallam Musa".
const nameTitles = new Set([
	"ا",
	"استاذ",
	"الاستاذ",
	"استاذه",
	"الاستاذه",
	"شيخ",
	"الشيخ",
	"مالم",
	"الحاج",
	"الحاجه",
	"mr",
	"mrs",
	"ms",
	"miss",
	"dr",
	"ustaz",
	"ustadh",
	"ustaza",
	"mallam",
	"malam",
	"alhaji",
	"alhaja",
	"hajia",
	"sheikh",
]);

/** Normalized name without leading titles, keeping at least one token. */
function withoutTitles(value: string) {
	const tokens = normalizeArabic(value).split(" ").filter(Boolean);
	while (tokens.length > 1 && nameTitles.has(tokens[0] as string))
		tokens.shift();
	return tokens.join(" ");
}

const arabicConsonants: Record<string, string> = {
	ب: "b",
	ت: "t",
	ث: "s",
	ج: "j",
	ح: "h",
	خ: "k",
	د: "d",
	ذ: "z",
	ر: "r",
	ز: "z",
	س: "s",
	ش: "s",
	ص: "s",
	ض: "d",
	ط: "t",
	ظ: "z",
	غ: "g",
	ف: "f",
	ق: "k",
	ك: "k",
	ل: "l",
	م: "m",
	ن: "n",
	ه: "h",
};

/**
 * Consonant outline of a name token, comparable across Arabic and Latin
 * spellings: "مبارك" and "Mubarak" both become "mbrk".
 */
export function consonantOutline(token: string) {
	const latin = /[a-z]/.test(token)
		? token
				.replace(/sh|th/g, "s")
				.replace(/kh/g, "k")
				.replace(/gh/g, "g")
				.replace(/dh/g, "z")
				.replace(/ph/g, "f")
				.replace(/[qc]/g, "k")
				.replace(/x/g, "ks")
				.replace(/v/g, "f")
				.replace(/p/g, "b")
				.replace(/[aeiouyw'\-]/g, "")
		: [...token].map((character) => arabicConsonants[character] ?? "").join("");
	return latin.replace(/(.)\1+/g, "$1");
}

function normalizedSortedTokens(value: string) {
	return normalizeArabic(value).split(" ").filter(Boolean).sort().join(" ");
}

function levenshteinDistance(left: string, right: string) {
	if (!left) return right.length;
	if (!right) return left.length;

	const previous = Array.from(
		{ length: right.length + 1 },
		(_, index) => index,
	);

	for (let leftIndex = 1; leftIndex <= left.length; leftIndex += 1) {
		const current = [leftIndex];
		for (let rightIndex = 1; rightIndex <= right.length; rightIndex += 1) {
			current[rightIndex] = Math.min(
				(current[rightIndex - 1] ?? 0) + 1,
				(previous[rightIndex] ?? 0) + 1,
				(previous[rightIndex - 1] ?? 0) +
					(left[leftIndex - 1] === right[rightIndex - 1] ? 0 : 1),
			);
		}
		previous.splice(0, previous.length, ...current);
	}

	return previous[right.length] ?? Math.max(left.length, right.length);
}

/** "Class department", without repeating a department named like its class. */
function classLabel(...parts: Array<string | null | undefined>) {
	const unique = [
		...new Set(parts.map((part) => part?.trim()).filter(Boolean)),
	] as string[];
	return unique.join(" ") || null;
}

export function candidateScore(source: string, candidate: string) {
	const score = spellingScore(withoutTitles(source), withoutTitles(candidate));
	if (score >= 70) return score;
	// Different scripts: suggest (never auto-match) when the outlines agree.
	const sourceTokens = withoutTitles(source).split(" ");
	const candidateTokens = withoutTitles(candidate).split(" ");
	const isLatin = (tokens: string[]) =>
		tokens.some((token) => /[a-z]/.test(token));
	if (isLatin(sourceTokens) === isLatin(candidateTokens)) return score;
	const outlines = (tokens: string[]) =>
		tokens.map(consonantOutline).filter((outline) => outline.length >= 3);
	const [sourceFirst, ...sourceRest] = outlines(sourceTokens);
	const candidateOutlines = outlines(candidateTokens);
	if (sourceFirst && sourceFirst === candidateOutlines[0]) return 78;
	if (
		[sourceFirst, ...sourceRest].some(
			(outline) => outline && candidateOutlines.includes(outline),
		)
	)
		return Math.max(score, 72);
	return score;
}

function spellingScore(source: string, candidate: string) {
	const normalizedSource = normalizeArabic(source);
	const normalizedCandidate = normalizeArabic(candidate);
	if (!normalizedSource || !normalizedCandidate) return 0;
	if (normalizedSource === normalizedCandidate) return 100;
	if (
		normalizedSortedTokens(normalizedSource) ===
		normalizedSortedTokens(normalizedCandidate)
	) {
		return 100;
	}
	if (
		normalizedSource.includes(normalizedCandidate) ||
		normalizedCandidate.includes(normalizedSource)
	) {
		return 88;
	}

	const distance = levenshteinDistance(normalizedSource, normalizedCandidate);
	return Math.max(
		0,
		Math.round(
			(1 -
				distance /
					Math.max(normalizedSource.length, normalizedCandidate.length)) *
				100,
		),
	);
}

function rankCandidates(
	sourceName: string,
	candidates: Omit<PaymentImportCandidate, "score">[],
) {
	return candidates
		.map((candidate) => ({
			...candidate,
			score: candidateScore(sourceName, candidate.name),
		}))
		.filter((candidate) => candidate.score >= 55)
		.sort(
			(left, right) =>
				right.score - left.score ||
				Number(Boolean(right.studentTermFormId)) -
					Number(Boolean(left.studentTermFormId)) ||
				left.name.localeCompare(right.name),
		)
		.slice(0, 5);
}

function fingerprintRow(
	mode: string,
	termId: string,
	row: PaymentImportSourceRow,
	feeTermId?: string,
) {
	return createHash("sha256")
		.update(
			[
				mode,
				termId,
				row.paymentDate ?? "",
				normalizeArabic(row.counterpartyName),
				row.paymentType,
				row.amount.toFixed(2),
				row.sourceNote?.trim() ?? "",
				...(feeTermId && feeTermId !== termId ? [feeTermId] : []),
				...(row.paymentStatus === "UNPAID"
					? ["UNPAID", row.recordedDate ?? ""]
					: []),
			].join("|"),
		)
		.digest("hex");
}

function importReference(rowId: string) {
	return `payment-import:${rowId}`;
}

function paymentDate(value: string) {
	return new Date(`${value}T12:00:00.000Z`);
}

function assertModePaymentType(
	mode: VerifyPaymentImportInput["mode"],
	row: PaymentImportSourceRow,
) {
	if (
		mode === "STUDENT" &&
		(row.paymentType === "WAGE" || row.paymentStatus === "UNPAID")
	) {
		throw new TRPCError({
			code: "BAD_REQUEST",
			message: `Row ${row.lineNumber}: only paid student transactions are supported.`,
		});
	}
	if (mode === "STAFF" && row.paymentType !== "WAGE") {
		throw new TRPCError({
			code: "BAD_REQUEST",
			message: `Row ${row.lineNumber}: staff imports only support WAGE.`,
		});
	}
}

async function resolveImportTerm(ctx: TRPCContext, termId: string) {
	const schoolProfileId = ctx.profile.schoolId;
	if (!schoolProfileId) {
		throw new TRPCError({
			code: "BAD_REQUEST",
			message: "A school workspace is required.",
		});
	}

	const term = await ctx.db.sessionTerm.findFirst({
		where: {
			id: termId,
			schoolId: schoolProfileId,
			deletedAt: null,
		},
		select: {
			id: true,
			title: true,
			lifecycleStatus: true,
			sessionId: true,
			session: { select: { id: true, title: true } },
		},
	});

	if (!term?.session) {
		throw new TRPCError({
			code: "NOT_FOUND",
			message: "The selected term was not found in this school.",
		});
	}

	return { schoolProfileId, term, session: term.session };
}

export async function getImportCenterTerms(ctx: TRPCContext) {
	requireFinanceWriteAccess(ctx);
	if (!ctx.profile.schoolId) throw new TRPCError({ code: "FORBIDDEN" });
	const terms = await ctx.db.sessionTerm.findMany({
		where: {
			schoolId: ctx.profile.schoolId,
			deletedAt: null,
			session: { deletedAt: null },
		},
		select: {
			id: true,
			title: true,
			startDate: true,
			lifecycleStatus: true,
			sessionId: true,
			session: { select: { title: true } },
		},
		orderBy: [
			{ startDate: { sort: "desc", nulls: "last" } },
			{ createdAt: "desc" },
		],
		take: 150,
	});
	return {
		currentTermId: ctx.profile.termId ?? null,
		terms: terms.map((term) => ({
			id: term.id,
			title: term.title,
			session: term.session?.title ?? "",
			sessionId: term.sessionId,
			draft: term.lifecycleStatus === "DRAFT",
		})),
	};
}

function paymentKey(person: string, date: string, amount: number) {
	return JSON.stringify([person, date, amount.toFixed(2)]);
}

function suggestStream(
	streams: Array<{
		id: string;
		name: string;
		accountType: "CREDIT" | "DEBIT";
	}>,
	paymentType: keyof typeof PAYMENT_TYPE_TITLES,
) {
	const expectedAccountType = paymentType === "WAGE" ? "DEBIT" : "CREDIT";
	const eligible = streams.filter(
		(stream) => stream.accountType === expectedAccountType,
	);
	const keywords = STREAM_KEYWORDS[paymentType];
	return (
		eligible.find((stream) => {
			const normalized = normalizeArabic(stream.name);
			return keywords.some((keyword) =>
				normalized.includes(normalizeArabic(keyword)),
			);
		}) ?? null
	);
}

function suggestItem(
	items: PaymentImportItem[],
	paymentType: keyof typeof PAYMENT_TYPE_TITLES,
	streamId: string | null,
) {
	if (!streamId) return null;
	const expectedType = {
		SCHOOL_FEE: "TUITION_FEE",
		ENTRANCE_FORM: "OTHER",
		BOOK: "BOOK",
		UNIFORM: "OTHER",
		WAGE: "SALARY",
	} as const;
	const eligible = items.filter(
		(item) =>
			item.streamId === streamId && item.type === expectedType[paymentType],
	);
	const keywords = STREAM_KEYWORDS[paymentType];
	return (
		eligible.find((item) => {
			const normalized = normalizeArabic(item.name);
			return keywords.some((keyword) =>
				normalized.includes(normalizeArabic(keyword)),
			);
		}) ?? (eligible.length === 1 ? eligible[0] : null)
	);
}

export async function verifyPaymentImport(
	ctx: TRPCContext,
	input: VerifyPaymentImportInput,
) {
	requireFinanceWriteAccess(ctx);
	const { schoolProfileId, term, session } = await resolveImportTerm(
		ctx,
		input.termId,
	);
	const crossTerm = Boolean(
		input.feeTermId && input.feeTermId !== input.termId,
	);
	if (crossTerm && input.mode !== "STUDENT")
		throw new TRPCError({
			code: "BAD_REQUEST",
			message: "Only student fees can use a separate fee term.",
		});
	const feeScope =
		crossTerm && input.feeTermId
			? await resolveImportTerm(ctx, input.feeTermId)
			: { term, session };
	const reviewLedger = Boolean(
		input.reviewLedger ||
			crossTerm ||
			input.rows.some(
				(row) => row.bankReference || row.paymentStatus === "UNPAID",
			),
	);
	for (const row of input.rows) assertModePaymentType(input.mode, row);

	const [streams, rawItems] = await Promise.all([
		ctx.db.financeStream.findMany({
			where: { schoolProfileId, deletedAt: null },
			select: { id: true, name: true, accountType: true },
			orderBy: [{ accountType: "asc" }, { name: "asc" }],
		}),
		ctx.db.financeItem.findMany({
			where: {
				schoolProfileId,
				isActive: true,
				deletedAt: null,
				OR: [
					{ schoolSessionId: null, sessionTermId: null },
					{ schoolSessionId: feeScope.session.id, sessionTermId: null },
					{ sessionTermId: feeScope.term.id },
				],
			},
			select: {
				id: true,
				name: true,
				type: true,
				streamId: true,
				amount: true,
				collectable: true,
				studentAudience: true,
				studentGenderAudience: true,
				applicableClasses: {
					where: { deletedAt: null },
					select: { classRoomDepartmentId: true },
				},
			},
			orderBy: { name: "asc" },
		}),
	]);
	const items: PaymentImportItem[] = rawItems.map((item) => ({
		id: item.id,
		name: item.name,
		type: item.type,
		streamId: item.streamId,
		amount: toNumber(item.amount),
		collectable: item.collectable,
		studentAudience: item.studentAudience,
		studentGenderAudience: item.studentGenderAudience,
		applicableClassroomDepartmentIds: item.applicableClasses.map(
			(applicability) => applicability.classRoomDepartmentId,
		),
	}));

	const counterparties: Omit<PaymentImportCandidate, "score">[] =
		input.mode === "STUDENT"
			? (
					await ctx.db.students.findMany({
						where: { schoolProfileId, deletedAt: null },
						select: {
							id: true,
							name: true,
							surname: true,
							otherName: true,
							gender: true,
							// The fee term decides whether a payment can post; the current
							// term shows reviewers where the student is today.
							termForms: {
								where: {
									schoolProfileId,
									sessionTermId: {
										in: [
											...new Set([
												feeScope.term.id,
												...(ctx.profile.termId ? [ctx.profile.termId] : []),
											]),
										],
									},
									deletedAt: null,
								},
								take: 2,
								select: {
									id: true,
									sessionTermId: true,
									schoolSessionId: true,
									admissionType: true,
									classroomDepartmentId: true,
									classroomDepartment: {
										select: {
											departmentName: true,
											classRoom: { select: { name: true } },
										},
									},
								},
							},
						},
						orderBy: [{ surname: "asc" }, { name: "asc" }],
					})
				).map((student) => {
					const termForm =
						student.termForms.find(
							(form) =>
								form.sessionTermId === feeScope.term.id &&
								form.schoolSessionId === feeScope.session.id,
						) ?? null;
					const currentForm = ctx.profile.termId
						? student.termForms.find(
								(form) => form.sessionTermId === ctx.profile.termId,
							)
						: undefined;
					return {
						id: student.id,
						name: formatStudentName(
							student,
							ctx.profile.studentNameFormat as StudentNameFormat,
						),
						detail: termForm?.classroomDepartment
							? (classLabel(
									termForm.classroomDepartment.classRoom?.name,
									termForm.classroomDepartment.departmentName,
								) ?? "")
							: "No term sheet in selected term",
						currentClass: currentForm?.classroomDepartment
							? (classLabel(
									currentForm.classroomDepartment.classRoom?.name,
									currentForm.classroomDepartment.departmentName,
								) ?? "")
							: null,
						currentClassroomDepartmentId:
							currentForm?.classroomDepartmentId ?? null,
						studentTermFormId: termForm?.id ?? null,
						classroomDepartmentId: termForm?.classroomDepartmentId ?? null,
						studentGender: student.gender,
						admissionType: termForm?.admissionType ?? null,
					};
				})
			: (
					await ctx.db.staffProfile.findMany({
						where: { schoolProfileId, deletedAt: null },
						select: { id: true, name: true, title: true },
						orderBy: { name: "asc" },
					})
				).map((staff) => ({
					id: staff.id,
					name: staff.name,
					detail: staff.title ?? "Staff",
					currentClass: null,
					currentClassroomDepartmentId: null,
					studentTermFormId: null,
					classroomDepartmentId: null,
					studentGender: null,
					admissionType: null,
				}));

	const counterpartyById = new Map(
		counterparties.map((counterparty) => [counterparty.id, counterparty]),
	);
	const streamById = new Map(streams.map((stream) => [stream.id, stream]));
	const itemById = new Map(items.map((item) => [item.id, item]));
	const ranked = input.rows.map((row) => {
		const candidates = rankCandidates(row.counterpartyName, counterparties);
		const exactCandidates = candidates.filter(
			(candidate) => candidate.score === 100,
		);
		const selectedCounterparty =
			(row.counterpartyId
				? counterpartyById.get(row.counterpartyId)
				: exactCandidates.length === 1
					? exactCandidates[0]
					: null) ?? null;
		return { row, candidates, exactCandidates, selectedCounterparty };
	});
	const personIds = [
		...new Set(
			ranked.flatMap(({ selectedCounterparty }) =>
				selectedCounterparty ? [selectedCounterparty.id] : [],
			),
		),
	];
	const paidRows = input.rows.filter(
		(row) => !row.skip && row.paymentStatus !== "UNPAID" && row.paymentDate,
	);
	const bankReferences = [
		...new Set(
			paidRows.flatMap((row) => (row.bankReference ? [row.bankReference] : [])),
		),
	];
	const dates = paidRows
		.flatMap((row) => (row.paymentDate ? [row.paymentDate] : []))
		.sort();
	const [ledgerMatches, historicalCharges, closedLedger] = await Promise.all([
		reviewLedger && dates.length
			? ctx.db.financePayment.findMany({
					where: {
						schoolProfileId,
						deletedAt: null,
						status: "PAID",
						OR: [
							{ reference: { in: bankReferences } },
							{
								...(input.mode === "STUDENT"
									? { studentId: { in: personIds } }
									: { staffProfileId: { in: personIds } }),
								amount: { in: [...new Set(paidRows.map((row) => row.amount))] },
								paymentDate: {
									gte: new Date(`${dates[0]}T00:00:00Z`),
									lte: new Date(`${dates.at(-1)}T23:59:59.999Z`),
								},
							},
						],
					},
					select: {
						reference: true,
						studentId: true,
						staffProfileId: true,
						paymentDate: true,
						amount: true,
						streamId: true,
					},
				})
			: [],
		crossTerm
			? ctx.db.financeCharge.findMany({
					where: {
						schoolProfileId,
						schoolSessionId: feeScope.session.id,
						sessionTermId: feeScope.term.id,
						studentId: { in: personIds },
						status: { in: ["PENDING", "PARTIALLY_PAID"] },
						deletedAt: null,
					},
					select: {
						studentTermFormId: true,
						streamId: true,
						itemId: true,
						amount: true,
						amountPaid: true,
					},
				})
			: [],
		reviewLedger
			? ctx.db.financeTermLedgerClose.findFirst({
					where: {
						schoolProfileId,
						sessionTermId: term.id,
						status: "CLOSED",
						deletedAt: null,
					},
					select: { id: true },
				})
			: null,
	]);
	const paidKeys = new Set(
		ledgerMatches.flatMap((match) => {
			const person = match.studentId ?? match.staffProfileId;
			return person
				? [
						`${paymentKey(person, match.paymentDate.toISOString().slice(0, 10), Number(match.amount))}:${match.streamId}`,
					]
				: [];
		}),
	);
	const existingReferences = new Set(
		ledgerMatches.map((match) => match.reference),
	);
	const referenceCounts = new Map<string, number>();
	for (const row of paidRows)
		if (row.bankReference)
			referenceCounts.set(
				row.bankReference,
				(referenceCounts.get(row.bankReference) ?? 0) + 1,
			);
	const sameFileKey = (
		row: PaymentImportSourceRow,
		person: Pick<PaymentImportCandidate, "id"> | null,
	) =>
		JSON.stringify([
			person?.id ?? normalizeArabic(row.counterpartyName),
			row.paymentDate ?? row.recordedDate ?? "",
			row.paymentType,
			row.amount.toFixed(2),
			row.paymentStatus ?? "PAID",
		]);
	const sameFileCounts = new Map<string, number>();
	if (reviewLedger)
		for (const { row, selectedCounterparty } of ranked) {
			if (row.skip) continue;
			const key = sameFileKey(row, selectedCounterparty);
			sameFileCounts.set(key, (sameFileCounts.get(key) ?? 0) + 1);
		}
	const fingerprintByLine = new Map(
		input.rows.map((row) => [
			row.lineNumber,
			fingerprintRow(input.mode, input.termId, row, input.feeTermId),
		]),
	);
	const fingerprintCounts = new Map<string, number>();
	for (const row of input.rows) {
		if (row.skip) continue;
		const fingerprint = fingerprintByLine.get(row.lineNumber);
		if (!fingerprint) continue;
		fingerprintCounts.set(
			fingerprint,
			(fingerprintCounts.get(fingerprint) ?? 0) + 1,
		);
	}
	const importedFingerprints = await ctx.db.financePaymentImportJobRow.findMany(
		{
			where: {
				fingerprint: { in: Array.from(fingerprintCounts.keys()) },
				status: "IMPORTED",
				deletedAt: null,
				job: {
					schoolProfileId,
					sessionTermId: term.id,
					mode: input.mode,
					deletedAt: null,
				},
			},
			select: { fingerprint: true },
		},
	);
	const existingFingerprintSet = new Set(
		importedFingerprints.map((row) => row.fingerprint),
	);

	const rows = ranked.map(
		({ row, candidates, exactCandidates, selectedCounterparty }) => {
			const suggestedStream = suggestStream(streams, row.paymentType);
			const selectedStream =
				(row.streamId ? streamById.get(row.streamId) : suggestedStream) ?? null;
			const applicableItems = items.filter(
				(item) =>
					input.mode === "STAFF" ||
					(item.collectable &&
						applicableStudentAudiences(
							selectedCounterparty?.admissionType,
						).includes(item.studentAudience) &&
						applicableStudentGenderAudiences(
							selectedCounterparty?.studentGender,
						).includes(item.studentGenderAudience) &&
						(item.applicableClassroomDepartmentIds.length === 0 ||
							Boolean(
								selectedCounterparty?.classroomDepartmentId &&
									item.applicableClassroomDepartmentIds.includes(
										selectedCounterparty.classroomDepartmentId,
									),
							))),
			);
			const suggestedItem = suggestItem(
				applicableItems,
				row.paymentType,
				selectedStream?.id ?? null,
			);
			const selectedItem =
				(row.itemId ? itemById.get(row.itemId) : suggestedItem) ?? null;
			const expectedAccountType =
				row.paymentType === "WAGE" ? "DEBIT" : "CREDIT";
			const blockers: string[] = [];
			const fingerprint =
				fingerprintByLine.get(row.lineNumber) ??
				fingerprintRow(input.mode, input.termId, row);
			const duplicate =
				(fingerprintCounts.get(fingerprint) ?? 0) > 1 ||
				existingFingerprintSet.has(fingerprint) ||
				(sameFileCounts.get(sameFileKey(row, selectedCounterparty)) ?? 0) > 1 ||
				Boolean(
					row.bankReference &&
						((referenceCounts.get(row.bankReference) ?? 0) > 1 ||
							existingReferences.has(row.bankReference)),
				) ||
				Boolean(
					row.paymentStatus !== "UNPAID" &&
						row.paymentDate &&
						selectedCounterparty &&
						selectedStream &&
						paidKeys.has(
							`${paymentKey(selectedCounterparty.id, row.paymentDate, row.amount)}:${selectedStream.id}`,
						),
				);

			if (!row.skip && row.paymentStatus !== "UNPAID" && !row.paymentDate)
				blockers.push("Payment date is required.");
			if (!row.skip && closedLedger)
				blockers.push("The collection term ledger is closed.");
			if (!row.skip && reviewLedger && term.lifecycleStatus === "DRAFT")
				blockers.push("The collection term is a draft.");
			if (
				!row.skip &&
				crossTerm &&
				selectedCounterparty?.studentTermFormId &&
				selectedStream
			) {
				const charges = historicalCharges.filter(
					(charge) =>
						charge.studentTermFormId ===
							selectedCounterparty.studentTermFormId &&
						charge.streamId === selectedStream.id &&
						(!selectedItem || charge.itemId === selectedItem.id),
				);
				if (
					charges.length !== 1 ||
					Number(charges[0]?.amount) - Number(charges[0]?.amountPaid) <
						row.amount
				)
					blockers.push(
						"Resolve the outstanding charge in the fee term before importing.",
					);
			}
			if (!row.skip && !selectedCounterparty) {
				blockers.push(
					exactCandidates.length > 1
						? "Multiple exact name matches require review."
						: "Select a matching person.",
				);
			}
			if (
				!row.skip &&
				input.mode === "STUDENT" &&
				selectedCounterparty &&
				!selectedCounterparty.studentTermFormId
			) {
				blockers.push("Student has no term sheet in the selected term.");
			}
			if (!row.skip && !selectedStream)
				blockers.push("Select a finance account.");
			if (
				!row.skip &&
				selectedStream &&
				selectedStream.accountType !== expectedAccountType
			) {
				blockers.push(
					`${PAYMENT_TYPE_TITLES[row.paymentType]} requires a ${expectedAccountType.toLowerCase()} account.`,
				);
			}
			if (
				!row.skip &&
				row.itemId &&
				(!selectedItem ||
					selectedItem.streamId !== selectedStream?.id ||
					!applicableItems.some((item) => item.id === selectedItem.id))
			) {
				blockers.push(
					"Selected finance item is unavailable for this account and term.",
				);
			}
			if (!row.skip && duplicate && !row.allowDuplicate) {
				blockers.push(
					"A matching payment or bank reference already exists. Confirm only if this is a separate payment.",
				);
			}

			return {
				...row,
				counterpartyId: selectedCounterparty?.id ?? null,
				studentTermFormId: selectedCounterparty?.studentTermFormId ?? null,
				streamId: selectedStream?.id ?? null,
				itemId: selectedItem?.id ?? null,
				candidates,
				blockers,
				duplicate,
				status: row.skip
					? ("SKIPPED" as const)
					: blockers.length
						? ("NEEDS_REVIEW" as const)
						: ("READY" as const),
				fingerprint,
			};
		},
	);

	return {
		context: {
			mode: input.mode,
			termId: term.id,
			termTitle: term.title,
			sessionId: session.id,
			sessionTitle: session.title,
		},
		streams,
		items,
		counterparties,
		rows,
		summary: {
			totalRows: rows.length,
			readyRows: rows.filter((row) => row.status === "READY").length,
			skippedRows: rows.filter((row) => row.status === "SKIPPED").length,
			attentionRows: rows.filter((row) => row.status === "NEEDS_REVIEW").length,
			totalAmount: rows.reduce((sum, row) => sum + row.amount, 0),
			readyAmount: rows
				.filter((row) => row.status === "READY")
				.reduce((sum, row) => sum + row.amount, 0),
		},
	};
}

type PaymentImportJobRead = {
	id: string;
	mode: "STUDENT" | "STAFF";
	status: string;
	termId: string;
	sessionId: string;
	method: string | null;
	sourceFileName: string | null;
	totalRows: number;
	processedRows: number;
	importedRows: number;
	skippedRows: number;
	failedRows: number;
	totalAmount: number;
	importedAmount: number;
	errorMessage: string | null;
	triggerRunId: string | null;
	createdAt: Date | null;
	updatedAt: Date | null;
	rows: Array<{
		id: string;
		lineNumber: number;
		status: string;
		payload: unknown;
		chargeId: string | null;
		paymentId: string | null;
		allocationId: string | null;
		ledgerEntryId: string | null;
		/** The creator can still reverse this row (its term ledger is open). */
		undoable: boolean;
		counterpartyId: string | null;
		streamId: string | null;
		itemId: string | null;
		reason: string | null;
	}>;
};

function serializePaymentImportJob(
	job: PaymentImportJobRecord,
	rows: PaymentImportJobRowRecord[],
	ledgerOpen = false,
): PaymentImportJobRead {
	return {
		id: job.id,
		mode: job.mode,
		status: job.status,
		termId: job.sessionTermId,
		sessionId: job.schoolSessionId,
		method: job.method ?? null,
		sourceFileName: job.sourceFileName ?? null,
		totalRows: job.totalRows,
		processedRows: job.processedRows,
		importedRows: job.importedRows,
		skippedRows: job.skippedRows,
		failedRows: job.failedRows,
		totalAmount: toNumber(job.totalAmount),
		importedAmount: toNumber(job.importedAmount),
		errorMessage: job.errorMessage ?? null,
		triggerRunId: job.triggerRunId ?? null,
		createdAt: job.createdAt ?? null,
		updatedAt: job.updatedAt ?? null,
		rows: rows.map((row) => ({
			id: row.id,
			lineNumber: row.lineNumber,
			status: row.status,
			payload: row.payload,
			chargeId: row.chargeId ?? null,
			paymentId: row.paymentId ?? null,
			allocationId: row.allocationId ?? null,
			ledgerEntryId: row.ledgerEntryId ?? null,
			undoable: Boolean(
				ledgerOpen &&
					row.status === "IMPORTED" &&
					(row.payload as PersistedPaymentImportRow).reviewLedger &&
					row.completedAt,
			),
			counterpartyId: row.counterpartyId ?? null,
			streamId: row.streamId ?? null,
			itemId: row.itemId ?? null,
			reason: row.reason ?? null,
		})),
	};
}

const workerRecheckMs = 30_000;
const workerProgressMs = 1_500;

async function summarizePaymentImportJob(
	db: Pick<
		PaymentImportDb,
		"financePaymentImportJobRow" | "financePaymentImportJob"
	>,
	job: PaymentImportJobRecord,
) {
	const rows = await db.financePaymentImportJobRow.findMany({
		where: { jobId: job.id, deletedAt: null },
		orderBy: { lineNumber: "asc" },
	});
	const importedRows = rows.filter((row) => row.status === "IMPORTED");
	const failedRows = rows.filter((row) => row.status === "FAILED").length;
	const skippedRows = rows.filter((row) => row.status === "SKIPPED").length;
	const processedRows = rows.filter((row) =>
		["IMPORTED", "FAILED", "SKIPPED"].includes(row.status),
	).length;
	const status =
		processedRows < rows.length
			? "RUNNING"
			: failedRows > 0
				? "COMPLETED_WITH_FAILURES"
				: "COMPLETED";
	const importedAmount = importedRows.reduce(
		(sum, row) =>
			sum + toNumber((row.payload as PersistedPaymentImportRow).amount),
		0,
	);
	const updatedJob = await db.financePaymentImportJob.update({
		where: { id: job.id },
		data: {
			status,
			processedRows,
			importedRows: importedRows.length,
			failedRows,
			skippedRows,
			importedAmount: new Prisma.Decimal(importedAmount),
		},
	});
	return { job: updatedJob, rows };
}

function usesLocalImportWorker() {
	if (
		process.env.NODE_ENV !== "development" ||
		process.env.SCHOOL_CLERK_DB_MODE !== "local"
	)
		return false;
	try {
		const database = new URL(process.env.DATABASE_URL ?? "");
		return (
			["postgresql:", "postgres:"].includes(database.protocol) &&
			["127.0.0.1", "localhost", "[::1]"].includes(database.hostname)
		);
	} catch {
		return false;
	}
}

async function dispatchPaymentImportJob(db: PaymentImportDb, jobId: string) {
	try {
		if (usesLocalImportWorker()) {
			await processFinancePaymentImportJob(db, jobId);
			return;
		}
		const run = await tasks.trigger(processFinancePaymentImportJobTaskId, {
			jobId,
		});
		if (run?.id)
			await db.financePaymentImportJob.update({
				where: { id: jobId },
				data: { triggerRunId: run.id },
			});
	} catch (error) {
		const message =
			error instanceof Error ? error.message : "Import worker queue failed.";
		await db.financePaymentImportJob.update({
			where: { id: jobId },
			data: { status: "FAILED", errorMessage: message },
		});
		throw error;
	}
}

type ImportTransaction = Parameters<
	Parameters<PaymentImportDb["$transaction"]>[0]
>[0];

const undoTransactionOptions = {
	isolationLevel: "Serializable" as const,
	maxWait: 10_000,
	timeout: 120_000,
};

async function lockUndoableImportJob(
	tx: ImportTransaction,
	input: { jobId: string; schoolProfileId: string; userId: string },
) {
	await tx.$queryRaw`SELECT "id" FROM "FinancePaymentImportJob" WHERE "id"=${input.jobId} AND "schoolProfileId"=${input.schoolProfileId} AND "createdByUserId"=${input.userId} FOR UPDATE`;
	const job = await tx.financePaymentImportJob.findFirst({
		where: {
			id: input.jobId,
			schoolProfileId: input.schoolProfileId,
			createdByUserId: input.userId,
			deletedAt: null,
			status: { in: ["COMPLETED", "COMPLETED_WITH_FAILURES"] },
		},
	});
	if (!job)
		throw new TRPCError({
			code: "NOT_FOUND",
			message: "A completed import job is required.",
		});
	await assertTermLedgerWritable(tx, {
		schoolProfileId: input.schoolProfileId,
		termId: job.sessionTermId,
	});
	return job;
}

/** Reverses one imported row inside the caller's transaction. Throws to roll back. */
async function undoImportedRowInTransaction(
	ctx: TRPCContext,
	tx: ImportTransaction,
	input: {
		row: PaymentImportJobRowRecord;
		schoolProfileId: string;
		userId: string;
		reason: string;
	},
) {
	const { row, schoolProfileId, userId } = input;
	const payload = row.payload as PersistedPaymentImportRow | undefined;
	// Imports stay reversible while the collection term ledger is open; the
	// caller has already checked the ledger inside this transaction.
	if (!row.completedAt || !payload?.reviewLedger)
		throw new TRPCError({
			code: "CONFLICT",
			message: `Row ${row.lineNumber} was not imported through a reviewed ledger and cannot be undone here.`,
		});
	if (row.paymentId) {
		await tx.$queryRaw`SELECT "id" FROM "FinancePayment" WHERE "id"=${row.paymentId} AND "schoolProfileId"=${schoolProfileId} FOR UPDATE`;
		await reverseFinancePaymentInTransaction(ctx, tx, {
			paymentId: row.paymentId,
			note: input.reason,
		});
	}
	if (row.chargeId && (!row.paymentId || payload.createdCharge)) {
		const charge = await tx.financeCharge.updateMany({
			where: {
				id: row.chargeId,
				schoolProfileId,
				status: "PENDING",
				deletedAt: null,
				amountPaid: 0,
			},
			data: {
				status: "CANCELLED",
				cancelledAt: new Date(),
				cancelledById: userId,
				cancellationReason: input.reason,
			},
		});
		if (!row.paymentId && !charge.count)
			throw new TRPCError({
				code: "CONFLICT",
				message: `The salary payable on row ${row.lineNumber} has changed since import.`,
			});
	}
	await tx.financePaymentImportJobRow.update({
		where: { id: row.id },
		data: { status: "SKIPPED", reason: input.reason },
	});
}

/** Audit entry for reversed import rows, written in the undo transaction. */
async function recordImportUndo(
	tx: ImportTransaction,
	ctx: TRPCContext,
	input: {
		jobId: string;
		schoolProfileId: string;
		userId: string;
		rows: PaymentImportJobRowRecord[];
	},
) {
	const amount = input.rows.reduce(
		(sum, row) =>
			sum + toNumber((row.payload as PersistedPaymentImportRow).amount),
		0,
	);
	await tx.activity.create({
		data: {
			schoolProfileId: input.schoolProfileId,
			userId: input.userId,
			author: ctx.currentUser?.name ?? "System",
			source: "user",
			type: "finance_payment_import_undone",
			title: "Payment import undone",
			description: `${input.rows.length} imported payment ${input.rows.length === 1 ? "row" : "rows"} reversed (${amount.toLocaleString("en-NG")}).`,
			meta: {
				jobId: input.jobId,
				undoneRows: input.rows.length,
				amount,
				lineNumbers: input.rows.map((row) => row.lineNumber),
			},
			subjectType: "import",
			subjectId: input.jobId,
		},
	});
}

function undoActor(ctx: TRPCContext) {
	requireFinanceWriteAccess(ctx);
	const schoolProfileId = ctx.profile.schoolId;
	const userId = ctx.currentUser?.id;
	if (!schoolProfileId || !userId)
		throw new TRPCError({ code: "UNAUTHORIZED" });
	return { schoolProfileId, userId };
}

export async function undoPaymentImportRow(
	ctx: TRPCContext,
	input: { jobId: string; rowId: string },
) {
	const { schoolProfileId, userId } = undoActor(ctx);
	return ctx.db.$transaction(async (tx) => {
		const job = await lockUndoableImportJob(tx, {
			jobId: input.jobId,
			schoolProfileId,
			userId,
		});
		await tx.$queryRaw`SELECT "id" FROM "FinancePaymentImportJobRow" WHERE "id"=${input.rowId} AND "jobId"=${job.id} FOR UPDATE`;
		const row = await tx.financePaymentImportJobRow.findFirst({
			where: {
				id: input.rowId,
				jobId: job.id,
				status: "IMPORTED",
				deletedAt: null,
			},
		});
		if (!row)
			throw new TRPCError({
				code: "CONFLICT",
				message: "This row is no longer imported.",
			});
		await undoImportedRowInTransaction(ctx, tx, {
			row,
			schoolProfileId,
			userId,
			reason: "Import row undone",
		});
		await summarizePaymentImportJob(tx, job);
		await recordImportUndo(tx, ctx, {
			jobId: job.id,
			schoolProfileId,
			userId,
			rows: [row],
		});
		return { success: true, undoneRows: 1 };
	}, undoTransactionOptions);
}

/**
 * Reverses every imported row of a job in one transaction. Any row that can no
 * longer be reversed rolls the whole batch back, so the ledger never keeps a
 * partially undone import.
 */
export async function undoPaymentImportJob(
	ctx: TRPCContext,
	input: { jobId: string },
) {
	const { schoolProfileId, userId } = undoActor(ctx);
	const result = await ctx.db.$transaction(async (tx) => {
		const job = await lockUndoableImportJob(tx, {
			jobId: input.jobId,
			schoolProfileId,
			userId,
		});
		await tx.$queryRaw`SELECT "id" FROM "FinancePaymentImportJobRow" WHERE "jobId"=${job.id} AND "status"='IMPORTED' FOR UPDATE`;
		const rows = await tx.financePaymentImportJobRow.findMany({
			where: { jobId: job.id, status: "IMPORTED", deletedAt: null },
			orderBy: { lineNumber: "desc" },
		});
		if (!rows.length)
			throw new TRPCError({
				code: "CONFLICT",
				message: "This import has no rows left to undo.",
			});
		for (const row of rows)
			await undoImportedRowInTransaction(ctx, tx, {
				row,
				schoolProfileId,
				userId,
				reason: "Import batch undone",
			});
		await summarizePaymentImportJob(tx, job);
		await recordImportUndo(tx, ctx, {
			jobId: job.id,
			schoolProfileId,
			userId,
			rows,
		});
		return { success: true, undoneRows: rows.length };
	}, undoTransactionOptions);
	return result;
}

export async function startPaymentImportJob(
	ctx: TRPCContext,
	input: StartPaymentImportJobInput,
	options: { enqueue?: boolean } = {},
) {
	requireFinanceWriteAccess(ctx);
	const { schoolProfileId, term, session } = await resolveImportTerm(
		ctx,
		input.termId,
	);
	for (const row of input.rows) assertModePaymentType(input.mode, row);

	const lineNumbers = new Set<number>();
	for (const row of input.rows) {
		if (lineNumbers.has(row.lineNumber)) {
			throw new TRPCError({
				code: "BAD_REQUEST",
				message: `Duplicate line number ${row.lineNumber}.`,
			});
		}
		lineNumbers.add(row.lineNumber);
	}

	const verification = await verifyPaymentImport(ctx, {
		mode: input.mode,
		termId: input.termId,
		feeTermId: input.feeTermId,
		reviewLedger: input.reviewLedger,
		rows: input.rows,
	});
	const blockedRows = verification.rows.filter(
		(row) => row.status === "NEEDS_REVIEW",
	);
	if (blockedRows.length) {
		throw new TRPCError({
			code: "BAD_REQUEST",
			message: `${blockedRows.length} payment row(s) still need review.`,
		});
	}

	const verifiedByLine = new Map(
		verification.rows.map((row) => [row.lineNumber, row]),
	);
	const feeScope =
		input.feeTermId && input.feeTermId !== term.id
			? await resolveImportTerm(ctx, input.feeTermId)
			: null;
	const persistedRows: PersistedPaymentImportRow[] = input.rows.map((row) => {
		const verified = verifiedByLine.get(row.lineNumber);
		if (row.skip) {
			return {
				...row,
				counterpartyId: verified?.counterpartyId ?? row.counterpartyId ?? null,
				streamId: verified?.streamId ?? row.streamId ?? null,
				studentTermFormId: verified?.studentTermFormId ?? null,
			};
		}
		if (
			!verified?.counterpartyId ||
			!verified.streamId ||
			(input.mode === "STUDENT" && !verified.studentTermFormId)
		) {
			throw new TRPCError({
				code: "BAD_REQUEST",
				message: `Row ${row.lineNumber} is not ready for import.`,
			});
		}
		return {
			...row,
			counterpartyId: verified.counterpartyId,
			streamId: verified.streamId,
			itemId: verified.itemId,
			studentTermFormId: verified.studentTermFormId,
			feeTermId: feeScope?.term.id,
			feeSessionId: feeScope?.session.id,
			reviewLedger: Boolean(
				input.reviewLedger ||
					feeScope ||
					row.bankReference ||
					row.paymentStatus === "UNPAID",
			),
		};
	});
	const executableRows = persistedRows.filter((row) => !row.skip);
	if (!executableRows.length) {
		throw new TRPCError({
			code: "BAD_REQUEST",
			message: "Select at least one payment row to import.",
		});
	}

	// The job, its rows and the audit entry commit together, so a failed start
	// never leaves a half-written job for the worker to pick up.
	const job = await ctx.db.$transaction(async (tx) => {
		const job = await tx.financePaymentImportJob.create({
			data: {
				schoolProfileId,
				schoolSessionId: session.id,
				sessionTermId: term.id,
				createdByUserId: ctx.currentUser?.id ?? null,
				mode: input.mode,
				method: input.method?.trim() || null,
				sourceFileName: input.sourceFileName?.trim() || null,
				totalRows: persistedRows.length,
				totalAmount: new Prisma.Decimal(
					executableRows.reduce((sum, row) => sum + row.amount, 0),
				),
			},
		});

		await tx.financePaymentImportJobRow.createMany({
			data: persistedRows.map((row) => ({
				jobId: job.id,
				lineNumber: row.lineNumber,
				status: row.skip ? "SKIPPED" : "PENDING",
				payload: row,
				fingerprint: fingerprintRow(input.mode, term.id, row, row.feeTermId),
				counterpartyId: row.counterpartyId,
				studentTermFormId: row.studentTermFormId ?? null,
				streamId: row.streamId,
				itemId: row.itemId ?? null,
				completedAt: row.skip ? new Date() : null,
			})),
		});

		await tx.activity.create({
			data: {
				schoolProfileId,
				userId: ctx.currentUser?.id ?? "system",
				author: ctx.currentUser?.name ?? "System",
				source: "user",
				type: "finance_payment_import_created",
				title: "Payment import created",
				description: `${persistedRows.length} ${input.mode.toLowerCase()} payment rows queued.`,
				meta: {
					jobId: job.id,
					termId: term.id,
					totalRows: persistedRows.length,
					executableRows: executableRows.length,
					skippedRows: persistedRows.length - executableRows.length,
					duplicateOverrides: executableRows.filter((row) => row.allowDuplicate)
						.length,
				},
			},
		});
		return job;
	});

	if (options.enqueue !== false) await dispatchPaymentImportJob(ctx.db, job.id);

	return getPaymentImportJob(ctx, { jobId: job.id });
}

export async function getPaymentImportJob(
	ctx: TRPCContext,
	input: { jobId?: string } = {},
) {
	requireFinanceWriteAccess(ctx);
	const schoolProfileId = ctx.profile.schoolId;
	if (!schoolProfileId) {
		throw new TRPCError({
			code: "BAD_REQUEST",
			message: "A school workspace is required.",
		});
	}

	const job = await ctx.db.financePaymentImportJob.findFirst({
		where: {
			...(input.jobId ? { id: input.jobId } : {}),
			schoolProfileId,
			deletedAt: null,
			...(!input.jobId && ctx.currentUser?.id
				? { createdByUserId: ctx.currentUser.id }
				: {}),
			...(!input.jobId
				? {
						status: {
							in: ["PENDING", "RUNNING", "COMPLETED_WITH_FAILURES", "FAILED"],
						},
					}
				: {}),
		},
		orderBy: { createdAt: "desc" },
	});
	if (!job) {
		if (!input.jobId) return null;
		throw new TRPCError({
			code: "NOT_FOUND",
			message: "Payment import job was not found.",
		});
	}

	const [rows, closedLedger] = await Promise.all([
		ctx.db.financePaymentImportJobRow.findMany({
			where: { jobId: job.id, deletedAt: null },
			orderBy: { lineNumber: "asc" },
		}),
		ctx.db.financeTermLedgerClose.findFirst({
			where: {
				schoolProfileId,
				sessionTermId: job.sessionTermId,
				status: "CLOSED",
				deletedAt: null,
			},
			select: { id: true },
		}),
	]);
	const ownJob = job.createdByUserId === ctx.currentUser?.id;
	return serializePaymentImportJob(job, rows, ownJob && !closedLedger);
}

async function executePaymentImportRow(
	db: PaymentImportDb,
	job: PaymentImportJobRecord,
	jobRow: PaymentImportJobRowRecord,
) {
	const payload = jobRow.payload as PersistedPaymentImportRow;
	const reference = importReference(jobRow.id);
	const payable = job.mode === "STAFF" && payload.paymentStatus === "UNPAID";
	const crossTerm = Boolean(
		payload.feeTermId && payload.feeTermId !== job.sessionTermId,
	);
	const feeTermId = payload.feeTermId ?? job.sessionTermId;
	const feeSessionId = payload.feeSessionId ?? job.schoolSessionId;
	if (!payload.counterpartyId) throw new Error("Matched person is required.");
	if (!payload.streamId) throw new Error("Finance account is required.");
	const occurredAt = payload.paymentDate
		? paymentDate(payload.paymentDate)
		: null;
	const counterpartyId = payload.counterpartyId;
	const streamId = payload.streamId;

	return db.$transaction(async (tx) => {
		await tx.$queryRaw(
			Prisma.sql`SELECT "id" FROM "FinancePaymentImportJobRow" WHERE "id" = ${jobRow.id} FOR UPDATE`,
		);
		if (payload.reviewLedger) {
			const completed = await tx.financePaymentImportJobRow.findUnique({
				where: { id: jobRow.id },
			});
			if (
				completed?.status === "IMPORTED" ||
				completed?.paymentId ||
				(payable && completed?.chargeId)
			)
				return {
					chargeId: completed.chargeId,
					paymentId: completed.paymentId,
					allocationId: completed.allocationId,
					ledgerEntryId: completed.ledgerEntryId,
				};
			const locks = [
				`payment-import:${job.schoolProfileId}:${paymentKey(counterpartyId, payload.paymentDate ?? payload.recordedDate ?? "", payload.amount)}:${payable ? "payable" : "paid"}`,
				...(payload.bankReference
					? [
							`payment-import:${job.schoolProfileId}:bank:${payload.bankReference}`,
						]
					: []),
			].sort();
			for (const lock of locks)
				await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lock}, 0))`;
			if (!payload.allowDuplicate) {
				if (payable) {
					const existing = await tx.financePaymentImportJobRow.findFirst({
						where: {
							fingerprint: jobRow.fingerprint,
							status: "IMPORTED",
							deletedAt: null,
							job: { schoolProfileId: job.schoolProfileId, deletedAt: null },
						},
						select: { id: true },
					});
					if (existing)
						throw new Error("This salary payable was already imported.");
				} else if (payload.paymentDate) {
					const existing = await tx.financePayment.findFirst({
						where: {
							schoolProfileId: job.schoolProfileId,
							deletedAt: null,
							status: "PAID",
							OR: [
								...(payload.bankReference
									? [{ reference: payload.bankReference }]
									: []),
								{
									...(job.mode === "STUDENT"
										? { studentId: counterpartyId }
										: { staffProfileId: counterpartyId }),
									streamId,
									amount: payload.amount,
									paymentDate: {
										gte: new Date(`${payload.paymentDate}T00:00:00Z`),
										lte: new Date(`${payload.paymentDate}T23:59:59.999Z`),
									},
								},
							],
						},
						select: { id: true },
					});
					if (existing)
						throw new Error(
							"A matching payment or bank reference already exists.",
						);
				}
			}
		}
		const existingPayment = await tx.financePayment.findFirst({
			where: {
				schoolProfileId: job.schoolProfileId,
				reference,
				deletedAt: null,
			},
			include: {
				allocations: { where: { deletedAt: null }, take: 1 },
				ledgerEntries: { where: { deletedAt: null }, take: 1 },
			},
		});
		if (existingPayment) {
			return {
				chargeId: existingPayment.allocations[0]?.chargeId ?? null,
				paymentId: existingPayment.id,
				allocationId: existingPayment.allocations[0]?.id ?? null,
				ledgerEntryId: existingPayment.ledgerEntries[0]?.id ?? null,
			};
		}

		const closedLedger = await tx.financeTermLedgerClose.findFirst({
			where: {
				schoolProfileId: job.schoolProfileId,
				sessionTermId: job.sessionTermId,
				status: "CLOSED",
				deletedAt: null,
			},
			select: { id: true },
		});
		if (closedLedger) throw new Error("The selected term ledger is closed.");
		const stream = await tx.financeStream.findFirst({
			where: {
				id: streamId,
				schoolProfileId: job.schoolProfileId,
				deletedAt: null,
			},
		});
		if (!stream) throw new Error("Finance account was not found.");
		const expectedAccountType = job.mode === "STAFF" ? "DEBIT" : "CREDIT";
		if (stream.accountType !== expectedAccountType) {
			throw new Error(
				`${job.mode === "STAFF" ? "Staff wages" : "Student payments"} require a ${expectedAccountType.toLowerCase()} account.`,
			);
		}
		let studentId: string | null = null;
		let studentTermFormId: string | null = null;
		let staffProfileId: string | null = null;
		let classroomDepartmentId: string | null = null;
		let studentGender: "Male" | "Female" | null = null;
		let admissionType: "UNCLASSIFIED" | "NEW_ADMISSION" | "RETURNING" | null =
			null;

		if (job.mode === "STUDENT") {
			if (!payload.studentTermFormId) {
				throw new Error(
					"Student term sheet was not selected for this payment.",
				);
			}
			const termForm = await tx.studentTermForm.findFirst({
				where: {
					id: payload.studentTermFormId,
					studentId: counterpartyId,
					schoolProfileId: job.schoolProfileId,
					schoolSessionId: feeSessionId,
					sessionTermId: feeTermId,
					deletedAt: null,
				},
				include: { student: { select: { gender: true } } },
			});
			if (!termForm) {
				throw new Error(
					"Student term sheet was not found in the selected term.",
				);
			}
			studentId = counterpartyId;
			studentTermFormId = termForm.id;
			classroomDepartmentId = termForm.classroomDepartmentId;
			studentGender = termForm.student?.gender ?? null;
			admissionType = termForm.admissionType;
		} else {
			const staff = await tx.staffProfile.findFirst({
				where: {
					id: counterpartyId,
					schoolProfileId: job.schoolProfileId,
					deletedAt: null,
				},
				select: { id: true },
			});
			if (!staff) throw new Error("Staff profile was not found.");
			staffProfileId = staff.id;
		}

		const amount = new Prisma.Decimal(payload.amount);
		const title = PAYMENT_TYPE_TITLES[payload.paymentType];
		const note = [
			payload.sourceNote?.trim() || null,
			payload.recordedDate
				? `Source recorded on ${payload.recordedDate}.`
				: null,
			payload.bankReference ? `Bank reference ${payload.bankReference}.` : null,
			`Imported from payment row ${jobRow.lineNumber}.`,
		]
			.filter(Boolean)
			.join(" ");
		const selectedItem = payload.itemId
			? await tx.financeItem.findFirst({
					where: {
						id: payload.itemId,
						schoolProfileId: job.schoolProfileId,
						streamId: stream.id,
						isActive: true,
						deletedAt: null,
						OR: [
							{ schoolSessionId: null, sessionTermId: null },
							{
								schoolSessionId: feeSessionId,
								sessionTermId: null,
							},
							{ sessionTermId: feeTermId },
						],
						...(job.mode === "STUDENT"
							? {
									collectable: true,
									AND: [
										{
											studentAudience: {
												in: applicableStudentAudiences(admissionType),
											},
										},
										{
											studentGenderAudience: {
												in: applicableStudentGenderAudiences(studentGender),
											},
										},
										{
											OR: [
												{
													applicableClasses: {
														none: { deletedAt: null },
													},
												},
												...(classroomDepartmentId
													? [
															{
																applicableClasses: {
																	some: {
																		deletedAt: null,
																		classRoomDepartmentId:
																			classroomDepartmentId,
																	},
																},
															},
														]
													: []),
											],
										},
									],
								}
							: {}),
					},
					select: {
						id: true,
						name: true,
						description: true,
						amount: true,
					},
				})
			: null;
		if (payload.itemId && !selectedItem) {
			throw new Error(
				"Finance item was not found for the selected account, term, and person.",
			);
		}
		if (payable) {
			const charge = await tx.financeCharge.create({
				data: {
					schoolProfileId: job.schoolProfileId,
					streamId: stream.id,
					itemId: selectedItem?.id ?? null,
					payerType: "STAFF",
					staffProfileId,
					schoolSessionId: job.schoolSessionId,
					sessionTermId: job.sessionTermId,
					title: selectedItem?.name ?? title,
					description: note,
					amount,
					amountPaid: 0,
					status: "PENDING",
					assignmentSource: "MANUAL",
					createdById: job.createdByUserId,
				},
			});
			const result = {
				chargeId: charge.id,
				paymentId: null,
				allocationId: null,
				ledgerEntryId: null,
			};
			await tx.financePaymentImportJobRow.update({
				where: { id: jobRow.id },
				data: { ...result, status: "IMPORTED", completedAt: new Date() },
			});
			return result;
		}

		if (!occurredAt) throw new Error("Payment date is required.");
		let chargeId: string;
		const outstandingCharge =
			job.mode === "STUDENT" && (selectedItem || crossTerm)
				? await tx.financeCharge.findFirst({
						where: {
							schoolProfileId: job.schoolProfileId,
							streamId: stream.id,
							itemId: selectedItem?.id,
							studentId,
							studentTermFormId,
							schoolSessionId: feeSessionId,
							sessionTermId: feeTermId,
							status: { in: ["PENDING", "PARTIALLY_PAID"] },
							deletedAt: null,
						},
						orderBy: { createdAt: "asc" },
						select: {
							id: true,
							amount: true,
							amountPaid: true,
							collectionStatus: true,
						},
					})
				: null;

		if (outstandingCharge) {
			const nextAmountPaid = new Prisma.Decimal(
				toNumber(outstandingCharge.amountPaid) + payload.amount,
			);
			const chargeAmount = new Prisma.Decimal(outstandingCharge.amount);
			if (nextAmountPaid.greaterThan(chargeAmount)) {
				throw new Error(
					"Payment amount exceeds the selected outstanding charge.",
				);
			}
			const paid = nextAmountPaid.greaterThanOrEqualTo(chargeAmount);
			const updates = {
				amountPaid: nextAmountPaid,
				status: paid ? ("PAID" as const) : ("PARTIALLY_PAID" as const),
				collectionStatus:
					paid && outstandingCharge.collectionStatus === "NOT_COLLECTED"
						? ("COLLECTED" as const)
						: outstandingCharge.collectionStatus,
			};
			if (payload.reviewLedger) {
				const updated = await tx.financeCharge.updateMany({
					where: {
						id: outstandingCharge.id,
						amountPaid: outstandingCharge.amountPaid,
						status: { in: ["PENDING", "PARTIALLY_PAID"] },
						deletedAt: null,
					},
					data: updates,
				});
				if (!updated.count)
					throw new Error(
						"The outstanding charge changed. Review the payment again.",
					);
			} else
				await tx.financeCharge.update({
					where: { id: outstandingCharge.id },
					data: updates,
				});
			chargeId = outstandingCharge.id;
		} else {
			if (crossTerm)
				throw new Error(
					"The outstanding charge in the fee term is unavailable.",
				);
			const configuredAmount =
				job.mode === "STUDENT" && selectedItem
					? toNumber(selectedItem.amount)
					: payload.amount;
			const chargeAmount = new Prisma.Decimal(
				Math.max(configuredAmount, payload.amount),
			);
			const paid = amount.greaterThanOrEqualTo(chargeAmount);
			const charge = await tx.financeCharge.create({
				data: {
					schoolProfileId: job.schoolProfileId,
					streamId: stream.id,
					itemId: selectedItem?.id ?? null,
					payerType: job.mode === "STUDENT" ? "STUDENT" : "STAFF",
					studentId,
					studentTermFormId,
					staffProfileId,
					classroomDepartmentId,
					schoolSessionId: job.schoolSessionId,
					sessionTermId: job.sessionTermId,
					title: selectedItem?.name ?? title,
					description: note || selectedItem?.description,
					amount: chargeAmount,
					amountPaid: amount,
					status: paid ? "PAID" : "PARTIALLY_PAID",
					collectionStatus:
						job.mode === "STUDENT" && selectedItem
							? paid
								? "COLLECTED"
								: "NOT_COLLECTED"
							: "NOT_REQUIRED",
					assignmentSource: "MANUAL",
					createdById: job.createdByUserId,
				},
			});
			chargeId = charge.id;
		}
		const payment = await tx.financePayment.create({
			data: {
				schoolProfileId: job.schoolProfileId,
				streamId: stream.id,
				payerType: job.mode === "STUDENT" ? "STUDENT" : "STAFF",
				studentId,
				staffProfileId,
				collectedSchoolSessionId: job.schoolSessionId,
				collectedSessionTermId: job.sessionTermId,
				amount,
				paymentDate: occurredAt,
				method: job.method,
				reference: payload.bankReference || reference,
				note,
				receivedById: job.createdByUserId,
			},
		});
		const allocation = await tx.financePaymentAllocation.create({
			data: { paymentId: payment.id, chargeId, amount },
		});
		const ledgerEntry = await tx.financeLedgerEntry.create({
			data: {
				schoolProfileId: job.schoolProfileId,
				streamId: stream.id,
				direction: stream.accountType,
				sourceType: "PAYMENT",
				sourceId: payment.id,
				amount,
				occurredAt: payment.paymentDate,
				note,
				createdById: job.createdByUserId,
				collectedSchoolSessionId: job.schoolSessionId,
				collectedSessionTermId: job.sessionTermId,
				chargeId,
				paymentId: payment.id,
			},
		});

		const result = {
			chargeId,
			paymentId: payment.id,
			allocationId: allocation.id,
			ledgerEntryId: ledgerEntry.id,
		};
		// The row receipt commits with the financial writes, so a crash can never
		// leave posted money behind a row that still reads as pending.
		await tx.financePaymentImportJobRow.update({
			where: { id: jobRow.id },
			data: {
				...result,
				payload: { ...payload, createdCharge: !outstandingCharge },
				status: "IMPORTED",
				completedAt: new Date(),
			},
		});
		return result;
	});
}

export async function processFinancePaymentImportJob(
	db: PaymentImportDb,
	jobId: string,
) {
	const job = await db.financePaymentImportJob.findFirst({
		where: { id: jobId, deletedAt: null },
	});
	if (!job) throw new Error(`Payment import job ${jobId} was not found.`);
	if (
		job.status === "COMPLETED" ||
		job.status === "COMPLETED_WITH_FAILURES" ||
		job.status === "CANCELLED"
	) {
		const rows = await db.financePaymentImportJobRow.findMany({
			where: { jobId: job.id, deletedAt: null },
			orderBy: { lineNumber: "asc" },
		});
		return serializePaymentImportJob(job, rows);
	}

	try {
		await requireVerifiedSchoolModules(db, job.schoolProfileId, [
			"BILLING_FINANCE",
			"STUDENT_MANAGEMENT",
		]);
	} catch (error) {
		await db.financePaymentImportJob.update({
			where: { id: job.id },
			data: {
				status: "FAILED",
				errorMessage:
					error instanceof Error
						? error.message
						: "Module access is unavailable.",
			},
		});
		throw error;
	}
	await db.financePaymentImportJob.update({
		where: { id: job.id },
		data: { status: "RUNNING", errorMessage: null },
	});
	const pendingRows = await db.financePaymentImportJobRow.findMany({
		where: {
			jobId: job.id,
			status: { in: ["PENDING", "RUNNING"] },
			deletedAt: null,
		},
		orderBy: { lineNumber: "asc" },
	});

	// Module access was verified above. Re-check it periodically rather than
	// per row, and publish progress on an interval rather than re-reading every
	// row after each write (which made large jobs quadratic).
	let modulesCheckedAt = Date.now();
	let progressAt = Date.now();
	for (const row of pendingRows) {
		try {
			if (Date.now() - modulesCheckedAt > workerRecheckMs) {
				await requireVerifiedSchoolModules(db, job.schoolProfileId, [
					"BILLING_FINANCE",
					"STUDENT_MANAGEMENT",
				]);
				modulesCheckedAt = Date.now();
			}
			if ((row.payload as PersistedPaymentImportRow).reviewLedger) {
				const claim = await db.financePaymentImportJobRow.updateMany({
					where: {
						id: row.id,
						status: { in: ["PENDING", "RUNNING"] },
						deletedAt: null,
					},
					data: { status: "RUNNING", reason: null },
				});
				if (!claim.count) continue;
			} else {
				await db.financePaymentImportJobRow.update({
					where: { id: row.id },
					data: { status: "RUNNING", reason: null },
				});
			}
			const result = await executePaymentImportRow(db, job, row);
			await db.financePaymentImportJobRow.update({
				where: { id: row.id },
				data: {
					status: "IMPORTED",
					...result,
					completedAt: new Date(),
				},
			});
		} catch (error) {
			const reason = error instanceof Error ? error.message : "Unknown error";
			await db.financePaymentImportJobRow.update({
				where: { id: row.id },
				data: {
					status: "FAILED",
					reason,
					completedAt: new Date(),
				},
			});
			await db.activity.create({
				data: {
					schoolProfileId: job.schoolProfileId,
					userId: job.createdByUserId ?? "system",
					author: "System",
					source: "system",
					type: "finance_payment_import_row_failed",
					title: "Payment import row failed",
					description: `Line ${row.lineNumber}: ${reason}`,
					meta: { jobId: job.id, jobRowId: row.id, lineNumber: row.lineNumber },
				},
			});
		}
		if (Date.now() - progressAt > workerProgressMs) {
			await summarizePaymentImportJob(db, job);
			progressAt = Date.now();
		}
	}

	const summary = await summarizePaymentImportJob(db, job);
	if (
		summary.job.status === "COMPLETED" ||
		summary.job.status === "COMPLETED_WITH_FAILURES"
	) {
		// One summary row per import, never one per imported payment.
		await recordActivitySafely(db, {
			schoolId: job.schoolProfileId,
			type: "finance_payment_import_completed",
			userId: job.createdByUserId ?? "system",
			author: "System",
			source: "system",
			title: "Payment import completed",
			description: `${summary.job.importedRows} of ${summary.job.totalRows} payment rows imported.`,
			meta: {
				importJobId: job.id,
				created: summary.job.importedRows,
				failed: summary.job.failedRows,
				total: summary.job.totalRows,
			},
			subject: { type: "import", id: job.id },
		});
	}
	return serializePaymentImportJob(summary.job, summary.rows);
}

export async function retryPaymentImportJob(
	ctx: TRPCContext,
	input: { jobId: string },
	options: { enqueue?: boolean } = {},
) {
	requireFinanceWriteAccess(ctx);
	const schoolProfileId = ctx.profile.schoolId;
	if (!schoolProfileId) {
		throw new TRPCError({
			code: "BAD_REQUEST",
			message: "A school workspace is required.",
		});
	}

	const job = await ctx.db.financePaymentImportJob.findFirst({
		where: {
			id: input.jobId,
			schoolProfileId,
			deletedAt: null,
			status: { in: ["FAILED", "COMPLETED_WITH_FAILURES"] },
		},
	});
	if (!job) {
		throw new TRPCError({
			code: "NOT_FOUND",
			message: "A retryable payment import job was not found.",
		});
	}

	const retryableRows = await ctx.db.financePaymentImportJobRow.findMany({
		where: {
			jobId: job.id,
			status: { in: ["FAILED", "PENDING", "RUNNING"] },
			deletedAt: null,
		},
		select: { id: true, status: true },
	});
	if (!retryableRows.length) {
		throw new TRPCError({
			code: "BAD_REQUEST",
			message: "This payment import has no rows to retry.",
		});
	}
	const failedRowCount = retryableRows.filter(
		(row) => row.status === "FAILED",
	).length;

	await ctx.db.$transaction([
		ctx.db.financePaymentImportJobRow.updateMany({
			where: {
				id: { in: retryableRows.map((row) => row.id) },
				jobId: job.id,
				status: { in: ["FAILED", "PENDING", "RUNNING"] },
			},
			data: {
				status: "PENDING",
				reason: null,
				completedAt: null,
			},
		}),
		ctx.db.financePaymentImportJob.update({
			where: { id: job.id },
			data: {
				status: "PENDING",
				errorMessage: null,
				triggerRunId: null,
				processedRows: Math.max(0, job.processedRows - failedRowCount),
				failedRows: Math.max(0, job.failedRows - failedRowCount),
			},
		}),
		ctx.db.activity.create({
			data: {
				schoolProfileId,
				userId: ctx.currentUser?.id ?? "system",
				author: ctx.currentUser?.name ?? "System",
				source: "user",
				type: "finance_payment_import_retried",
				title: "Payment import retried",
				description: `${retryableRows.length} payment rows queued again.`,
				meta: {
					jobId: job.id,
					retryableRows: retryableRows.length,
					failedRows: failedRowCount,
				},
			},
		}),
	]);

	if (options.enqueue !== false) await dispatchPaymentImportJob(ctx.db, job.id);

	return getPaymentImportJob(ctx, { jobId: job.id });
}
