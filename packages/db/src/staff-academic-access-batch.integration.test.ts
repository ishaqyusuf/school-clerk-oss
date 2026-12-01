import { expect, test } from "bun:test";
import { prisma } from "./prisma";
import { resolveStaffAcademicAccess } from "./staff-academic-access";
import { resolveStaffTermProfileAccess } from "./staff-academic-access-batch";

test.skipIf(process.env.STAFF_ACCESS_DB_TEST !== "1")(
	"bulk access matches individual grants across staff, sessions, terms and schools",
	async () => {
		if (
			!["localhost", "127.0.0.1"].includes(
				new URL(process.env.DATABASE_URL!).hostname,
			)
		) {
			throw new Error("This test requires a local PostgreSQL database.");
		}
		const rollback = new Error("roll back access fixtures");
		await expect(
			prisma.$transaction(async (db) => {
				const prefix = crypto.randomUUID();
				const id = (suffix: string) => `${prefix}-${suffix}`;
				const schools = ["ours", "other"];
				const account = await db.saasAccount.create({
					data: { name: prefix, email: id("account@example.invalid") },
				});
				await db.schoolProfile.createMany({
					data: schools.map((school) => ({
						id: id(school),
						name: school,
						slug: id(school),
						subDomain: id(school),
						accountId: account.id,
					})),
				});
				for (const school of schools) {
					const years = school === "ours" ? ["year", "past"] : ["foreign"];
					for (const year of years) {
						await db.schoolSession.create({
							data: { id: id(year), title: year, schoolId: id(school) },
						});
						await db.sessionTerm.create({
							data: {
								id: id(year + "-term"),
								title: year,
								sessionId: id(year),
								schoolId: id(school),
							},
						});
						const classes = year === "year" ? ["A", "B", "empty"] : [year];
						for (const room of classes) {
							await db.classRoom.create({
								data: {
									id: id("class-" + room),
									name: room,
									schoolSessionId: id(year),
									schoolProfileId: id(school),
								},
							});
							await db.classRoomDepartment.create({
								data: {
									id: id(room),
									classRoomsId: id("class-" + room),
									schoolProfileId: id(school),
								},
							});
						}
					}
				}
				for (const subject of ["math", "art"]) {
					await db.subject.create({
						data: {
							id: id(subject),
							title: subject,
							schoolProfileId: id("ours"),
						},
					});
					for (const room of ["A", "B", "past", "foreign"]) {
						const year = ["A", "B"].includes(room) ? "year" : room;
						await db.departmentSubject.create({
							data: {
								id: id(room + subject),
								subjectId: id(subject),
								classRoomDepartmentId: id(room),
								sessionTermId: id(year + "-term"),
							},
						});
					}
				}
				const staff = ["whole", "limited", "none", "foreign-staff"];
				await db.staffProfile.createMany({
					data: staff.map((name) => ({
						id: id(name),
						name,
						schoolProfileId: id(name === "foreign-staff" ? "other" : "ours"),
					})),
				});
				const profiles: [string, string][] = [
					["whole", "year"],
					["limited", "year"],
					["limited", "past"],
					["none", "year"],
					["foreign-staff", "foreign"],
				];
				await db.staffTermProfile.createMany({
					data: profiles.map(([name, year]) => ({
						id: id(name + year),
						staffProfileId: id(name),
						schoolSessionId: id(year),
						sessionTermId: id(year + "-term"),
					})),
				});
				await db.staffAcademicAccessGrant.createMany({
					data: [
						{
							staffTermProfileId: id("wholeyear"),
							scope: "CLASS",
							classRoomId: id("class-A"),
						},
						{
							staffTermProfileId: id("wholeyear"),
							scope: "DEPARTMENT",
							classRoomDepartmentId: id("empty"),
						},
						{
							staffTermProfileId: id("limitedyear"),
							scope: "CLASS_SUBJECT",
							classRoomId: id("class-A"),
							subjectId: id("math"),
						},
						{
							staffTermProfileId: id("limitedyear"),
							scope: "DEPARTMENT_SUBJECT",
							departmentSubjectId: id("Bart"),
						},
						{
							staffTermProfileId: id("limitedyear"),
							scope: "DEPARTMENT",
							classRoomDepartmentId: id("foreign"),
						},
						{
							staffTermProfileId: id("limitedyear"),
							scope: "CLASS",
							classRoomId: id("class-past"),
						},
						{
							staffTermProfileId: id("limitedyear"),
							scope: "CLASS",
							classRoomId: id("class-B"),
							deletedAt: new Date(),
						},
						{
							staffTermProfileId: id("limitedpast"),
							scope: "CLASS",
							classRoomId: id("class-past"),
						},
						{
							staffTermProfileId: id("foreign-staffforeign"),
							scope: "CLASS",
							classRoomId: id("class-foreign"),
						},
					],
				});
				await db.staffClassroomDepartmentTermProfiles.createMany({
					data: [
						{
							staffTermProfileId: id("wholeyear"),
							classRoomDepartmentId: id("B"),
							subjectAccessMode: "ALL",
						},
						{
							staffTermProfileId: id("limitedyear"),
							classRoomDepartmentId: id("empty"),
							subjectAccessMode: "SELECTED",
						},
					],
				});
				await db.staffSubject.createMany({
					data: [
						{ staffProfilesId: id("limited"), departmentSubjectId: id("Bart") },
						{
							staffProfilesId: id("limited"),
							departmentSubjectId: id("Aart"),
							deletedAt: new Date(),
						},
						{
							staffProfilesId: id("limited"),
							departmentSubjectId: id("foreignart"),
						},
					],
				});
				await db.departmentSubject.update({
					where: { id: id("Bmath") },
					data: { deletedAt: new Date() },
				});
				const duplicate = await db.staffTermProfile.create({
					data: {
						id: id("zzz-duplicate"),
						staffProfileId: id("none"),
						schoolSessionId: id("year"),
						sessionTermId: id("year-term"),
					},
				});
				await db.staffAcademicAccessGrant.create({
					data: {
						staffTermProfileId: duplicate.id,
						scope: "CLASS",
						classRoomId: id("class-A"),
					},
				});
				const profileIds = profiles.map(([name, year]) => id(name + year));
				const batch = await resolveStaffTermProfileAccess(db, id("ours"), [
					...profileIds,
					duplicate.id,
				]);
				expect(batch.has(duplicate.id)).toBe(false);
				expect(batch.has(id("foreign-staffforeign"))).toBe(false);
				expect(batch.has(id("noneyear"))).toBe(false);
				expect(batch.get(id("limitedyear"))?.offeringIds).toEqual(
					new Set([id("Amath"), id("Bart")]),
				);
				for (const [staff, year] of profiles.slice(0, -1)) {
					const one = await resolveStaffAcademicAccess({
						db,
						schoolProfileId: id("ours"),
						staffProfileId: id(staff),
						schoolSessionId: id(year),
						sessionTermId: id(year + "-term"),
					});
					const access = batch.get(id(staff + year));
					expect(access?.departmentIds ?? new Set()).toEqual(
						new Set(one.classRoomDepartmentIds),
					);
					expect(access?.offeringIds ?? new Set()).toEqual(
						new Set(one.departmentSubjectIds),
					);
				}
				throw rollback;
			}),
		).rejects.toBe(rollback);
	},
);
