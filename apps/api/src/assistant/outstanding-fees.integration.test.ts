import { expect, test } from "bun:test";
import { outstandingFeesQuery } from "@school-clerk/ai/contracts";
import { prisma } from "@school-clerk/db";
import type { TRPCContext } from "../trpc/init";
import type { AssistantActor } from "./actor";
import { readOutstandingFees } from "./outstanding-fees";

const enabled = process.env.ASSISTANT_DB_TEST === "1";

test.skipIf(!enabled)(
	"local database: who owes totals and filters",
	async () => {
		const host = new URL(process.env.DATABASE_URL ?? "").hostname;
		if (!["localhost", "127.0.0.1", "::1"].includes(host))
			throw new Error("Assistant integration tests require a local database");
		const prefix = `who-owes-test-${crypto.randomUUID()}`;
		const account = await prisma.saasAccount.create({
			data: { name: prefix, email: `${prefix}@example.invalid` },
		});
		const school = await prisma.schoolProfile.create({
			data: {
				name: prefix,
				slug: prefix,
				subDomain: prefix,
				accountId: account.id,
			},
		});
		const schoolProfileId = school.id;
		try {
			const session = await prisma.schoolSession.create({
				data: { schoolId: schoolProfileId, title: "1446/1448" },
			});
			const [previous, current] = await Promise.all(
				[
					["2nd Term", "2026-07-18"],
					["Third Term", "2026-11-14"],
				].map(([title, start]) =>
					prisma.sessionTerm.create({
						data: {
							schoolId: schoolProfileId,
							sessionId: session.id,
							title: title as string,
							startDate: new Date(start as string),
						},
					}),
				),
			);
			if (!previous || !current) throw new Error("Terms were not created");
			const [one, two] = await Promise.all(
				["Class One", "Class Two"].map(async (name) => {
					const room = await prisma.classRoom.create({
						data: {
							schoolProfileId,
							schoolSessionId: session.id,
							name,
						},
					});
					return prisma.classRoomDepartment.create({
						data: { schoolProfileId, classRoomsId: room.id },
					});
				}),
			);
			if (!one || !two) throw new Error("Classes were not created");
			const stream = await prisma.financeStream.create({
				data: {
					schoolProfileId,
					name: "School Fees",
					slug: "fees",
					accountType: "CREDIT",
				},
			});
			const [tuition, books] = await Promise.all(
				[
					["Basic Tuition Fee", "OTHER"],
					["Books", "BOOK"],
				].map(([name, type]) =>
					prisma.financeItem.create({
						data: {
							schoolProfileId,
							streamId: stream.id,
							name: name as string,
							type: type as "OTHER" | "BOOK",
						},
					}),
				),
			);
			const [amina, bello, chidi] = await Promise.all(
				["Amina", "Bello", "Chidi"].map((name) =>
					prisma.students.create({
						data: { schoolProfileId, name, surname: "Test", gender: "Male" },
					}),
				),
			);
			if (!tuition || !books || !amina || !bello || !chidi)
				throw new Error("Fixtures were not created");
			const sessionForm = await prisma.studentSessionForm.create({
				data: {
					schoolProfileId,
					schoolSessionId: session.id,
					studentId: chidi.id,
				},
			});
			// Chidi's class comes only from the term form, as on older charges.
			const chidiForm = await prisma.studentTermForm.create({
				data: {
					schoolProfileId,
					schoolSessionId: session.id,
					sessionTermId: current.id,
					studentSessionFormId: sessionForm.id,
					studentId: chidi.id,
					classroomDepartmentId: two.id,
				},
			});
			const charge = (
				studentId: string,
				item: { id: string; name: string },
				amount: number,
				amountPaid: number,
				status: "PENDING" | "PARTIALLY_PAID" | "PAID" | "CANCELLED",
				extra: Record<string, unknown> = {},
			) =>
				prisma.financeCharge.create({
					data: {
						schoolProfileId,
						streamId: stream.id,
						itemId: item.id,
						payerType: "STUDENT",
						studentId,
						title: item.name,
						amount,
						amountPaid,
						status,
						sessionTermId: current.id,
						schoolSessionId: session.id,
						classroomDepartmentId: one.id,
						...extra,
					},
				});
			await Promise.all([
				charge(amina.id, tuition, 6000, 0, "PENDING"),
				charge(amina.id, books, 1500, 500, "PARTIALLY_PAID"),
				charge(bello.id, tuition, 6000, 2000, "PARTIALLY_PAID"),
				charge(chidi.id, tuition, 6000, 0, "PENDING", {
					classroomDepartmentId: null,
					studentTermFormId: chidiForm.id,
				}),
				// Excluded: paid, cancelled, deleted and staff-side rows.
				charge(bello.id, books, 1500, 1500, "PAID"),
				charge(bello.id, books, 9000, 0, "CANCELLED"),
				charge(chidi.id, books, 9000, 0, "PENDING", { deletedAt: new Date() }),
				charge(amina.id, tuition, 6000, 0, "PENDING", {
					sessionTermId: previous.id,
				}),
			]);

			const ctx = {
				db: prisma,
				currentUser: { role: "Accountant" },
				profile: { schoolId: schoolProfileId },
			} as unknown as TRPCContext;
			const actor = {
				schoolId: schoolProfileId,
				sessionId: session.id,
				termId: current.id,
				userId: "accountant",
				availableTools: ["readOutstandingFees"],
			} as AssistantActor;
			const read = (input: unknown) =>
				readOutstandingFees(ctx, actor, outstandingFeesQuery.parse(input));

			const all = await read({});
			expect(all).toMatchObject({
				term: "Third Term · 1446/1448",
				totalOutstanding: 17000,
				studentCount: 3,
				chargeCount: 4,
				classCount: 2,
				truncated: false,
			});
			expect(all.classes).toEqual([
				{
					classroomId: one.id,
					name: "Class One",
					outstanding: 11000,
					studentCount: 2,
				},
				{
					classroomId: two.id,
					name: "Class Two",
					outstanding: 6000,
					studentCount: 1,
				},
			]);
			expect(
				all.students.map(({ studentId, outstanding }) => [
					studentId,
					outstanding,
				]),
			).toEqual([
				[amina.id, 7000],
				[chidi.id, 6000],
				[bello.id, 4000],
			]);

			expect((await read({ fee: "tuition" })).totalOutstanding).toBe(16000);
			expect((await read({ feeType: "BOOK" })).totalOutstanding).toBe(1000);
			const classTwo = await read({ classroom: "class two" });
			expect(classTwo).toMatchObject({
				totalOutstanding: 6000,
				studentCount: 1,
			});
			expect((await read({ term: "previous" })).totalOutstanding).toBe(6000);
			expect((await read({ term: "named", termName: "2nd term" })).term).toBe(
				"2nd Term · 1446/1448",
			);
			expect((await read({ term: "all" })).totalOutstanding).toBe(23000);
		} finally {
			await prisma.$transaction(async (tx) => {
				await tx.financeCharge.deleteMany({ where: { schoolProfileId } });
				await tx.financeItem.deleteMany({ where: { schoolProfileId } });
				await tx.financeStream.deleteMany({ where: { schoolProfileId } });
				await tx.studentTermForm.deleteMany({ where: { schoolProfileId } });
				await tx.studentSessionForm.deleteMany({ where: { schoolProfileId } });
				await tx.students.deleteMany({ where: { schoolProfileId } });
				await tx.classRoomDepartment.deleteMany({ where: { schoolProfileId } });
				await tx.classRoom.deleteMany({ where: { schoolProfileId } });
				await tx.sessionTerm.deleteMany({
					where: { schoolId: schoolProfileId },
				});
				await tx.schoolSession.deleteMany({
					where: { schoolId: schoolProfileId },
				});
				await tx.schoolProfile.delete({ where: { id: schoolProfileId } });
				await tx.saasAccount.delete({ where: { id: account.id } });
			});
		}
	},
	30000,
);
