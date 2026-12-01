import {
	parseAccountActionCard,
	assistantToolInfo,
	collectionsQuery,
	outstandingFeesQuery,
	correctionDraft,
	expenseDraft,
	moneyDraftToolNames,
	paymentCorrectionDraft,
	registrationDraft,
	salaryDraft,
	studentFeeLabel,
	studentPaymentDraft,
	transferDraft,
} from "@school-clerk/ai/contracts";
import { Prisma, loadEligibilityTerm } from "@school-clerk/db";
import { jsonValue, requestFingerprint } from "@school-clerk/db/assistant";
import { classroomDisplayName } from "@school-clerk/utils";
import { normalizeStudentDuplicateNameKey } from "@school-clerk/utils/student-duplicate-name";
import { formatStudentName } from "@school-clerk/utils/student-name";
import { isStudentOnActiveTermRoster } from "@school-clerk/utils/student-withdrawal";
import { tool, type ToolSet } from "ai";
import { z } from "zod";
import { requireFinanceReadAccess } from "../db/queries/finance";
import type { TRPCContext } from "../trpc/init";
import type { AssistantActor } from "./actor";
import { findCorrectablePayments } from "./payment-corrections";
import { readPaymentEvidence } from "./payment-evidence";
import {
	expenseReceiptFromEvidence,
	prepareSchoolExpenseCard,
} from "./school-expenses";
import { readOutstandingFees } from "./outstanding-fees";

const matchLimit = 8;

function words(name: string) {
	return name.trim().split(/\s+/).slice(0, 8);
}

async function studentMatches(
	ctx: TRPCContext,
	actor: AssistantActor,
	name: string,
	preferEnrolled = true,
) {
	const workspace = {
		schoolProfileId: actor.schoolId,
		schoolSessionId: actor.sessionId ?? "",
		sessionTermId: actor.termId ?? "",
		deletedAt: null,
	};
	const liveClassroom = {
		schoolProfileId: actor.schoolId,
		deletedAt: null,
		classRoom: {
			schoolProfileId: actor.schoolId,
			schoolSessionId: actor.sessionId ?? "",
			deletedAt: null,
		},
	};
	const query = (enrolled: boolean) =>
		ctx.db.students.findMany({
			where: {
				schoolProfileId: actor.schoolId,
				deletedAt: null,
				...(enrolled
					? {
							termForms: {
								some: {
									...workspace,
									registrationReviewStatus: "APPROVED",
									classroomDepartment: liveClassroom,
								},
							},
						}
					: {}),
				AND: words(name).map((contains) => ({
					OR: [
						{ name: { contains, mode: "insensitive" } },
						{ surname: { contains, mode: "insensitive" } },
						{ otherName: { contains, mode: "insensitive" } },
					],
				})),
			},
			select: {
				id: true,
				name: true,
				surname: true,
				otherName: true,
				withdrawals: {
					where: { schoolProfileId: actor.schoolId },
					select: {
						id: true,
						withdrawalTermId: true,
						lastEnrolledDate: true,
						readmissionTermId: true,
						readmittedOn: true,
					},
				},
				termForms: {
					where: {
						...workspace,
						registrationReviewStatus: { not: "REJECTED" },
					},
					take: 2,
					orderBy: { id: "asc" },
					select: {
						registrationReviewStatus: true,
						classroomDepartment: {
							select: {
								departmentName: true,
								schoolProfileId: true,
								deletedAt: true,
								classRoom: {
									select: {
										name: true,
										schoolProfileId: true,
										schoolSessionId: true,
										deletedAt: true,
									},
								},
							},
						},
					},
				},
			},
			orderBy: [{ surname: "asc" }, { name: "asc" }, { id: "asc" }],
			take: matchLimit,
		});
	let eligibilityTerm: ReturnType<typeof loadEligibilityTerm> | undefined;
	const normalizedName = normalizeStudentDuplicateNameKey({ name })
		.split(" ")
		.sort()
		.join(" ");
	async function summarize(students: Awaited<ReturnType<typeof query>>) {
		if (actor.termId && students.some((student) => student.withdrawals.length))
			eligibilityTerm ??= loadEligibilityTerm(
				ctx.db,
				actor.schoolId,
				actor.termId,
			);
		const term = await eligibilityTerm;
		const now = new Date();
		return students
			.map(({ termForms, withdrawals, ...student }) => {
				const form = termForms[0];
				const department = form?.classroomDepartment;
				const classroom = department?.classRoom;
				const validClass =
					department?.schoolProfileId === actor.schoolId &&
					!department.deletedAt &&
					classroom?.schoolProfileId === actor.schoolId &&
					classroom.schoolSessionId === actor.sessionId &&
					!classroom.deletedAt;
				const onRoster =
					!withdrawals.length ||
					Boolean(
						term &&
							isStudentOnActiveTermRoster(
								withdrawals,
								{ ...term, closed: term.lifecycleStatus === "CLOSED" },
								now,
							),
					);
				const enrollment = !onRoster
					? ("needs_review" as const)
					: !form
						? ("not_enrolled" as const)
						: termForms.length === 1 &&
								form.registrationReviewStatus === "APPROVED" &&
								validClass
							? ("enrolled" as const)
							: ("needs_review" as const);
				return {
					id: student.id,
					name: formatStudentName(student, ctx.profile.studentNameFormat),
					detail: validClass
						? classroomDisplayName({
								className: classroom.name,
								departmentName: department.departmentName,
							})
						: null,
					enrollment,
					exactName:
						normalizeStudentDuplicateNameKey(student)
							.split(" ")
							.sort()
							.join(" ") === normalizedName,
				};
			})
			.sort((left, right) => Number(right.exactName) - Number(left.exactName));
	}
	if (preferEnrolled && actor.termId && actor.sessionId) {
		const enrolled = (await summarize(await query(true))).filter(
			(student) => student.enrollment === "enrolled",
		);
		if (enrolled.length) return enrolled;
	}
	return summarize(await query(false));
}

