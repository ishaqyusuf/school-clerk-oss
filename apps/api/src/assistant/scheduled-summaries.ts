import {
	getAllowedCapabilities,
	getAssistantAllowedRoles,
	getSchoolAiAvailableToolNames,
	isAssistantReleasedRole,
} from "@school-clerk/ai";
import {
	type Database,
	ensureNotificationContact,
	getSchoolModuleConfiguration,
} from "@school-clerk/db";
import {
	classroomDisplayName,
	formatTenantEmailFrom,
	normalizeStudentNameFormat,
} from "@school-clerk/utils";
import { getEmailDeliveryRoutes } from "@school-clerk/utils/envs";
import {
	canAccessModules,
	resolveModuleAccess,
} from "@school-clerk/utils/module-config";
import { formatStudentName } from "@school-clerk/utils/student-name";
import type { TRPCContext } from "../trpc/init";
import type { AssistantActor } from "./actor";
import {
	type CollectionTotals,
	lagosDayWindow,
	queryCollectionTotals,
} from "./collections-report";
import { owingPageHref, readOutstandingFees } from "./outstanding-fees";

/** Scheduled Assistant summaries (ADR-0111). */
export const summaryKinds = [
	"daily_collections",
	"weekly_collections",
] as const;
export type SummaryKind = (typeof summaryKinds)[number];
export const summaryTimeZones = ["Africa/Lagos"] as const;
export const defaultSummaryTimeZone = "Africa/Lagos";
export const defaultDeliveryTime = "18:00";
/** Weekly summaries go out on Fridays, the last school day. */
export const weeklyDeliveryWeekday = 5;
const topUnpaidLimit = 5;
const admissionsListLimit = 5;
const subscriptionScanLimit = 500;

export type SummarySubscription = {
	schoolProfileId: string;
	userId: string;
	kind: string;
	enabled: boolean;
	deliveryTime: string;
	timeZone: string;
	inApp: boolean;
	email: boolean;
};

// ---------------------------------------------------------------- time

const pad = (value: number) => String(value).padStart(2, "0");

/** Calendar day, minute of day and weekday (0 = Sunday) in `timeZone`. */
export function zonedClock(now: Date, timeZone = defaultSummaryTimeZone) {
	const parts = Object.fromEntries(
		new Intl.DateTimeFormat("en-US", {
			timeZone,
			year: "numeric",
			month: "2-digit",
			day: "2-digit",
			hour: "2-digit",
			minute: "2-digit",
			hourCycle: "h23",
			weekday: "short",
		})
			.formatToParts(now)
			.map((part) => [part.type, part.value]),
	);
	const weekdays = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
	return {
		day: `${parts.year}-${parts.month}-${parts.day}`,
		minutes: Number(parts.hour) * 60 + Number(parts.minute),
		weekday: weekdays.indexOf(String(parts.weekday)),
	};
}

export function parseDeliveryTime(value: string) {
	const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value);
	if (!match) throw new Error("Use a delivery time like 18:00.");
	return Number(match[1]) * 60 + Number(match[2]);
}

function shiftDay(day: string, days: number) {
	const date = new Date(`${day}T12:00:00Z`);
	date.setUTCDate(date.getUTCDate() + days);
	return date.toISOString().slice(0, 10);
}

const dayLabel = (day: string, withYear = true) =>
	new Intl.DateTimeFormat("en-GB", {
		timeZone: "UTC",
		weekday: "short",
		day: "numeric",
		month: "short",
		...(withYear ? { year: "numeric" } : {}),
	}).format(new Date(`${day}T12:00:00Z`));

export type SummaryPeriod = {
	/** Idempotency key: the school day, or the week's Monday. */
	key: string;
	from: string;
	to: string;
	label: string;
};

/** The calendar period a summary covers when generated at `now`. */
export function summaryPeriod(
	kind: SummaryKind,
	now: Date,
	timeZone = defaultSummaryTimeZone,
): SummaryPeriod {
	const { day, weekday } = zonedClock(now, timeZone);
	if (kind === "daily_collections")
		return { key: day, from: day, to: day, label: dayLabel(day) };
	const monday = shiftDay(day, -((weekday + 6) % 7));
	return {
		key: monday,
		from: monday,
		to: day,
		label: `${dayLabel(monday, false)} – ${dayLabel(day)}`,
	};
}

