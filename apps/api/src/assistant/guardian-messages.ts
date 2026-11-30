import {
	type GuardianMessageChannel,
	type GuardianMessage,
	type GuardianMessageKind,
	type GuardianMessageSkip,
	type GuardianMessagesCard,
	type GuardianMessagesInput,
	type GuardianMessagesResult,
	type OutstandingFeesQuery,
	assistantToolInfo,
	guardianMessageBatchLimit,
	guardianMessageHourlyLimit,
	guardianMessagesCard,
	guardianMessagesInput,
	type guardianMessagesSendInput,
	guardianMessagesToolName,
	guardianSkipLabels,
	maskEmail,
} from "@school-clerk/ai/contracts";
import { Prisma, completeAssistantMutation } from "@school-clerk/db";
import {
	hasAssistantConversationAccess,
	jsonValue,
	requestFingerprint,
} from "@school-clerk/db/assistant";
import { classroomDisplayName } from "@school-clerk/utils";
import {
	getEmailDeliveryMode,
	getEmailDeliveryRoutes,
} from "@school-clerk/utils/envs";
import { formatStudentName } from "@school-clerk/utils/student-name";
import { TRPCError } from "@trpc/server";
import { type ToolSet, tool } from "ai";
import type { z } from "zod";
import { sendEmail } from "../lib/notifications";
import type { TRPCContext } from "../trpc/init";
import { type AssistantActor, resolveAssistantActor } from "./actor";
import {
	feeFilterSql,
	labelMatches,
	readOutstandingFees,
	resolveTerm,
} from "./outstanding-fees";

const draftRevision = "guardian-messages-v1";
const unpaidStatuses = ["PENDING", "PARTIALLY_PAID"] as const;
const nameMatchLimit = 6;
const receiptLookbackDays = 400;

/* ------------------------------------------------------------------ */
/* Channels: email is wired; SMS and WhatsApp are a disabled seam.     */
/* ------------------------------------------------------------------ */

export type GuardianOutgoing = {
	to: string;
	subject: string;
	body: string;
	schoolName: string;
};

export type GuardianDeliveryOutcome = {
	status: "sent" | "dry_run" | "failed";
	transport: "provider" | "qa" | "console" | "blocked";
	error?: string;
};

export type GuardianTransport = {
	channel: GuardianMessageChannel;
	available: boolean;
	reason: string | null;
	deliver?: (message: GuardianOutgoing) => Promise<GuardianDeliveryOutcome>;
};