async function exactAccount(ctx: TRPCContext, schoolId: string, name?: string) {
	if (!name) return undefined;
	const matches = await ctx.db.financeStream.findMany({
		where: {
			schoolProfileId: schoolId,
			deletedAt: null,
			name: { equals: name, mode: "insensitive" },
		},
		select: { id: true },
		take: 2,
	});
	return matches.length === 1 ? matches[0]?.id : undefined;
}

async function exactClassroom(
	ctx: TRPCContext,
	actor: AssistantActor,
	name?: string,
) {
	if (!name || !actor.sessionId) return undefined;
	const matches = await ctx.db.classRoomDepartment.findMany({
		where: {
			schoolProfileId: actor.schoolId,
			deletedAt: null,
			classRoom: { schoolSessionId: actor.sessionId, deletedAt: null },
			OR: [
				{ departmentName: { equals: name, mode: "insensitive" } },
				{ classRoom: { name: { equals: name, mode: "insensitive" } } },
			],
		},
		select: { id: true },
		take: 2,
	});
	return matches.length === 1 ? matches[0]?.id : undefined;
}

function previousSchoolTerm(
	ctx: TRPCContext,
	schoolId: string,
	currentStart: Date,
) {
	return ctx.db.sessionTerm.findFirst({
		where: { schoolId, deletedAt: null, startDate: { lt: currentStart } },
		orderBy: [{ startDate: "desc" }, { id: "asc" }],
		select: {
			id: true,
			title: true,
			sessionId: true,
			session: { select: { title: true } },
		},
	});
}

