import { type Database, Prisma } from "@school-clerk/db";

export type CollectionsWindow = {
	term?: { id: string; sessionId: string } | null;
	/** Inclusive start instant. */
	startDate?: Date;
	/** Exclusive end instant. */
	endDate?: Date;
};

export type CollectionTotals = {
	collected: number;
	studentPaymentEntries: number;
	salariesPaid: number;
	expensesPaid: number;
	collectionsByFee: { fee: string; collected: number }[];
};

/**
 * Lagos calendar days (UTC+01:00, no daylight saving) as ledger instants.
 * `to` is inclusive; the returned end is the following midnight.
 */
export function lagosDayWindow(from: string, to: string) {
	const startDate = new Date(`${from}T00:00:00+01:00`);
	const endDate = new Date(`${to}T00:00:00+01:00`);
	endDate.setUTCDate(endDate.getUTCDate() + 1);
	return { startDate, endDate };
}

/**
 * The Assistant's collection report: paid student collections by fee, staff
 * payments and school spending from the finance ledger. Shared by the
 * `readSchoolCollections` tool and scheduled summaries.
 */
export async function queryCollectionTotals(
	db: Pick<Database, "financePayment" | "$queryRaw">,
	schoolId: string,
	{ term, startDate, endDate }: CollectionsWindow,
): Promise<CollectionTotals> {
	const where = {
		schoolProfileId: schoolId,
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
		db.financePayment.groupBy({
			by: ["payerType"],
			where,
			_sum: { amount: true },
			_count: { _all: true },
		}),
		db.$queryRaw<{ title: string; total: Prisma.Decimal }[]>(
			Prisma.sql`SELECT c.title, SUM(a.amount) AS total
				FROM "FinancePayment" p
				JOIN "FinancePaymentAllocation" a ON a."paymentId" = p.id
				JOIN "FinanceCharge" c ON c.id = a."chargeId" AND c."schoolProfileId" = p."schoolProfileId"
				WHERE p."schoolProfileId" = ${schoolId} AND p."payerType" = 'STUDENT'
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