/** Due once the local delivery time has passed (weekly: on Fridays). */
export function isSummaryDue(
	subscription: Pick<
		SummarySubscription,
		"kind" | "deliveryTime" | "timeZone" | "enabled"
	>,
	now: Date,
) {
	if (!subscription.enabled) return false;
	if (!summaryKinds.includes(subscription.kind as SummaryKind)) return false;
	const clock = zonedClock(now, subscription.timeZone);
	if (
		subscription.kind === "weekly_collections" &&
		clock.weekday !== weeklyDeliveryWeekday
	)
		return false;
	return clock.minutes >= parseDeliveryTime(subscription.deliveryTime);
}

// ---------------------------------------------------------------- access

export type SummarySections = {
	collections: boolean;
	owing: boolean;
	admissions: boolean;
};

/**
 * Each section follows the Assistant tool that answers the same question
 * for this role: collections and who owes are finance reads, admissions
 * follow registration. Teachers get none.
 */
export function summarySectionsFor(
	availableTools: readonly string[],
): SummarySections {
	return {
		collections: availableTools.includes("readSchoolCollections"),
		owing: availableTools.includes("readOutstandingFees"),
		admissions: availableTools.includes("prepareStudentRegistration"),
	};
}

export const hasSummarySections = (sections: SummarySections) =>
	sections.collections || sections.owing || sections.admissions;

type AccessDatabase = Pick<
	Database,
	"user" | "schoolProfile" | "schoolAssistantConfig"
>;

/** Live role scope for a user without a browser session. */
export async function resolveSummaryAccess(
	db: AccessDatabase,
	input: { schoolId: string; userId: string },
) {
	const user = await db.user.findFirst({
		where: { id: input.userId, deletedAt: null },
		select: {
			id: true,
			name: true,
			email: true,
			role: true,
			saasAccountId: true,
		},
	});
	if (!user?.saasAccountId || !isAssistantReleasedRole(user.role)) return null;
	const [school, profile, config] = await Promise.all([
		getSchoolModuleConfiguration(
			db as unknown as Parameters<typeof getSchoolModuleConfiguration>[0],
			{ schoolId: input.schoolId, accountId: user.saasAccountId },
		),
		db.schoolProfile.findFirst({
			where: {
				id: input.schoolId,
				accountId: user.saasAccountId,
				deletedAt: null,
				account: { deletedAt: null, qaPurgeStartedAt: null },
			},
			select: {
				id: true,
				name: true,
				subDomain: true,
				studentNameFormat: true,
				activeSessionTermId: true,
				activeSessionTerm: { select: { id: true, sessionId: true } },
			},
		}),
		db.schoolAssistantConfig.findFirst({
			where: { schoolProfileId: input.schoolId, deletedAt: null },
		}),
	]);
	if (!school || !profile || !config?.enabled) return null;
	const access = resolveModuleAccess(school.moduleConfiguration);
	if (!canAccessModules(access, ["AI_ASSISTANT"])) return null;
	if (
		!getAssistantAllowedRoles(config).includes(
			user.role as ReturnType<typeof getAssistantAllowedRoles>[number],
		)
	)
		return null;
	const capabilities = getAllowedCapabilities({
		role: user.role,
		config,
		moduleAccess: access,
	});
	const availableTools = getSchoolAiAvailableToolNames(
		access,
		capabilities,
		user.role,
	);
	return {
		user,
		school: profile,
		availableTools,
		sections: summarySectionsFor(availableTools),
	};
}

export type SummaryAccess = NonNullable<
	Awaited<ReturnType<typeof resolveSummaryAccess>>
>;

// ---------------------------------------------------------------- content

