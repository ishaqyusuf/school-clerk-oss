import {
	type OutstandingFeesQuery,
	type OutstandingFeesResult,
	outstandingFeesRowLimit,
} from "@school-clerk/ai/contracts";
import { Prisma } from "@school-clerk/db";
import { classroomDisplayName } from "@school-clerk/utils";
import { formatStudentName } from "@school-clerk/utils/student-name";
import { requireFinanceReadAccess } from "../db/queries/finance";
import type { TRPCContext } from "../trpc/init";
import type { AssistantActor } from "./actor";

/** Same owing rule as the dashboard's finance summary and owing table. */
const unpaidStatuses = ["PENDING", "PARTIALLY_PAID"] as const;
const termScanLimit = 60;
const classroomScanLimit = 200;

export const owingPageHref = "/finance/student-payments/owing";

const fold = (value: string) =>
	value
		.normalize("NFKC")
		.toLocaleLowerCase()
		.replace(/[ً-ٰٟ]/g, "")
		.replace(/[·/\\,.\-_]+/g, " ")
		.split(/\s+/)
		.filter(Boolean);

/** Every word of the query appears in the label, in any order. */
export function labelMatches(label: string, query: string) {
	const words = fold(label);
	const wanted = fold(query);
	if (!wanted.length) return false;
	return (
		wanted.every((word) => words.includes(word)) ||
		words.join(" ").includes(wanted.join(" "))
	);
}

type Term = { id: string; sessionId: string; label: string };

const termLabel = (term: {
	title: string;
	session?: { title: string | null } | null;
}) => [term.title, term.session?.title].filter(Boolean).join(" · ");

export async function resolveTerm(
	ctx: TRPCContext,
	actor: AssistantActor,
	input: OutstandingFeesQuery,
): Promise<Term | null> {
	if (input.term === "all") return null;
	const select = {
		id: true,
		title: true,
		startDate: true,
		sessionId: true,
		session: { select: { title: true } },
	} as const;
	if (input.term === "named") {
		if (!input.termName) throw new Error("Name the term to check.");
		const terms = await ctx.db.sessionTerm.findMany({
			where: { schoolId: actor.schoolId, deletedAt: null },
			orderBy: [{ startDate: "desc" }, { id: "asc" }],
			take: termScanLimit,
			select,
		});
		const name = input.termName;
		const match =
			terms.find((term) => labelMatches(termLabel(term), name)) ?? null;
		if (!match) throw new Error(`No term matched "${name}".`);
		return {
			id: match.id,
			sessionId: match.sessionId,
			label: termLabel(match),
		};
	}
	if (!actor.termId) throw new Error("Select an academic term first.");
	const current = await ctx.db.sessionTerm.findFirst({
		where: { id: actor.termId, schoolId: actor.schoolId, deletedAt: null },
		select,
	});
	if (!current) throw new Error("Select an academic term first.");
	if (input.term === "current")
		return {
			id: current.id,
			sessionId: current.sessionId,
			label: termLabel(current),
		};
	const previous = current.startDate
		? await ctx.db.sessionTerm.findFirst({
				where: {
					schoolId: actor.schoolId,
					deletedAt: null,
					startDate: { lt: current.startDate },
				},
				orderBy: [{ startDate: "desc" }, { id: "asc" }],
				select,
			})
		: null;
	if (!previous) throw new Error("No previous term was found.");
	return {
		id: previous.id,
		sessionId: previous.sessionId,
		label: termLabel(previous),
	};
}

async function resolveClassrooms(
	ctx: TRPCContext,
	actor: AssistantActor,
	name: string | undefined,
	sessionId: string | undefined,
) {
	if (!name) return null;
	const rows = await ctx.db.classRoomDepartment.findMany({
		where: {
			schoolProfileId: actor.schoolId,
			deletedAt: null,
			...(sessionId
				? { classRoom: { schoolSessionId: sessionId, deletedAt: null } }
				: {}),
		},
		orderBy: [{ departmentLevel: "asc" }, { id: "asc" }],
		take: classroomScanLimit,
		select: {
			id: true,
			departmentName: true,
			classRoom: { select: { name: true } },
		},
	});
	const labelled = rows.map((row) => ({
		id: row.id,
		label: classroomDisplayName({
			className: row.classRoom?.name,
			departmentName: row.departmentName,
		}),
		full: [row.classRoom?.name, row.departmentName].filter(Boolean).join(" "),
	}));
	const exact = labelled.filter(
		(row) =>
			fold(row.label).join(" ") === fold(name).join(" ") ||
			fold(row.full).join(" ") === fold(name).join(" "),
	);
	const matches = exact.length
		? exact
		: labelled.filter(
				(row) => labelMatches(row.full, name) || labelMatches(row.label, name),
			);
	if (!matches.length) throw new Error(`No class matched "${name}".`);
	return matches.slice(0, outstandingFeesRowLimit);
}