async function readCollections(
	ctx: TRPCContext,
	actor: AssistantActor,
	input: z.infer<typeof collectionsQuery>,
) {
	requireFinanceReadAccess(ctx);
	const current =
		actor.termId &&
		(input.period === "previous_term" || input.period === "current_term")
			? await ctx.db.sessionTerm.findFirst({
					where: {
						id: actor.termId,
						schoolId: actor.schoolId,
						deletedAt: null,
					},
					select: {
						id: true,
						title: true,
						startDate: true,
						sessionId: true,
						session: { select: { title: true } },
					},
				})
			: null;
	const term =
		input.period === "previous_term" && current?.startDate
			? await previousSchoolTerm(ctx, actor.schoolId, current.startDate)
			: input.period === "current_term"
				? current
				: null;
	if (
		(input.period === "current_term" || input.period === "previous_term") &&
		!term
	)
		throw new Error("Select the academic term or provide a date range.");

	const today = new Intl.DateTimeFormat("en-CA", {
		timeZone: "Africa/Lagos",
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
	}).format(new Date());
	const from =
		input.period === "today"
			? today
			: input.period === "date_range"
				? input.from
				: undefined;
	const to =
		input.period === "today"
			? today
			: input.period === "date_range"
				? input.to
				: undefined;
	if (input.period === "date_range" && (!from || !to || from > to))
		throw new Error("Enter a valid start and end date.");
	const startDate = from ? new Date(`${from}T00:00:00+01:00`) : undefined;
	const endDate = to ? new Date(`${to}T00:00:00+01:00`) : undefined;
	if (endDate) endDate.setUTCDate(endDate.getUTCDate() + 1);
	if (
		startDate &&
		endDate &&
		endDate.getTime() - startDate.getTime() > 366 * 86400000
	)
		throw new Error("Choose a date range of one year or less.");

	const where = {
		schoolProfileId: actor.schoolId,
		deletedAt: null,
		status: "PAID" as const,
		...(term
			? {
					collectedSessionTermId: term.id,
					collectedSchoolSessionId: term.sessionId,
				}
			: {}),
		...(startDate && endDate
			? { paymentDate: { gte: startDate, lt: endDate } }
			: {}),
	};
	const [totals, feeTotals] = await Promise.all([
		ctx.db.financePayment.groupBy({
			by: ["payerType"],
			where,
			_sum: { amount: true },
			_count: { _all: true },
		}),
		ctx.db.$queryRaw<{ title: string; total: Prisma.Decimal }[]>(
			Prisma.sql`SELECT c.title, SUM(a.amount) AS total
				FROM "FinancePayment" p
				JOIN "FinancePaymentAllocation" a ON a."paymentId" = p.id
				JOIN "FinanceCharge" c ON c.id = a."chargeId" AND c."schoolProfileId" = p."schoolProfileId"
				WHERE p."schoolProfileId" = ${actor.schoolId} AND p."payerType" = 'STUDENT'
					AND p.status = 'PAID' AND p."deletedAt" IS NULL AND a."deletedAt" IS NULL
					${term ? Prisma.sql`AND p."collectedSessionTermId" = ${term.id} AND p."collectedSchoolSessionId" = ${term.sessionId}` : Prisma.empty}
					${startDate && endDate ? Prisma.sql`AND p."paymentDate" >= ${startDate} AND p."paymentDate" < ${endDate}` : Prisma.empty}
				GROUP BY c.title
				ORDER BY total DESC, c.title ASC LIMIT 12`,
		),
	]);
	const student = totals.find((total) => total.payerType === "STUDENT");
	const salaries = totals.find((total) => total.payerType === "STAFF");
	const expenses = totals.find((total) => total.payerType === "SCHOOL");
	return {
		period: term
			? [term.session?.title, term.title].filter(Boolean).join(" · ")
			: from === to
				? from
				: `${from} to ${to}`,
		collected: Number(student?._sum.amount ?? 0),
		studentPaymentEntries: student?._count._all ?? 0,
		salariesPaid: Number(salaries?._sum.amount ?? 0),
		expensesPaid: Number(expenses?._sum.amount ?? 0),
		collectionsByFee: feeTotals.map((fee) => ({
			fee: fee.title,
			collected: Number(fee.total),
		})),
	};
}

