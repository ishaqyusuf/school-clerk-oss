import { z } from "zod";

const id = z.string().min(1).max(191);
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD.");

/** Statuses the dashboard attendance form records; absent and late take a remark. */
export const attendanceDraftStatuses = ["PRESENT", "ABSENT", "LATE"] as const;
export const attendanceDraftStatus = z.enum(attendanceDraftStatuses);
export type AttendanceDraftStatus = z.infer<typeof attendanceDraftStatus>;
/** Statuses already-recorded attendance can hold. */
export const recordedAttendanceStatus = z.enum([
	...attendanceDraftStatuses,
	"EXCUSED",
	"LEAVE",
]);
export type RecordedAttendanceStatus = z.infer<typeof recordedAttendanceStatus>;

/** Model input: a class, a day, and the students who were not simply present. */
export const attendanceDraftInput = z
	.object({
		classroom: z
			.string()
			.trim()
			.max(120)
			.optional()
			.describe(
				"Classroom display name as said, e.g. Primary 2. Omit only when the teacher has one class.",
			),
		date: isoDate
			.optional()
			.describe("Explicit attendance day as YYYY-MM-DD. Omit for today."),
		daysAgo: z
			.number()
			.int()
			.min(0)
			.max(14)
			.optional()
			.describe("Relative day when no date is given: 1 for yesterday."),
		exceptions: z
			.array(
				z
					.object({
						name: z.string().trim().min(1).max(120),
						status: attendanceDraftStatus.exclude(["PRESENT"]),
						note: z.string().trim().max(200).optional(),
					})
					.strict(),
			)
			.max(60)
			.describe(
				"Only students who were not present: absent or late. Put a reason such as Sick in note. Everyone else is present.",
			),
	})
	.strict();

const rosterStudent = z.object({ id, name: z.string().max(200) }).strict();

export const attendanceDraftCard = z
	.object({
		action: z.literal("record_attendance"),
		classroom: z.object({ id, name: z.string().max(200) }).strict(),
		date: isoDate,
		title: z.string().max(120),
		/** Active roster on that day; ids are StudentTermForm ids. */
		roster: z.array(rosterStudent).max(300),
		exceptions: z
			.array(
				z
					.object({
						name: z.string().max(120),
						status: attendanceDraftStatus,
						note: z.string().max(200).optional(),
						/** Roster students the name could mean: none, one, or a namesake choice. */
						matches: z.array(rosterStudent).max(12),
					})
					.strict(),
			)
			.max(60),
		/** Attendance already recorded for this class and day, if any. */
		existing: z
			.object({
				id,
				revision: z.number().int().min(1),
				title: z.string().max(200),
				statuses: z
					.array(z.object({ id, status: recordedAttendanceStatus }).strict())
					.max(300),
			})
			.strict()
			.nullable(),
	})
	.strict();
export type AttendanceDraftCard = z.infer<typeof attendanceDraftCard>;

export function parseAttendanceDraftCard(value: unknown) {
	const result = attendanceDraftCard.safeParse(value);
	return result.success ? result.data : null;
}

export const attendanceDraftSubmission = z
	.object({
		draftId: id,
		statuses: z
			.array(
				z
					.object({
						id,
						status: attendanceDraftStatus,
						comment: z.string().trim().max(200).optional(),
					})
					.strict(),
			)
			.min(1)
			.max(300),
		/** Set when the operator confirmed replacing recorded attendance. */
		replace: z
			.object({ attendanceId: id, revision: z.number().int().min(1) })
			.strict()
			.optional(),
	})
	.strict();
export type AttendanceDraftSubmission = z.infer<
	typeof attendanceDraftSubmission
>;

/** The statuses a draft starts with: everyone present, uniquely matched exceptions applied. */
export function initialAttendanceStatuses(card: AttendanceDraftCard) {
	const statuses = new Map<string, AttendanceDraftStatus>(
		card.roster.map((student) => [student.id, "PRESENT"]),
	);
	for (const exception of card.exceptions) {
		const [only, ...others] = exception.matches;
		if (only && !others.length) statuses.set(only.id, exception.status);
	}
	return statuses;
}

export type AttendanceDifference = {
	id: string;
	name: string;
	before: RecordedAttendanceStatus | null;
	after: AttendanceDraftStatus;
};

/** Students whose status differs from attendance already recorded for the day. */
export function attendanceDifferences(
	card: Pick<AttendanceDraftCard, "roster" | "existing">,
	statuses: ReadonlyMap<string, AttendanceDraftStatus>,
): AttendanceDifference[] {
	if (!card.existing) return [];
	const before = new Map<string, RecordedAttendanceStatus>(
		card.existing.statuses.map((row) => [row.id, row.status]),
	);
	return card.roster.flatMap((student) => {
		const after = statuses.get(student.id);
		const previous = before.get(student.id) ?? null;
		return after && after !== previous
			? [{ id: student.id, name: student.name, before: previous, after }]
			: [];
	});
}

export function countAttendanceStatuses(
	statuses: Iterable<AttendanceDraftStatus>,
) {
	const counts = Object.fromEntries(
		attendanceDraftStatuses.map((status) => [status, 0]),
	) as Record<AttendanceDraftStatus, number>;
	for (const status of statuses) counts[status] += 1;
	return counts;
}