export type SummaryContent = {
	kind: SummaryKind;
	periodKey: string;
	periodLabel: string;
	schoolName: string;
	role: string;
	sections: SummarySections;
	collections: CollectionTotals | null;
	admissions: {
		/** New and unclassified enrollments; returning students are separate. */
		count: number;
		newAdmissions: number;
		returning: number;
		students: { name: string; classroom: string }[];
	} | null;
	owing: {
		term: string;
		totalOutstanding: number;
		studentCount: number;
		top: { name: string; classroom: string; outstanding: number }[];
		href: string;
	} | null;
	/** Why a section the role may see is empty (e.g. no active term). */
	notes: string[];
};

type ContentDatabase = Pick<
	Database,
	| "financePayment"
	| "$queryRaw"
	| "studentTermForm"
	| "sessionTerm"
	| "classRoomDepartment"
>;

export async function buildSummaryContent(
	db: ContentDatabase,
	access: SummaryAccess,
	kind: SummaryKind,
	period: SummaryPeriod,
): Promise<SummaryContent> {
	const { school, user, sections } = access;
	const window = lagosDayWindow(period.from, period.to);
	const notes: string[] = [];
	const studentNameFormat = normalizeStudentNameFormat(
		school.studentNameFormat,
	);

	const collections = sections.collections
		? await queryCollectionTotals(db, school.id, window)
		: null;

	let owing: SummaryContent["owing"] = null;
	if (sections.owing) {
		const term = school.activeSessionTerm;
		if (!term) notes.push("Set the school's active term to see who owes.");
		else {
			// The who-owes report reads only the database, role and name format.
			const ctx = {
				db,
				currentUser: { role: user.role },
				profile: { studentNameFormat },
			} as unknown as TRPCContext;
			const actor = {
				schoolId: school.id,
				termId: term.id,
				sessionId: term.sessionId,
			} as AssistantActor;
			const result = await readOutstandingFees(ctx, actor, {
				term: "current",
			});
			owing = {
				term: result.term,
				totalOutstanding: result.totalOutstanding,
				studentCount: result.studentCount,
				top: result.students.slice(0, topUnpaidLimit).map((student) => ({
					name: student.name,
					classroom: student.classroom,
					outstanding: student.outstanding,
				})),
				href: result.href,
			};
		}
	}

	let admissions: SummaryContent["admissions"] = null;
	if (sections.admissions) {
		const where = {
			schoolProfileId: school.id,
			deletedAt: null,
			registrationReviewStatus: { not: "REJECTED" as const },
			createdAt: { gte: window.startDate, lt: window.endDate },
		};
		const [byType, forms] = await Promise.all([
			db.studentTermForm.groupBy({
				by: ["admissionType"],
				where,
				_count: { _all: true },
			}),
			db.studentTermForm.findMany({
				where: { ...where, admissionType: { not: "RETURNING" as const } },
				orderBy: [{ createdAt: "asc" }, { id: "asc" }],
				take: admissionsListLimit,
				select: {
					student: { select: { name: true, surname: true, otherName: true } },
					classroomDepartment: {
						select: {
							departmentName: true,
							classRoom: { select: { name: true } },
						},
					},
				},
			}),
		]);
		const count = (type?: string) =>
			byType
				.filter((row) => !type || row.admissionType === type)
				.reduce((sum, row) => sum + row._count._all, 0);
		// Returning students re-enrolled for a term are not admissions.
		admissions = {
			count: count() - count("RETURNING"),
			newAdmissions: count("NEW_ADMISSION"),
			returning: count("RETURNING"),
			students: forms.map((form) => ({
				name: form.student
					? formatStudentName(form.student, studentNameFormat)
					: "Student",
				classroom:
					classroomDisplayName({
						className: form.classroomDepartment?.classRoom?.name,
						departmentName: form.classroomDepartment?.departmentName,
					}) || "No class",
			})),
		};
	}

	return {
		kind,
		periodKey: period.key,
		periodLabel: period.label,
		schoolName: school.name ?? "Your school",
		role: user.role ?? "Staff",
		sections,
		collections,
		admissions,
		owing,
		notes,
	};
}

// ---------------------------------------------------------------- rendering

export const formatNaira = (amount: number) =>
	`₦${new Intl.NumberFormat("en-NG", { maximumFractionDigits: 2 }).format(amount)}`;

const plural = (count: number, one: string, many = `${one}s`) =>
	`${count} ${count === 1 ? one : many}`;