/** The fee clause shared by every aggregate. Tuition also matches the item type. */
export function feeFilterSql(
	input: Pick<OutstandingFeesQuery, "fee" | "feeType">,
) {
	const parts: Prisma.Sql[] = [];
	if (input.fee) {
		const pattern = `%${input.fee.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
		const byType = fold(input.fee).some((word) =>
			["tuition", "الدراسية"].includes(word),
		)
			? Prisma.sql` OR i.type = 'TUITION_FEE'`
			: Prisma.empty;
		parts.push(
			Prisma.sql`AND (c.title ILIKE ${pattern} OR i.name ILIKE ${pattern}${byType})`,
		);
	}
	if (input.feeType)
		parts.push(Prisma.sql`AND i.type = ${input.feeType}::"FinanceItemType"`);
	return parts.length ? Prisma.join(parts, " ") : Prisma.empty;
}

export async function readOutstandingFees(
	ctx: TRPCContext,
	actor: AssistantActor,
	input: OutstandingFeesQuery,
): Promise<OutstandingFeesResult> {
	requireFinanceReadAccess(ctx);
	const term = await resolveTerm(ctx, actor, input);
	const classrooms = await resolveClassrooms(
		ctx,
		actor,
		input.classroom,
		term?.sessionId ?? actor.sessionId ?? undefined,
	);
	const classroomExpr = Prisma.sql`COALESCE(c."classroomDepartmentId", tf."classroomDepartmentId")`;
	const owing = Prisma.sql`
		SELECT c."studentId" AS sid, ${classroomExpr} AS cid, c.title,
			(c.amount - c."amountPaid") AS due
		FROM "FinanceCharge" c
		LEFT JOIN "FinanceItem" i ON i.id = c."itemId"
		LEFT JOIN "StudentTermForm" tf ON tf.id = c."studentTermFormId"
		WHERE c."schoolProfileId" = ${actor.schoolId}
			AND c."deletedAt" IS NULL
			AND c."payerType" = 'STUDENT'
			AND c."studentId" IS NOT NULL
			AND c.status::text IN (${Prisma.join([...unpaidStatuses])})
			AND c.amount > c."amountPaid"
			${term ? Prisma.sql`AND c."sessionTermId" = ${term.id}` : Prisma.empty}
			${classrooms ? Prisma.sql`AND ${classroomExpr} IN (${Prisma.join(classrooms.map(({ id }) => id))})` : Prisma.empty}
			${feeFilterSql(input)}`;
	const limit = outstandingFeesRowLimit;
	const [totals, classes, students] = await Promise.all([
		ctx.db.$queryRaw<
			{
				total: Prisma.Decimal | null;
				students: bigint;
				rows: bigint;
				charges: bigint;
				classes: bigint;
			}[]
		>(Prisma.sql`WITH owing AS (${owing})
			SELECT SUM(due) AS total, COUNT(DISTINCT sid) AS students,
				COUNT(DISTINCT sid || ':' || COALESCE(cid, '')) AS rows,
				COUNT(*) AS charges, COUNT(DISTINCT COALESCE(cid, '')) AS classes FROM owing`),
		ctx.db.$queryRaw<
			{
				cid: string | null;
				class_name: string | null;
				department_name: string | null;
				total: Prisma.Decimal;
				students: bigint;
			}[]
		>(Prisma.sql`WITH owing AS (${owing})
			SELECT o.cid, MAX(r.name) AS class_name, MAX(d."departmentName") AS department_name,
				SUM(o.due) AS total, COUNT(DISTINCT o.sid) AS students
			FROM owing o
			LEFT JOIN "ClassRoomDepartment" d ON d.id = o.cid
			LEFT JOIN "ClassRoom" r ON r.id = d."classRoomsId"
			GROUP BY o.cid
			ORDER BY MAX(d."departmentLevel") ASC NULLS LAST, MAX(r.name) ASC NULLS LAST, o.cid ASC
			LIMIT ${limit}`),
		ctx.db.$queryRaw<
			{
				sid: string;
				cid: string | null;
				name: string | null;
				surname: string | null;
				other_name: string | null;
				class_name: string | null;
				department_name: string | null;
				total: Prisma.Decimal;
				fees: string[];
			}[]
		>(Prisma.sql`WITH owing AS (${owing})
			SELECT o.sid, o.cid, MAX(s.name) AS name, MAX(s.surname) AS surname,
				MAX(s."otherName") AS other_name, MAX(r.name) AS class_name,
				MAX(d."departmentName") AS department_name, SUM(o.due) AS total,
				(ARRAY_AGG(DISTINCT o.title))[1:6] AS fees
			FROM owing o
			JOIN "Students" s ON s.id = o.sid
			LEFT JOIN "ClassRoomDepartment" d ON d.id = o.cid
			LEFT JOIN "ClassRoom" r ON r.id = d."classRoomsId"
			GROUP BY o.sid, o.cid
			ORDER BY SUM(o.due) DESC, MAX(r.name) ASC NULLS LAST, MAX(s.name) ASC, o.sid ASC
			LIMIT ${limit}`),
	]);
	const summary = totals[0];
	const studentCount = Number(summary?.students ?? 0);
	const className = (row: {
		class_name: string | null;
		department_name: string | null;
	}) =>
		classroomDisplayName({
			className: row.class_name,
			departmentName: row.department_name,
		}) || "No class";
	return {
		term: term?.label ?? "All terms",
		filters: {
			classrooms: classrooms?.map(({ label }) => label) ?? [],
			fee: input.fee ?? null,
			feeType: input.feeType ?? null,
		},
		totalOutstanding: Number(summary?.total ?? 0),
		studentCount,
		chargeCount: Number(summary?.charges ?? 0),
		classCount: Number(summary?.classes ?? 0),
		classes: classes.map((row) => ({
			classroomId: row.cid,
			name: className(row),
			outstanding: Number(row.total),
			studentCount: Number(row.students),
		})),
		students: students.map((row) => ({
			studentId: row.sid,
			name: formatStudentName(
				{ name: row.name, surname: row.surname, otherName: row.other_name },
				ctx.profile.studentNameFormat,
			),
			classroomId: row.cid,
			classroom: className(row),
			outstanding: Number(row.total),
			fees: row.fees ?? [],
		})),
		truncated: students.length < Number(summary?.rows ?? 0),
		href: owingPageHref,
	};
}