const escapeHtml = (value: string) =>
	value.replace(
		/[&<>"']/g,
		(c) =>
			({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
				c
			] as string,
	);

export function messageHtml(body: string) {
	return body
		.split(/\n{2,}/)
		.map((part) => `<p>${escapeHtml(part).replace(/\n/g, "<br/>")}</p>`)
		.join("");
}

/**
 * Email goes through the shared Resend boundary, which already captures mail
 * to the console outside production and reroutes QA domains. Outside
 * production a real (non-QA) address is never handed to the provider.
 */
export const emailTransport: GuardianTransport = {
	channel: "email",
	available: true,
	reason: null,
	async deliver(message) {
		let route: ReturnType<typeof getEmailDeliveryRoutes>[number] | undefined;
		try {
			[route] = getEmailDeliveryRoutes(message.to);
		} catch (error) {
			return {
				status: "failed",
				transport: "blocked",
				error: error instanceof Error ? error.message : "Address rejected",
			};
		}
		if (!route)
			return { status: "failed", transport: "blocked", error: "No address" };
		if (route.transport === "console") {
			console.info("[guardian-messages] dry run", {
				subject: message.subject,
			});
			return { status: "dry_run", transport: "console" };
		}
		if (process.env.NODE_ENV !== "production" && !route.qaRouted) {
			console.info("[guardian-messages] non-QA address held outside production");
			return { status: "dry_run", transport: "blocked" };
		}
		const ok = await sendEmail({
			to: message.to,
			subject: message.subject,
			html: messageHtml(message.body),
			schoolName: message.schoolName,
		});
		return ok
			? { status: "sent", transport: route.qaRouted ? "qa" : "provider" }
			: { status: "failed", transport: "provider", error: "Provider rejected" };
	},
};

/** No SMS/WhatsApp provider is configured. Connecting one fills `deliver`. */
export const guardianTransports: Record<
	GuardianTransport["channel"],
	GuardianTransport
> = {
	email: emailTransport,
	sms: {
		channel: "sms",
		available: false,
		reason: "No SMS provider is connected.",
	},
	whatsapp: {
		channel: "whatsapp",
		available: false,
		reason: "No WhatsApp provider is connected.",
	},
};

export function channelStatuses(
	transports: Record<string, GuardianTransport> = guardianTransports,
) {
	return Object.values(transports).map(({ channel, available, reason }) => ({
		channel,
		available,
		reason,
	}));
}

/** True when email is captured by the console sink instead of a provider. */
export function isEmailDryRun() {
	try {
		return getEmailDeliveryMode() === "console";
	} catch {
		return true;
	}
}

/* ------------------------------------------------------------------ */
/* Pure planning: compose, dedupe, partition, rate limit.              */
/* ------------------------------------------------------------------ */

export function lagosDay(now = new Date()) {
	return new Intl.DateTimeFormat("en-CA", {
		timeZone: "Africa/Lagos",
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
	}).format(now);
}

/** Reminders: once per guardian, student and Lagos day. Receipts: once per payment. */
export function dedupeKey(input: {
	kind: GuardianMessageKind;
	guardianId: string;
	studentId: string;
	paymentId?: string | null;
	day: string;
}) {
	return input.kind === "payment_receipt"
		? `payment_receipt:${input.guardianId}:${input.paymentId}`
		: `fee_reminder:${input.guardianId}:${input.studentId}:${input.day}`;
}

const naira = (amount: number) =>
	`₦${amount.toLocaleString("en-NG", { maximumFractionDigits: 2 })}`;

export type MessageTarget = {
	studentId: string;
	studentName: string;
	classroom: string | null;
	amount: number;
	fees: string[];
	payment?: {
		id: string;
		paidAt: string;
		method: string | null;
		reference: string | null;
	};
};

export function composeMessage(input: {
	kind: GuardianMessageKind;
	guardianName: string;
	school: string;
	term: string | null;
	note: string | null;
	target: MessageTarget;
}) {
	const { target } = input;
	const who = target.classroom
		? `${target.studentName} (${target.classroom})`
		: target.studentName;
	const note = input.note ? `\n\n${input.note}` : "";
	if (input.kind === "payment_receipt") {
		const paid = target.payment;
		const details = [
			`Amount: ${naira(target.amount)}`,
			paid ? `Date: ${paid.paidAt}` : null,
			paid?.method ? `Method: ${paid.method}` : null,
			paid?.reference ? `Reference: ${paid.reference}` : null,
			target.fees.length ? `For: ${target.fees.join(", ")}` : null,
		]
			.filter(Boolean)
			.join("\n");
		return {
			subject: `Payment received for ${target.studentName} · ${input.school}`,
			body: `Dear ${input.guardianName},\n\nWe have received a payment for ${who}.\n\n${details}${note}\n\nThank you,\n${input.school}`,
		};
	}
	const fees = target.fees.length ? ` (${target.fees.join(", ")})` : "";
	const term = input.term ? ` for ${input.term}` : "";
	return {
		subject: `Fee reminder for ${target.studentName} · ${input.school}`,
		body: `Dear ${input.guardianName},\n\nThis is a friendly reminder that ${who} has an outstanding balance of ${naira(target.amount)}${term}${fees}.\n\nPlease make the payment at your earliest convenience, or contact the school office if you have already paid.${note}\n\nThank you,\n${input.school}`,
	};
}

export type GuardianContact = {
	guardianId: string;
	guardianName: string;
	relation: string | null;
	email: string | null;
};

const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const usableEmail = (value: string | null | undefined) =>
	value && emailPattern.test(value.trim()) ? value.trim() : null;

/** One message per guardian and student; students without a reachable guardian are skipped. */
export function planMessages(input: {
	kind: GuardianMessageKind;
	school: string;
	term: string | null;
	note: string | null;
	day: string;
	targets: MessageTarget[];
	guardians: Map<string, GuardianContact[]>;
	sentKeys: ReadonlySet<string>;
}) {
	const messages: GuardianMessage[] = [];
	const skipped: GuardianMessageSkip[] = [];
	for (const target of input.targets) {
		const contacts = input.guardians.get(target.studentId) ?? [];
		if (!contacts.length) {
			skipped.push({
				studentId: target.studentId,
				studentName: target.studentName,
				guardianId: null,
				guardianName: null,
				reason: "no_guardian",
			});
			continue;
		}
		for (const contact of contacts) {
			const base = {
				studentId: target.studentId,
				studentName: target.studentName,
				guardianId: contact.guardianId,
				guardianName: contact.guardianName,
			};
			const email = usableEmail(contact.email);
			if (!email) {
				skipped.push({ ...base, reason: "no_contact" });
				continue;
			}
			const key = dedupeKey({
				kind: input.kind,
				guardianId: contact.guardianId,
				studentId: target.studentId,
				paymentId: target.payment?.id,
				day: input.day,
			});
			if (input.sentKeys.has(key)) {
				skipped.push({ ...base, reason: "already_sent" });
				continue;
			}
			if (messages.some((message) => message.key === key)) continue;
			messages.push({
				key,
				guardianId: contact.guardianId,
				guardianName: contact.guardianName,
				relation: contact.relation,
				address: maskEmail(email),
				studentId: target.studentId,
				studentName: target.studentName,
				classroom: target.classroom,
				amount: target.amount,
				fees: target.fees.slice(0, 8),
				paymentId: target.payment?.id ?? null,
				paidAt: target.payment?.paidAt ?? null,
				method: target.payment?.method ?? null,
				reference: target.payment?.reference ?? null,
				...composeMessage({
					kind: input.kind,
					guardianName: contact.guardianName,
					school: input.school,
					term: input.term,
					note: input.note,
					target,
				}),
			});
		}
	}
	return {
		messages: messages.slice(0, guardianMessageBatchLimit),
		skipped: skipped.slice(0, guardianMessageBatchLimit * 2),
		truncated: messages.length > guardianMessageBatchLimit,
	};
}

export type SendPlanItem = GuardianMessage & { to: string; dedupeKey: string };

/**
 * Decide, at approval time, what actually goes out. Contacts and balances are
 * re-read live; the draft's addresses and amounts are never trusted.
 */
export function partitionForSend(input: {
	kind: GuardianMessageKind;
	card: Pick<GuardianMessagesCard, "messages" | "school" | "term" | "note">;
	day: string;
	exclude: ReadonlySet<string>;
	liveContacts: Map<string, GuardianContact>;
	liveDue: Map<string, { amount: number; fees: string[] }> | null;
	takenKeys: ReadonlySet<string>;
}) {
	const send: SendPlanItem[] = [];
	const skipped: (GuardianMessageSkip & { key: string })[] = [];
	for (const message of input.card.messages) {
		const skip = (reason: GuardianMessageSkip["reason"]) =>
			skipped.push({
				key: message.key,
				studentId: message.studentId,
				studentName: message.studentName,
				guardianId: message.guardianId,
				guardianName: message.guardianName,
				reason,
			});
		if (input.exclude.has(message.key)) {
			skip("excluded");
			continue;
		}
		const contact = input.liveContacts.get(
			`${message.guardianId}:${message.studentId}`,
		);
		const to = usableEmail(contact?.email);
		if (!contact || !to) {
			skip("no_contact");
			continue;
		}
		const key = dedupeKey({
			kind: input.kind,
			guardianId: message.guardianId,
			studentId: message.studentId,
			paymentId: message.paymentId,
			day: input.day,
		});
		if (input.takenKeys.has(key) || send.some((item) => item.dedupeKey === key)) {
			skip("already_sent");
			continue;
		}
		let target: MessageTarget = {
			studentId: message.studentId,
			studentName: message.studentName,
			classroom: message.classroom,
			amount: message.amount,
			fees: message.fees,
			payment:
				message.paymentId && message.paidAt
					? {
							id: message.paymentId,
							paidAt: message.paidAt,
							method: message.method,
							reference: message.reference,
						}
					: undefined,
		};
		if (input.kind === "fee_reminder" && input.liveDue) {
			const due = input.liveDue.get(message.studentId);
			if (!due || due.amount <= 0) {
				skip("settled");
				continue;
			}
			target = { ...target, amount: due.amount, fees: due.fees };
		}
		const composed = composeMessage({
			kind: input.kind,
			guardianName: contact.guardianName,
			school: input.card.school,
			term: input.card.term,
			note: input.card.note,
			target,
		});
		send.push({
			...message,
			...composed,
			amount: target.amount,
			fees: target.fees,
			guardianName: contact.guardianName,
			to,
			dedupeKey: key,
		});
	}
	return { send, skipped };
}

export function rateLimitError(sentLastHour: number, batch: number) {
	if (batch > guardianMessageBatchLimit)
		return `A batch can message at most ${guardianMessageBatchLimit} guardians.`;
	if (sentLastHour + batch > guardianMessageHourlyLimit)
		return `This school can send at most ${guardianMessageHourlyLimit} guardian messages an hour (${sentLastHour} sent in the last hour). Try again later or send a smaller batch.`;
	return null;
}

/* ------------------------------------------------------------------ */
/* Database reads.                                                     */
/* ------------------------------------------------------------------ */

type Db = TRPCContext["db"];

async function guardianContacts(
	db: Db,
	schoolId: string,
	studentIds: string[],
	guardianIds?: string[],
) {
	if (!studentIds.length) return [];
	const rows = await db.studentGuardians.findMany({
		where: {
			studentId: { in: studentIds },
			deletedAt: null,
			...(guardianIds ? { guardiansId: { in: guardianIds } } : {}),
			guardian: { schoolProfileId: schoolId, deletedAt: null },
		},
		orderBy: [{ createdAt: "asc" }, { id: "asc" }],
		take: guardianMessageBatchLimit * 4,
		select: {
			relation: true,
			studentId: true,
			guardian: {
				select: {
					id: true,
					name: true,
					user: { select: { email: true, deletedAt: true } },
				},
			},
		},
	});
	return rows.map((row) => ({
		studentId: row.studentId,
		guardianId: row.guardian.id,
		guardianName: row.guardian.name,
		relation: row.relation,
		email:
			row.guardian.user && !row.guardian.user.deletedAt
				? row.guardian.user.email
				: null,
	}));
}

type DueScope = GuardianMessagesCard["scope"];

async function dueByStudent(
	db: Db,
	schoolId: string,
	scope: DueScope,
	studentIds: string[],
) {
	const due = new Map<string, { amount: number; fees: string[] }>();
	if (!studentIds.length) return due;
	const rows = await db.$queryRaw<
		{ sid: string; due: Prisma.Decimal; fees: string[] }[]
	>(Prisma.sql`SELECT c."studentId" AS sid, SUM(c.amount - c."amountPaid") AS due,
			(ARRAY_AGG(DISTINCT c.title))[1:6] AS fees
		FROM "FinanceCharge" c
		LEFT JOIN "FinanceItem" i ON i.id = c."itemId"
		WHERE c."schoolProfileId" = ${schoolId}
			AND c."deletedAt" IS NULL
			AND c."payerType" = 'STUDENT'
			AND c."studentId" IN (${Prisma.join(studentIds)})
			AND c.status::text IN (${Prisma.join([...unpaidStatuses])})
			AND c.amount > c."amountPaid"
			${scope.termId ? Prisma.sql`AND c."sessionTermId" = ${scope.termId}` : Prisma.empty}
			${feeFilterSql({
				fee: scope.fee ?? undefined,
				feeType: (scope.feeType ?? undefined) as OutstandingFeesQuery["feeType"],
			})}
		GROUP BY c."studentId"`);
	for (const row of rows)
		due.set(row.sid, { amount: Number(row.due), fees: row.fees ?? [] });
	return due;
}

async function resolveStudents(
	ctx: TRPCContext,
	actor: AssistantActor,
	refs: { studentId?: string; name?: string }[],
) {
	const found: { id: string; name: string }[] = [];
	const unresolved: string[] = [];
	const ambiguous: { name: string; matches: string[] }[] = [];
	const select = {
		id: true,
		name: true,
		surname: true,
		otherName: true,
	} as const;
	const format = (row: {
		name: string | null;
		surname: string | null;
		otherName: string | null;
	}) => formatStudentName(row, ctx.profile.studentNameFormat);
	for (const ref of refs) {
		if (ref.studentId) {
			const row = await ctx.db.students.findFirst({
				where: { id: ref.studentId, schoolProfileId: actor.schoolId, deletedAt: null },
				select,
			});
			if (row) found.push({ id: row.id, name: format(row) });
			else unresolved.push(ref.name ?? ref.studentId);
			continue;
		}
		const name = ref.name ?? "";
		const words = name.trim().split(/\s+/).filter(Boolean).slice(0, 6);
		const rows = await ctx.db.students.findMany({
			where: {
				schoolProfileId: actor.schoolId,
				deletedAt: null,
				AND: words.map((contains) => ({
					OR: [
						{ name: { contains, mode: "insensitive" as const } },
						{ surname: { contains, mode: "insensitive" as const } },
						{ otherName: { contains, mode: "insensitive" as const } },
					],
				})),
			},
			take: nameMatchLimit,
			orderBy: [{ name: "asc" }, { id: "asc" }],
			select,
		});
		const named = rows.map((row) => ({ id: row.id, name: format(row) }));
		const exact = named.filter((row) => labelMatches(row.name, name));
		const matches = exact.length ? exact : named;
		if (matches.length === 1 && matches[0]) found.push(matches[0]);
		else if (!matches.length) unresolved.push(name);
		else ambiguous.push({ name, matches: matches.map((row) => row.name) });
	}
	return { found, unresolved, ambiguous };
}

async function currentClassrooms(
	ctx: TRPCContext,
	actor: AssistantActor,
	studentIds: string[],
) {
	const rooms = new Map<string, string>();
	if (!actor.termId || !studentIds.length) return rooms;
	const forms = await ctx.db.studentTermForm.findMany({
		where: {
			schoolProfileId: actor.schoolId,
			sessionTermId: actor.termId,
			studentId: { in: studentIds },
			deletedAt: null,
		},
		take: studentIds.length * 2,
		select: {
			studentId: true,
			classroomDepartment: {
				select: { departmentName: true, classRoom: { select: { name: true } } },
			},
		},
	});
	for (const form of forms)
		if (form.studentId && form.classroomDepartment)
			rooms.set(
				form.studentId,
				classroomDisplayName({
					className: form.classroomDepartment.classRoom?.name,
					departmentName: form.classroomDepartment.departmentName,
				}),
			);
	return rooms;
}

async function sentKeysFor(db: Db, schoolId: string, keys: string[]) {
	if (!keys.length) return new Set<string>();
	const rows = await db.guardianMessageDelivery.findMany({
		where: { schoolProfileId: schoolId, dedupeKey: { in: keys } },
		select: { dedupeKey: true },
	});
	return new Set(rows.map((row) => row.dedupeKey));
}

type Blocked = { blocked: true; message: string; choices?: string[] };

export async function prepareGuardianMessages(
	ctx: TRPCContext,
	actor: AssistantActor,
	input: GuardianMessagesInput,
): Promise<Blocked | { card: GuardianMessagesCard }> {
	const school = await ctx.db.schoolProfile.findFirst({
		where: { id: actor.schoolId },
		select: { name: true },
	});
	const schoolName = school?.name ?? "School";
	const day = lagosDay();
	let targets: MessageTarget[] = [];
	let unresolved: string[] = [];
	let truncated = false;
	let term: string | null = null;
	let scope: DueScope = { termId: null, fee: null, feeType: null };

	if (input.kind === "payment_receipt") {
		if (!input.payment)
			return { blocked: true, message: "Which student's payment is this receipt for?" };
		const resolved = await resolveStudents(ctx, actor, [input.payment.student]);
		const ambiguous = resolved.ambiguous[0];
		if (ambiguous)
			return {
				blocked: true,
				message: `More than one student matches ${ambiguous.name}. Which one?`,
				choices: ambiguous.matches,
			};
		const student = resolved.found[0];
		if (!student)
			return { blocked: true, message: "No student matched that name." };
		const since = new Date(Date.now() - receiptLookbackDays * 86_400_000);
		const day0 = input.payment.date ? new Date(`${input.payment.date}T00:00:00+01:00`) : null;
		const payment = await ctx.db.financePayment.findFirst({
			where: {
				schoolProfileId: actor.schoolId,
				studentId: student.id,
				payerType: "STUDENT",
				status: "PAID",
				cancelledAt: null,
				deletedAt: null,
				...(input.payment.amount ? { amount: input.payment.amount } : {}),
				paymentDate: day0
					? { gte: day0, lt: new Date(day0.getTime() + 86_400_000) }
					: { gte: since },
			},
			orderBy: [{ paymentDate: "desc" }, { id: "desc" }],
			select: {
				id: true,
				amount: true,
				paymentDate: true,
				method: true,
				reference: true,
				allocations: {
					where: { deletedAt: null },
					take: 8,
					select: { charge: { select: { title: true } } },
				},
			},
		});
		if (!payment)
			return {
				blocked: true,
				message: `No recorded payment for ${student.name} matched. Record the payment first, or give its amount and date.`,
			};
		const rooms = await currentClassrooms(ctx, actor, [student.id]);
		targets = [
			{
				studentId: student.id,
				studentName: student.name,
				classroom: rooms.get(student.id) ?? null,
				amount: Number(payment.amount),
				fees: [
					...new Set(payment.allocations.map((row) => row.charge.title)),
				],
				payment: {
					id: payment.id,
					paidAt: lagosDay(payment.paymentDate),
					method: payment.method,
					reference: payment.reference,
				},
			},
		];
	} else {
		const query = input.owing ?? { term: "current" as const };
		const resolvedTerm = await resolveTerm(ctx, actor, query);
		term = resolvedTerm?.label ?? null;
		scope = {
			termId: resolvedTerm?.id ?? null,
			fee: query.fee ?? null,
			feeType: query.feeType ?? null,
		};
		if (input.students?.length) {
			const resolved = await resolveStudents(ctx, actor, input.students);
			const ambiguous = resolved.ambiguous[0];
			if (ambiguous)
				return {
					blocked: true,
					message: `More than one student matches ${ambiguous.name}. Which one?`,
					choices: ambiguous.matches,
				};
			unresolved = resolved.unresolved;
			const ids = resolved.found.map((row) => row.id);
			const [due, rooms] = await Promise.all([
				dueByStudent(ctx.db, actor.schoolId, scope, ids),
				currentClassrooms(ctx, actor, ids),
			]);
			targets = resolved.found.flatMap((student) => {
				const owed = due.get(student.id);
				if (!owed || owed.amount <= 0) {
					unresolved.push(`${student.name} (nothing owed)`);
					return [];
				}
				return [
					{
						studentId: student.id,
						studentName: student.name,
						classroom: rooms.get(student.id) ?? null,
						amount: owed.amount,
						fees: owed.fees,
					},
				];
			});
		} else if (input.owing) {
			const owing = await readOutstandingFees(ctx, actor, input.owing);
			truncated = owing.truncated;
			const seen = new Map<string, MessageTarget>();
			for (const row of owing.students) {
				const existing = seen.get(row.studentId);
				if (existing) existing.amount += row.outstanding;
				else
					seen.set(row.studentId, {
						studentId: row.studentId,
						studentName: row.name,
						classroom: row.classroom === "No class" ? null : row.classroom,
						amount: row.outstanding,
						fees: row.fees,
					});
			}
			targets = [...seen.values()];
		} else {
			return {
				blocked: true,
				message:
					"Who should be reminded? Name the students, or describe a who-owes list such as everyone owing tuition in a class.",
			};
		}
		if (!targets.length)
			return {
				blocked: true,
				message: unresolved.length
					? `Nobody to remind: ${unresolved.join(", ")}.`
					: "Nobody on that list owes anything.",
			};
	}

	const contacts = await guardianContacts(
		ctx.db,
		actor.schoolId,
		targets.map((target) => target.studentId),
	);
	const guardians = new Map<string, GuardianContact[]>();
	for (const contact of contacts) {
		const list = guardians.get(contact.studentId) ?? [];
		list.push(contact);
		guardians.set(contact.studentId, list);
	}
	const candidateKeys = contacts.map((contact) =>
		dedupeKey({
			kind: input.kind,
			guardianId: contact.guardianId,
			studentId: contact.studentId,
			paymentId: targets.find((t) => t.studentId === contact.studentId)?.payment?.id,
			day,
		}),
	);
	const sentKeys = await sentKeysFor(ctx.db, actor.schoolId, candidateKeys);
	const planned = planMessages({
		kind: input.kind,
		school: schoolName,
		term,
		note: input.note ?? null,
		day,
		targets,
		guardians,
		sentKeys,
	});
	const card = guardianMessagesCard.parse({
		action: "guardian_messages",
		kind: input.kind,
		channel: "email",
		channels: channelStatuses(),
		school: schoolName,
		term,
		scope,
		note: input.note ?? null,
		messages: planned.messages,
		skipped: planned.skipped,
		unresolved: unresolved.slice(0, 40),
		truncated: truncated || planned.truncated,
		dryRun: isEmailDryRun(),
	});
	return { card };
}

export function buildGuardianMessageTools(
	ctx: TRPCContext,
	actor: AssistantActor,
	conversationId: string,
	runId: string,
	assertAccess: (name: string) => Promise<void>,
): ToolSet {
	if (!actor.availableTools.includes(guardianMessagesToolName)) return {};
	const info = assistantToolInfo(guardianMessagesToolName);
	const sources = info ? [{ label: info.title, href: info.href }] : [];
	return {
		[guardianMessagesToolName]: tool({
			description:
				"Prepare messages to guardians for the operator to approve: a fee reminder for named students or for everyone on a who-owes list (same filters as readOutstandingFees, e.g. everyone owing tuition in JSS 1), or a payment receipt for a recorded student payment. Messages go by email to the guardian's linked account; SMS and WhatsApp are not connected. Guardians without an email are skipped and listed. Nothing is sent until the operator approves the batch in the review card; never say messages were sent. Call this tool for every request to message guardians, including repeats: it checks what was already sent today, which the conversation does not show. Never describe a batch as prepared, approved or unapproved without calling it.",
			inputSchema: guardianMessagesInput,
			execute: async (input) => {
				await assertAccess(guardianMessagesToolName);
				const prepared = await prepareGuardianMessages(ctx, actor, input);
				const base = {
					toolId: guardianMessagesToolName,
					toolVersion: 1,
					observedAt: new Date().toISOString(),
					sources,
					invalidationTags: [],
				};
				if ("blocked" in prepared)
					return { ...base, status: "denied", data: prepared };
				const { card } = prepared;
				const draftId = requestFingerprint({
					runId,
					name: guardianMessagesToolName,
					card,
				});
				const label =
					card.kind === "payment_receipt" ? "Payment receipt" : "Fee reminder";
				const row = await ctx.db.assistantActionProposal.upsert({
					where: { id: draftId },
					update: {},
					create: {
						id: draftId,
						schoolProfileId: actor.schoolId,
						userId: actor.userId,
						conversationId,
						runId,
						toolName: guardianMessagesToolName,
						payload: jsonValue(card),
						summary: `${label} · ${card.messages.length} guardians`,
						token: crypto.randomUUID(),
						revision: draftRevision,
						sessionId: actor.sessionId,
						termId: actor.termId,
						expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
					},
					select: { id: true, expiresAt: true },
				});
				const counts = (reason: string) =>
					card.skipped.filter((row) => row.reason === reason).length;
				return {
					...base,
					status: "success",
					data: {
						guardianMessages: card,
						draftId: row.id,
						expiresAt: row.expiresAt.toISOString(),
						recipients: card.messages.length,
						skippedNoContact: counts("no_contact") + counts("no_guardian"),
						skippedAlreadySent: counts("already_sent"),
						unresolved: card.unresolved,
						awaitingApproval: true,
					},
				};
			},
		}),
	};
}

/* ------------------------------------------------------------------ */
/* Approval: claim → deliver → receipt.                                */
/* ------------------------------------------------------------------ */

export type SendDeps = {
	transports: Record<string, GuardianTransport>;
	now: () => Date;
	resolveActor: (ctx: TRPCContext) => Promise<AssistantSendActor>;
	hasAccess: typeof hasAssistantConversationAccess;
};
type AssistantSendActor = Pick<
	AssistantActor,
	"schoolId" | "userId" | "userName" | "sessionId" | "termId" | "availableTools"
>;
const defaultSendDeps: SendDeps = {
	transports: guardianTransports,
	now: () => new Date(),
	resolveActor: (ctx) => resolveAssistantActor(ctx),
	hasAccess: hasAssistantConversationAccess,
};

export async function sendGuardianMessages(
	ctx: TRPCContext,
	input: z.infer<typeof guardianMessagesSendInput>,
	overrides: Partial<SendDeps> = {},
): Promise<GuardianMessagesResult & { receipt?: unknown }> {
	const deps = { ...defaultSendDeps, ...overrides };
	const actor = await deps.resolveActor(ctx);
	if (!actor.availableTools.includes(guardianMessagesToolName))
		throw new TRPCError({ code: "FORBIDDEN" });
	const owned = {
		id: input.draftId,
		schoolProfileId: actor.schoolId,
		userId: actor.userId,
		toolName: guardianMessagesToolName,
	};
	const draft = await ctx.db.assistantActionProposal.findFirst({
		where: owned,
		select: { conversationId: true },
	});
	if (
		!draft ||
		!(await deps.hasAccess(ctx.db, actor, draft.conversationId))
	)
		throw new TRPCError({ code: "NOT_FOUND" });

	const day = lagosDay(deps.now());
	const exclude = new Set(input.exclude);

	// 1. Claim: one approval per draft, dedupe keys reserved under a school lock.
	const claim = await ctx.db.$transaction(
		async (tx) => {
			await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "AssistantActionProposal"
				WHERE "id" = ${owned.id} AND "schoolProfileId" = ${owned.schoolProfileId}
					AND "userId" = ${owned.userId} FOR UPDATE`);
			const proposal = await tx.assistantActionProposal.findFirstOrThrow({
				where: owned,
			});
			if (proposal.status === "completed")
				return {
					done: true as const,
					result: proposal.result as unknown as GuardianMessagesResult,
				};
			if (proposal.status === "sending")
				throw new TRPCError({
					code: "CONFLICT",
					message: "This batch is already being sent.",
				});
			if (proposal.status !== "pending" || proposal.expiresAt <= deps.now())
				throw new TRPCError({
					code: "CONFLICT",
					message: "This draft expired. Ask the Assistant to prepare it again.",
				});
			const card = guardianMessagesCard.parse(proposal.payload);
			const channel = deps.transports[card.channel];
			if (!channel?.available || !channel.deliver)
				throw new TRPCError({
					code: "PRECONDITION_FAILED",
					message: `${card.channel} is not connected for this school.`,
				});
			await tx.$executeRaw(
				Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${`guardian-messages:${actor.schoolId}`}))`,
			);
			const contacts = await guardianContacts(
				tx as unknown as Db,
				actor.schoolId,
				[...new Set(card.messages.map((m) => m.studentId))],
				[...new Set(card.messages.map((m) => m.guardianId))],
			);
			const liveContacts = new Map(
				contacts.map((c) => [`${c.guardianId}:${c.studentId}`, c]),
			);
			const liveDue =
				card.kind === "fee_reminder"
					? await dueByStudent(
							tx as unknown as Db,
							actor.schoolId,
							card.scope,
							[...new Set(card.messages.map((m) => m.studentId))],
						)
					: null;
			const keys = card.messages.map((m) =>
				dedupeKey({
					kind: card.kind,
					guardianId: m.guardianId,
					studentId: m.studentId,
					paymentId: m.paymentId,
					day,
				}),
			);
			const takenKeys = await sentKeysFor(tx as unknown as Db, actor.schoolId, keys);
			const plan = partitionForSend({
				kind: card.kind,
				card,
				day,
				exclude,
				liveContacts,
				liveDue,
				takenKeys,
			});
			const lastHour = await tx.guardianMessageDelivery.count({
				where: {
					schoolProfileId: actor.schoolId,
					createdAt: { gte: new Date(deps.now().getTime() - 3_600_000) },
					status: { not: "failed" },
				},
			});
			const limited = rateLimitError(lastHour, plan.send.length);
			if (limited)
				throw new TRPCError({ code: "TOO_MANY_REQUESTS", message: limited });
			const rows = plan.send.map((item) => ({
				id: crypto.randomUUID(),
				item,
			}));
			if (rows.length)
				await tx.guardianMessageDelivery.createMany({
					data: rows.map(({ id, item }) => ({
						id,
						schoolProfileId: actor.schoolId,
						proposalId: proposal.id,
						sentByUserId: actor.userId,
						kind: card.kind,
						channel: card.channel,
						dedupeKey: item.dedupeKey,
						guardianId: item.guardianId,
						studentId: item.studentId,
						paymentId: item.paymentId,
						recipient: item.to,
						subject: item.subject,
					})),
				});
			await tx.assistantActionProposal.update({
				where: { id: proposal.id },
				data: { status: "sending" },
			});
			return {
				done: false as const,
				card,
				proposal,
				rows,
				skipped: plan.skipped,
				channel,
			};
		},
		{ maxWait: 10_000, timeout: 30_000 },
	);
	if (claim.done) return claim.result;
	const { card, proposal, rows, skipped, channel } = claim;

	// 2. Deliver outside the transaction; each row records its own outcome.
	const deliveries: GuardianMessagesResult["deliveries"] = [];
	let sent = 0;
	let dryRun = 0;
	let failed = 0;
	for (const { id, item } of rows) {
		let outcome: GuardianDeliveryOutcome;
		try {
			outcome = (await channel.deliver?.({
				to: item.to,
				subject: item.subject,
				body: item.body,
				schoolName: card.school,
			})) ?? { status: "failed", transport: "blocked", error: "No transport" };
		} catch (error) {
			outcome = {
				status: "failed",
				transport: "provider",
				error: error instanceof Error ? error.message : "Delivery failed",
			};
		}
		if (outcome.status === "sent") sent += 1;
		else if (outcome.status === "dry_run") dryRun += 1;
		else failed += 1;
		await ctx.db.guardianMessageDelivery.update({
			where: { id },
			data: {
				status: outcome.status,
				transport: outcome.transport,
				error: outcome.error?.slice(0, 300) ?? null,
				sentAt: outcome.status === "failed" ? null : deps.now(),
				// A failed send releases its dedupe key so a later batch may retry.
				...(outcome.status === "failed"
					? { dedupeKey: `${item.dedupeKey}:failed:${id}` }
					: {}),
			},
		});
		deliveries.push({
			key: item.key,
			guardianName: item.guardianName,
			studentName: item.studentName,
			status: outcome.status,
			reason: outcome.error ?? null,
		});
	}
	// Draft-time skips (no guardian, no email, already sent) stay in the receipt.
	const allSkipped = [
		...skipped,
		...card.skipped.map((row) => ({
			...row,
			key: `draft:${row.guardianId ?? "none"}:${row.studentId}`,
		})),
	];
	for (const skip of allSkipped)
		deliveries.push({
			key: skip.key,
			guardianName: skip.guardianName,
			studentName: skip.studentName,
			status: "skipped",
			reason: guardianSkipLabels[skip.reason],
		});
	const label = card.kind === "payment_receipt" ? "payment receipt" : "fee reminder";
	const result: GuardianMessagesResult = {
		message:
			sent + dryRun === 0
				? `No ${label}s were sent`
				: dryRun && !sent
					? `${dryRun} ${label}${dryRun === 1 ? "" : "s"} logged (dry run)`
					: `${sent + dryRun} ${label}${sent + dryRun === 1 ? "" : "s"} sent`,
		kind: card.kind,
		channel: card.channel,
		sent,
		dryRun,
		failed,
		skipped: allSkipped.length,
		deliveries,
	};

	// 3. Receipt + activity in one transaction.
	return ctx.db.$transaction(async (tx) => {
		const execution = await tx.assistantToolExecution.create({
			data: {
				schoolProfileId: actor.schoolId,
				conversationId: proposal.conversationId,
				runId: proposal.runId,
				toolName: guardianMessagesToolName,
				capability: "finance.write",
				isMutation: true,
				input: jsonValue(input),
			},
			select: { id: true },
		});
		const receipt = await completeAssistantMutation(tx, {
			executionId: execution.id,
			runId: proposal.runId,
			conversationId: proposal.conversationId,
			schoolId: actor.schoolId,
			userId: actor.userId,
			userName: actor.userName,
			toolName: guardianMessagesToolName,
			title: `Guardian ${label}s: ${result.message}`,
			description: `${result.message} by ${card.channel}. Sent ${sent}, dry run ${dryRun}, failed ${failed}, skipped ${allSkipped.length}. Recipients: ${deliveries
				.filter((row) => row.status !== "skipped")
				.map((row) => `${row.guardianName} (${row.studentName})`)
				.slice(0, 20)
				.join(", ")}${rows.length > 20 ? "…" : ""}.`,
			output: jsonValue(result) as Prisma.InputJsonObject,
		});
		const completed = { ...result, receipt };
		await tx.assistantActionProposal.update({
			where: { id: proposal.id },
			data: {
				status: "completed",
				completedAt: new Date(),
				result: jsonValue(completed),
			},
		});
		return completed;
	});
}