export const summaryLink = (kind: SummaryKind, periodKey: string) =>
	`/assistant?summary=${kind}&period=${periodKey}`;

/** In-app notification: headline + one line (Workshop direction 02). */
export function renderSummaryNotification(content: SummaryContent) {
	const scope = content.kind === "weekly_collections" ? "This week" : "Today";
	const scopeLower = scope.toLowerCase();
	const parts: string[] = [];
	let title: string;
	const { collections, admissions, owing } = content;
	if (collections) {
		title = collections.collected
			? `${scope}'s collections: ${formatNaira(collections.collected)}`
			: `No payments recorded ${scopeLower}`;
		if (collections.collectionsByFee.length)
			parts.push(plural(collections.collectionsByFee.length, "fee"));
		parts.push(`Staff ${formatNaira(collections.salariesPaid)}`);
		parts.push(`Spent ${formatNaira(collections.expensesPaid)}`);
	} else if (admissions) {
		title = admissions.count
			? `${scope}'s admissions: ${admissions.count}`
			: `No new admissions ${scopeLower}`;
	} else title = `${scope}'s summary`;
	if (admissions && collections)
		parts.push(plural(admissions.count, "admission"));
	if (admissions && !collections && admissions.returning)
		parts.push(`${admissions.returning} returning re-enrolled`);
	if (owing) parts.push(`Owing ${formatNaira(owing.totalOutstanding)}`);
	return {
		title,
		body: parts.join(" · ") || content.periodLabel,
		link: summaryLink(content.kind, content.periodKey),
	};
}