export function buildAccountTools(
	ctx: TRPCContext,
	actor: AssistantActor,
	conversationId: string,
	runId: string,
	assertAccess: (name: string) => Promise<void>,
	attachmentIds: readonly string[],
): ToolSet {
	async function output(name: string, data: unknown) {
		const info = assistantToolInfo(name);
		return {
			status: "success",
			toolId: name,
			toolVersion: 1,
			data,
			observedAt: new Date().toISOString(),
			sources: info ? [{ label: info.title, href: info.href }] : [],
			invalidationTags: [],
		};
	}
	async function draft(value: unknown, name: string) {
		const card = parseAccountActionCard(value);
		if (!card) throw new Error("Check the draft details before continuing.");
		if (!(card.action in moneyDraftToolNames)) return output(name, { card });
		const draftId = requestFingerprint({ runId, name, card });
		const row = await ctx.db.assistantActionProposal.upsert({
			where: { id: draftId },
			update: {},
			create: {
				id: draftId,
				schoolProfileId: actor.schoolId,
				userId: actor.userId,
				conversationId,
				runId,
				toolName: name,
				payload: jsonValue(card),
				summary: assistantToolInfo(name)?.title ?? name,
				token: crypto.randomUUID(),
				revision: "dashboard-account-action-v1",
				sessionId: actor.sessionId,
				termId: actor.termId,
				expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
			},
			select: { id: true, expiresAt: true },
		});
		return output(name, {
			card,
			draftId: row.id,
			expiresAt: row.expiresAt.toISOString(),
		});
	}
	const receipts = new Map<string, ReturnType<typeof readPaymentEvidence>>();
	const studentLookups = new Map<string, ReturnType<typeof studentMatches>>();
	let previousTermId: Promise<string> | undefined;
	async function resolvePreviousTermId(currentTermId: string) {
		const current = await ctx.db.sessionTerm.findFirst({
			where: {
				id: currentTermId,
				schoolId: actor.schoolId,
				deletedAt: null,
			},
			select: { startDate: true },
		});
		const previous = current?.startDate
			? await previousSchoolTerm(ctx, actor.schoolId, current.startDate)
			: null;
		if (!previous)
			throw new Error("No previous term was found for this workspace.");
		return previous.id;
	}
	function findStudents(name: string, preferEnrolled = true) {
		const lookupKey = `${preferEnrolled}:${words(name)
			.map((word) => word.toLocaleLowerCase())
			.join(" ")}`;
		let lookup = studentLookups.get(lookupKey);
		if (!lookup) {
			lookup = studentMatches(ctx, actor, name, preferEnrolled);
			studentLookups.set(lookupKey, lookup);
		}
		return lookup;
	}
	const canEnroll = actor.availableTools.includes("prepareStudentRegistration");
	async function prepareCollection(
		input: z.infer<typeof studentPaymentDraft>,
		classroomId?: string,
	) {
		const currentTermId = actor.termId;
		if (!currentTermId)
			throw new Error("Select an academic term before drafting a payment.");
		const requiresPrevious = input.students.some(
			({ paidForTerm }) => paidForTerm === "previous",
		);
		if (requiresPrevious)
			previousTermId ??= resolvePreviousTermId(currentTermId);
		const [matches, previousId] = await Promise.all([
			Promise.all(
				input.students.map(({ name, fee }) =>
					findStudents(name, studentFeeLabel(fee ?? "") !== "admission form"),
				),
			),
			requiresPrevious ? previousTermId : undefined,
		]);
		const { students: requested, transferTotal, ...paymentDetails } = input;
		const first = requested[0];
		if (
			canEnroll &&
			first &&
			requested.length <= 10 &&
			requested.every(
				(line) =>
					line.name === first.name &&
					(!line.paidForTerm || line.paidForTerm === "current"),
			) &&
			requested.some(
				(line) => studentFeeLabel(line.fee ?? "") === "admission form",
			) &&
			(transferTotal === undefined ||
				Math.round(transferTotal * 100) ===
					requested.reduce(
						(sum, line) => sum + Math.round(line.amount * 100),
						0,
					)) &&
			matches.every((group) => group.length === 0)
		) {
			await assertAccess("prepareStudentRegistration");
			return draft(
				{
					action: "register_student",
					name: first.name,
					classroomId,
					admissionType: "NEW_ADMISSION",
					fees: requested.map((line) => ({
						name: line.fee || "Tuition",
						amount: line.amount,
					})),
					...paymentDetails,
				},
				"prepareStudentRegistration",
			);
		}
		const termIds = {
			current: currentTermId,
			previous: previousId,
			other: undefined,
		};
		const students = requested.map((student) => {
			const paidForTerm = student.paidForTerm ?? "current";
			return { ...student, paidForTerm, paidForTermId: termIds[paidForTerm] };
		});
		return draft(
			{
				action: "student_payment",
				...input,
				students,
				matches,
				canEnroll,
				classroomId,
			},
			"prepareStudentCollection",
		);
	}
	const tools = {
		readPaymentEvidence: tool({
			description:
				"Transcribe printed bank-transfer evidence from one attachment in this conversation. Use this first when the user shares a receipt. It does not verify that funds cleared or record a payment.",
			inputSchema: z
				.object({ attachmentId: z.string().min(1).max(191) })
				.strict(),
			execute: async ({ attachmentId }, { abortSignal }) => {
				await assertAccess("readPaymentEvidence");
				if (!attachmentIds.includes(attachmentId))
					return output("readPaymentEvidence", {
						available: false,
						reason: "Choose a receipt attachment from the current chat.",
					});
				let pending = receipts.get(attachmentId);
				if (!pending) {
					if (receipts.size >= 2)
						return output("readPaymentEvidence", {
							available: false,
							reason: "Only two receipts can be read per turn.",
						});
					pending = readPaymentEvidence(
						ctx,
						actor,
						conversationId,
						attachmentId,
						abortSignal,
					);
					receipts.set(attachmentId, pending);
				}
				return output("readPaymentEvidence", await pending);
			},
		}),
		prepareStudentCollection: tool({
			description:
				"Look up each student and prepare payment review, including name and amount alone or admission form fees. Use the explicit fee label, such as Admission form or Tuition. A single unmatched admission payment opens registration. Tuition needs an explicit enrollment choice for a student without a record. Pass one allocation per student, fee, and term. Set paidForTerm to previous for last term or other for an explicitly named different historical term. The fee term defaults to current. Pass transfer total, receipt date, method, and bank reference when known. If the split is unknown, ask. This only prepares a draft.",
			inputSchema: studentPaymentDraft,
			execute: async (input) => {
				await assertAccess("prepareStudentCollection");
				return prepareCollection(input);
			},
		}),
		prepareStaffSalary: tool({
			description:
				"Find one staff member and open a salary review. For several salaries, call once per person. Pass salaryStatus unpaid only when explicitly described as unpaid or still owed. Paid, including an omitted status, means a paid entry after approval. Use salaryMode existing to settle an existing current-term salary, or one_off for a new salary. Otherwise the review can offer both. This tool only prepares a draft.",
			inputSchema: salaryDraft,
			execute: async (input) => {
				await assertAccess("prepareStaffSalary");
				const staff = await ctx.db.staffProfile.findMany({
					where: {
						schoolProfileId: actor.schoolId,
						deletedAt: null,
						AND: words(input.name).map((contains) => ({
							name: { contains, mode: "insensitive" },
						})),
					},
					orderBy: [{ name: "asc" }, { id: "asc" }],
					take: matchLimit,
					select: { id: true, name: true, title: true },
				});
				return draft(
					{
						action: "staff_payment",
						...input,
						salaryStatus: input.salaryStatus ?? "paid",
						matches: staff.map((row) => ({
							id: row.id,
							name: row.name,
							detail: row.title,
						})),
					},
					"prepareStaffSalary",
				);
			},
		}),
		prepareAccountTransfer: tool({
			description:
				"Open an editable bookkeeping transfer form for two existing school accounts. Allow the user to pick unspecified accounts. No bank transfer is sent.",
			inputSchema: transferDraft,
			execute: async (input) => {
				await assertAccess("prepareAccountTransfer");
				const [fromId, toId] = await Promise.all([
					exactAccount(ctx, actor.schoolId, input.from),
					exactAccount(ctx, actor.schoolId, input.to),
				]);
				return draft(
					{ action: "transfer", ...input, fromId, toId },
					"prepareAccountTransfer",
				);
			},
		}),
		prepareStudentRegistration: tool({
			description:
				"Prepare an explicit student registration or an enrollment request with class details. Checks for an existing student first. Pass givenName and surname only when the user made the distinction clear, plus any stated classroom and fees. Use prepareStudentCollection for a name and amount with no explicit registration or classroom request.",
			inputSchema: registrationDraft,
			execute: async (input) => {
				await assertAccess("prepareStudentRegistration");
				// Roles without finance access register the student; payments stay with finance staff.
				const fees = actor.availableTools.includes("prepareStudentCollection")
					? input.fees
					: [];
				if (fees.length) await assertAccess("prepareStudentCollection");
				const [classroomId, matches] = await Promise.all([
					exactClassroom(ctx, actor, input.classroom),
					findStudents(
						input.name,
						!fees.some(
							(fee) => studentFeeLabel(fee.name) === "admission form",
						),
					),
				]);
				if (matches.length && fees.length)
					return prepareCollection(
						{
							students: fees.map(({ name, amount }) => ({
								name: input.name,
								fee: name,
								amount,
							})),
							method: input.method,
							date: input.date,
							reference: input.reference,
						},
						classroomId,
					);
				return draft(
					{
						action: "register_student",
						...input,
						fees,
						classroomId,
						matches,
					},
					"prepareStudentRegistration",
				);
			},
		}),
		prepareStudentCorrection: tool({
			description:
				"Open existing student information for a name correction. Use the original name for lookup and only include corrected name fields the user specified. A name correction never creates a second payment.",
			inputSchema: correctionDraft,
			execute: async (input) => {
				await assertAccess("prepareStudentCorrection");
				return draft(
					{
						action: "correct_student",
						...input,
						matches: await findStudents(input.name, false),
					},
					"prepareStudentCorrection",
				);
			},
		}),
		preparePaymentCorrection: tool({
			description:
				"Find a recorded student fee payment or staff salary payment and open a correction review. Use for a wrong amount (amount = what was recorded, newAmount = what it should be), a wrong date (date = recorded date, newDate = right date), or a duplicate or mistaken payment to cancel (change reverse, with reason). Pass the recorded amount and date when the user states them, as YYYY-MM-DD. Never edits the ledger: approval reverses the original entry and posts a corrected one. If several payments match, the review lists them all: tell the user to choose one in the review instead of asking them to pick in chat. This only prepares a draft.",
			inputSchema: paymentCorrectionDraft,
			execute: async (raw) => {
				await assertAccess("preparePaymentCorrection");
				const input = paymentCorrectionDraft.parse(raw);
				return draft(
					{
						action: "payment_correction",
						...input,
						matches: await findCorrectablePayments(ctx, actor, input),
					},
					"preparePaymentCorrection",
				);
			},
		}),
		prepareSchoolExpense: tool({
			description:
				"Prepare a review for general school spending that is not salary, such as chalk, repairs, fuel or a plumber. Pass purpose (what it was for), payee when named, amount, date as YYYY-MM-DD (resolve words like today or Monday against the current date), category purchase for things bought or service for work done, and the account only when the user names one. When the user shares a receipt, pass its receiptAttachmentId; its printed amount, date and reference fill only what the user did not state. Use prepareStaffSalary for staff pay. This only prepares a draft.",
			inputSchema: expenseDraft,
			execute: async (raw, { abortSignal }) => {
				await assertAccess("prepareSchoolExpense");
				const input = expenseDraft.parse(raw);
				const attachmentId =
					input.receiptAttachmentId &&
					attachmentIds.includes(input.receiptAttachmentId)
						? input.receiptAttachmentId
						: undefined;
				let receipt: ReturnType<typeof expenseReceiptFromEvidence> | undefined;
				if (attachmentId) {
					let pending = receipts.get(attachmentId);
					if (!pending && receipts.size < 2) {
						pending = readPaymentEvidence(
							ctx,
							actor,
							conversationId,
							attachmentId,
							abortSignal,
						);
						receipts.set(attachmentId, pending);
					}
					const [evidence, file] = await Promise.all([
						pending,
						ctx.db.assistantAttachment.findFirst({
							where: {
								id: attachmentId,
								conversationId,
								schoolProfileId: actor.schoolId,
								userId: actor.userId,
								deletedAt: null,
							},
							select: { name: true },
						}),
					]);
					receipt = expenseReceiptFromEvidence(
						attachmentId,
						file?.name ?? null,
						evidence ?? {
							available: false,
							reason: "Only two receipts can be read per turn.",
						},
					);
				}
				return draft(
					await prepareSchoolExpenseCard(
						ctx,
						actor,
						{ ...input, receiptAttachmentId: attachmentId },
						receipt,
					),
					"prepareSchoolExpense",
				);
			},
		}),
		readSchoolCollections: tool({
			description:
				"Read recorded collections and spending for today, the selected term, the previous term, or an explicit date range. Always use this tool for totals; chat history is not the ledger.",
			inputSchema: collectionsQuery,
			execute: async (input) => {
				await assertAccess("readSchoolCollections");
				return output(
					"readSchoolCollections",
					await readCollections(ctx, actor, input),
				);
			},
		}),
		readOutstandingFees: tool({
			description:
				"List students who still owe fees, with each student's outstanding amount, class totals and an overall total computed from the fee ledger. Filter by term (current by default, previous, named with termName, or all), by classroom name exactly as written including any arm letter, and by fee name such as Tuition or a fee type. Use this for who owes, defaulters or debtors. Only the largest balances are listed; totals cover every match. The chat shows the result as a card with the full list, so reply with a short summary instead of repeating the rows.",
			inputSchema: outstandingFeesQuery,
			execute: async (input) => {
				await assertAccess("readOutstandingFees");
				return output(
					"readOutstandingFees",
					await readOutstandingFees(ctx, actor, input),
				);
			},
		}),
	} satisfies ToolSet;
	return Object.fromEntries(
		Object.entries(tools).filter(
			([name]) =>
				actor.availableTools.includes(name) &&
				(name !== "readPaymentEvidence" || attachmentIds.length > 0),
		),
	);
}