const escapeHtml = (value: string) =>
	value.replace(
		/[&<>"']/g,
		(char) =>
			({
				"&": "&amp;",
				"<": "&lt;",
				">": "&gt;",
				'"': "&quot;",
				"'": "&#39;",
			})[char] ?? char,
	);

/** The settings card name (Workshop direction 02). */
export function summaryTitle(
	content: Pick<SummaryContent, "kind" | "sections">,
) {
	const money = content.sections.collections || content.sections.owing;
	if (content.kind === "weekly_collections")
		return money ? "This week" : "This week's admissions";
	return money ? "Daily collections" : "Daily admissions";
}

const clockLabel = (time: string) => {
	const minutes = parseDeliveryTime(time);
	return `${Math.floor(minutes / 60) % 12 || 12}:${pad(minutes % 60)} ${minutes < 720 ? "am" : "pm"}`;
};

/** Email: headline, stat tiles, by-fee bars, admissions, top unpaid. */
export function renderSummaryEmail(
	content: SummaryContent,
	options: { dashboardOrigin: string; deliveryTime?: string },
) {
	const notification = renderSummaryNotification(content);
	const e = escapeHtml;
	const font =
		"font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;";
	const muted = "color:#64748b;";
	const section = (title: string, body: string) =>
		`<tr><td style="padding:20px 24px 0;"><div style="${font}font-size:13px;font-weight:600;color:#0f172a;margin:0 0 8px;">${e(title)}</div>${body}</td></tr>`;
	const row = (left: string, right: string, sub = "") =>
		`<tr><td style="${font}font-size:13px;color:#0f172a;padding:6px 0;border-bottom:1px solid #f1f5f9;">${left}${sub ? `<div style="${font}font-size:12px;${muted}">${sub}</div>` : ""}</td><td align="right" style="${font}font-size:13px;color:#0f172a;padding:6px 0;border-bottom:1px solid #f1f5f9;white-space:nowrap;">${right}</td></tr>`;
	const table = (rows: string) =>
		`<table role="presentation" width="100%" cellpadding="0" cellspacing="0">${rows}</table>`;
	const blocks: string[] = [];
	const { collections, admissions, owing } = content;

	if (collections) {
		const tile = (label: string, value: number) =>
			`<td width="33%" style="padding:0 4px;"><div style="border:1px solid #e2e8f0;border-radius:10px;padding:10px 12px;"><div style="${font}font-size:12px;${muted}">${label}</div><div style="${font}font-size:16px;font-weight:600;color:#0f172a;margin-top:2px;">${e(formatNaira(value))}</div></div></td>`;
		blocks.push(
			`<tr><td style="padding:16px 20px 0;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>${tile("Collected", collections.collected)}${tile("Staff paid", collections.salariesPaid)}${tile("Spent", collections.expensesPaid)}</tr></table></td></tr>`,
		);
		const fees = collections.collectionsByFee.slice(0, 5);
		const top = fees[0]?.collected || 1;
		blocks.push(
			section(
				"By fee",
				fees.length
					? table(
							fees
								.map((fee) =>
									row(
										`${e(fee.fee)}<div style="height:4px;background:#e2e8f0;border-radius:2px;margin-top:4px;"><div style="height:4px;width:${Math.max(4, Math.round((fee.collected / top) * 100))}%;background:#0f766e;border-radius:2px;"></div></div>`,
										e(formatNaira(fee.collected)),
									),
								)
								.join(""),
						)
					: `<div style="${font}font-size:13px;${muted}">No payments recorded.</div>`,
			),
		);
	}
	if (admissions)
		blocks.push(
			section(
				`New admissions · ${admissions.count}`,
				(admissions.students.length
					? table(
							admissions.students
								.map((student) => row(e(student.name), e(student.classroom)))
								.join("") +
								(admissions.count > admissions.students.length
									? row(
											`<span style="${muted}">and ${admissions.count - admissions.students.length} more</span>`,
											"",
										)
									: ""),
						)
					: `<div style="${font}font-size:13px;${muted}">No new admissions.</div>`) +
					(admissions.returning
						? `<div style="${font}font-size:12px;${muted}margin-top:8px;">${plural(admissions.returning, "returning student")} re-enrolled.</div>`
						: ""),
			),
		);
	if (owing)
		blocks.push(
			section(
				"Top unpaid balances",
				`${table(
					owing.top
						.map((student) =>
							row(
								e(student.name),
								e(formatNaira(student.outstanding)),
								e(student.classroom),
							),
						)
						.join(""),
				)}<div style="${font}font-size:13px;color:#0f172a;margin-top:10px;">${e(formatNaira(owing.totalOutstanding))} outstanding across ${plural(owing.studentCount, "student")} · <bdi>${e(owing.term)}</bdi></div><div style="margin-top:12px;"><a href="${e(options.dashboardOrigin + owing.href)}" style="${font}display:inline-block;font-size:13px;font-weight:600;color:#ffffff;background:#0f172a;border-radius:8px;padding:8px 14px;text-decoration:none;">See who owes</a></div>`,
			),
		);
	for (const note of content.notes)
		blocks.push(
			`<tr><td style="padding:12px 24px 0;${font}font-size:12px;${muted}">${e(note)}</td></tr>`,
		);

	const html = `<!doctype html><html><body style="margin:0;background:#f8fafc;padding:24px 0;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center"><table role="presentation" width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;background:#ffffff;border:1px solid #e2e8f0;border-radius:14px;">
<tr><td style="padding:24px 24px 0;"><div style="${font}font-size:12px;${muted}">${e(content.schoolName)} · ${e(content.periodLabel)}</div><div style="${font}font-size:22px;font-weight:700;color:#0f172a;margin-top:6px;">${e(notification.title)}</div>${notification.body ? `<div style="${font}font-size:13px;${muted}margin-top:4px;">${e(notification.body)}</div>` : ""}</td></tr>
${blocks.join("\n")}
<tr><td style="padding:24px;${font}font-size:12px;${muted}">You get this because you turned on ${e(summaryTitle(content))}${options.deliveryTime ? ` (${e(clockLabel(options.deliveryTime))} WAT)` : ""} in the Assistant → Summaries. <a href="${e(`${options.dashboardOrigin}/assistant?summaries=1`)}" style="color:#64748b;">Manage summaries</a><br>School Clerk · ${e(content.schoolName)}</td></tr>
</table></td></tr></table></body></html>`;
	return {
		subject: `${content.schoolName}: ${notification.title}`,
		html,
	};
}

// ---------------------------------------------------------------- delivery

export type SummaryEmailResult = "sent" | "console" | "blocked" | "failed";
export type SummaryEmailSender = (input: {
	to: string;
	subject: string;
	html: string;
	schoolName: string;
}) => Promise<SummaryEmailResult>;

/** Resend delivery through the shared routing (console locally, QA routes). */
export const sendSummaryEmail: SummaryEmailSender = async ({
	to,
	subject,
	html,
	schoolName,
}) => {
	let route: ReturnType<typeof getEmailDeliveryRoutes>[number] | undefined;
	try {
		[route] = getEmailDeliveryRoutes(to);
	} catch {
		return "blocked";
	}
	if (!route) return "blocked";
	if (route.transport === "console") {
		console.info("[assistant-summary] email captured by console delivery", {
			recipient: route.originalRecipient,
			subject,
		});
		return "console";
	}
	const apiKey = process.env.RESEND_API_KEY;
	if (!apiKey) return "failed";
	const response = await fetch("https://api.resend.com/emails", {
		method: "POST",
		headers: {
			Authorization: `Bearer ${apiKey}`,
			"Content-Type": "application/json",
		},
		body: JSON.stringify({
			from: formatTenantEmailFrom({
				defaultEmail: "notifications@school-clerk.com",
				fallbackFrom: process.env.RESEND_FROM_EMAIL,
				fallbackName: "School Clerk Notifications",
				schoolName,
			}),
			to: [route.recipient],
			subject: route.qaRouted
				? `[QA: ${route.originalRecipient}] ${subject}`
				: subject,
			html,
		}),
	});
	return response.ok ? "sent" : "failed";
};

export function dashboardOriginFor(subDomain: string | null) {
	const root = (
		process.env.APP_ROOT_DOMAIN ??
		process.env.NEXT_PUBLIC_APP_URL ??
		"school-clerk.com"
	)
		.replace(/^https?:\/\//, "")
		.replace(/\/+$/, "");
	if (process.env.NODE_ENV === "production")
		return `https://dashboard.${subDomain}.${root.replace(/^dashboard\./, "")}`;
	return `https://${subDomain}.${root}`;
}

type DeliveryDatabase = AccessDatabase &
	ContentDatabase &
	Pick<
		Database,
		"assistantSummaryDelivery" | "notification" | "notificationContact"
	>;

export type SummaryDeliveryOutcome =
	| { status: "sent"; deliveryId: string; emailStatus: string | null }
	| { status: "duplicate" }
	| { status: "skipped"; reason: "no_access" | "no_sections" | "no_channel" }
	| { status: "failed"; deliveryId: string; error: string };

const isUniqueViolation = (error: unknown) =>
	typeof error === "object" &&
	error !== null &&
	(error as { code?: string }).code === "P2002";

/**
 * Delivers one summary. The delivery row is claimed first with a unique
 * (school, user, kind, period) key, so overlapping or repeated runs send at
 * most one summary per period. A failed claim can be retried by a later run.
 * Previews use a per-minute key and never block the scheduled summary.
 */
export async function deliverSummary(
	db: DeliveryDatabase,
	subscription: SummarySubscription,
	options: {
		now?: Date;
		preview?: boolean;
		sendEmail?: SummaryEmailSender;
	} = {},
): Promise<SummaryDeliveryOutcome> {
	const now = options.now ?? new Date();
	const kind = subscription.kind as SummaryKind;
	if (!summaryKinds.includes(kind))
		return { status: "skipped", reason: "no_sections" };
	if (!subscription.inApp && !subscription.email)
		return { status: "skipped", reason: "no_channel" };
	const period = summaryPeriod(kind, now, subscription.timeZone);
	const clock = zonedClock(now, subscription.timeZone);
	const periodKey = options.preview
		? `preview-${clock.day}T${pad(Math.floor(clock.minutes / 60))}:${pad(clock.minutes % 60)}`
		: period.key;
	const key = {
		schoolProfileId: subscription.schoolProfileId,
		userId: subscription.userId,
		kind,
		periodKey,
	};
	if (
		await db.assistantSummaryDelivery.findFirst({
			where: { ...key, status: { not: "failed" } },
			select: { id: true },
		})
	)
		return { status: "duplicate" };
	const access = await resolveSummaryAccess(db, {
		schoolId: subscription.schoolProfileId,
		userId: subscription.userId,
	});
	if (!access) return { status: "skipped", reason: "no_access" };
	if (!hasSummarySections(access.sections))
		return { status: "skipped", reason: "no_sections" };

	let deliveryId: string;
	try {
		deliveryId = (
			await db.assistantSummaryDelivery.create({
				data: { ...key, status: "claimed", preview: Boolean(options.preview) },
				select: { id: true },
			})
		).id;
	} catch (error) {
		if (!isUniqueViolation(error)) throw error;
		const retry = await db.assistantSummaryDelivery.updateMany({
			where: { ...key, status: "failed" },
			data: { status: "claimed", error: null },
		});
		if (!retry.count) return { status: "duplicate" };
		const claimed = await db.assistantSummaryDelivery.findFirstOrThrow({
			where: key,
			select: { id: true },
		});
		deliveryId = claimed.id;
	}

	try {
		// Links and reads use the delivery key (previews have their own).
		const content = {
			...(await buildSummaryContent(db, access, kind, period)),
			periodKey,
		};
		const notification = renderSummaryNotification(content);
		let notificationId: string | null = null;
		if (subscription.inApp) {
			const recipient = await ensureNotificationContact(db, {
				role: "user",
				schoolProfileId: access.school.id,
				userId: access.user.id,
				displayName: access.user.name,
			});
			notificationId = (
				await db.notification.create({
					data: {
						type: "assistant_summary",
						title: notification.title,
						headline: notification.title,
						body: notification.body,
						content: notification.body,
						link: notification.link,
						action: { href: notification.link, label: "Open summary" },
						schoolProfileId: access.school.id,
						userId: access.user.id,
						tags: {
							create: [
								{ tagName: "notification_type", tagValue: "assistant_summary" },
								{ tagName: "summary_kind", tagValue: kind },
							],
						},
						recipients: { create: { recipientContactId: recipient.id } },
					},
					select: { id: true },
				})
			).id;
		}
		let emailStatus: SummaryEmailResult | "skipped" | null = null;
		if (subscription.email) {
			if (!access.user.email) emailStatus = "skipped";
			else {
				const email = renderSummaryEmail(content, {
					dashboardOrigin: dashboardOriginFor(access.school.subDomain),
					deliveryTime: options.preview ? undefined : subscription.deliveryTime,
				});
				emailStatus = await (options.sendEmail ?? sendSummaryEmail)({
					to: access.user.email,
					subject: email.subject,
					html: email.html,
					schoolName: content.schoolName,
				});
			}
		}
		await db.assistantSummaryDelivery.update({
			where: { id: deliveryId },
			data: {
				status: "sent",
				notificationId,
				emailStatus,
				content: JSON.parse(JSON.stringify(content)),
				sentAt: new Date(),
			},
		});
		return { status: "sent", deliveryId, emailStatus };
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		await db.assistantSummaryDelivery.update({
			where: { id: deliveryId },
			data: { status: "failed", error: message.slice(0, 500) },
		});
		return { status: "failed", deliveryId, error: message };
	}
}

/** Sends every due summary. Called by the Trigger.dev schedule. */
export async function runDueSummaries(
	db: DeliveryDatabase & Pick<Database, "assistantSummarySubscription">,
	options: { now?: Date; sendEmail?: SummaryEmailSender } = {},
) {
	const now = options.now ?? new Date();
	const subscriptions = await db.assistantSummarySubscription.findMany({
		where: { enabled: true, deletedAt: null },
		orderBy: [{ createdAt: "asc" }, { id: "asc" }],
		take: subscriptionScanLimit,
	});
	const tally = { due: 0, sent: 0, duplicate: 0, skipped: 0, failed: 0 };
	for (const subscription of subscriptions) {
		if (!isSummaryDue(subscription, now)) continue;
		tally.due += 1;
		const outcome = await deliverSummary(db, subscription, {
			now,
			sendEmail: options.sendEmail,
		});
		tally[outcome.status] += 1;
	}
	return tally;
}
