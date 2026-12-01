import type { Database } from "./prisma";

type StaffTermProfileAccess = {
	departmentIds: Set<string>;
	offeringIds: Set<string>;
};

/** Expand the directory's or term picker's already-selected live term profiles together. */
export async function resolveStaffTermProfileAccess(
	db: Pick<Database, "$queryRaw">,
	schoolId: string | undefined,
	profileIds: string[],
) {
	const result = new Map<string, StaffTermProfileAccess>();
	if (!schoolId || !profileIds.length) return result;

	const rows = await db.$queryRaw<
		{
			profile: string;
			department: string;
			offering: string | null;
		}[]
	>`
    WITH profiles AS (
      -- Match the individual resolver's first profile if legacy data has duplicates.
      SELECT DISTINCT ON (p."staffProfileId", p."schoolSessionId", p."sessionTermId")
             p.id, p."staffProfileId", p."schoolSessionId", p."sessionTermId"
      FROM "StaffTermProfile" p
      JOIN "StaffProfile" staff ON staff.id = p."staffProfileId"
      WHERE p.id = ANY(${profileIds}::text[]) AND p."deletedAt" IS NULL
        AND staff."schoolProfileId" = ${schoolId} AND staff."deletedAt" IS NULL
      ORDER BY p."staffProfileId", p."schoolSessionId", p."sessionTermId", p.id
    ), departments AS (
      SELECT d.id, d."classRoomsId", c."schoolSessionId"
      FROM "ClassRoomDepartment" d
      JOIN "ClassRoom" c ON c.id = d."classRoomsId"
      WHERE d."schoolProfileId" = ${schoolId} AND d."deletedAt" IS NULL
        AND c."deletedAt" IS NULL AND c."schoolSessionId" IN (SELECT "schoolSessionId" FROM profiles)
    ), grants AS (
      SELECT g."staffTermProfileId", g.scope, g."classRoomId", g."classRoomDepartmentId",
             g."departmentSubjectId", g."subjectId", p."sessionTermId", p."schoolSessionId"
      FROM profiles p JOIN "StaffAcademicAccessGrant" g ON g."staffTermProfileId" = p.id
      WHERE g."deletedAt" IS NULL
    ), department_access AS (
      SELECT g."staffTermProfileId" AS profile, d.id AS department, g."sessionTermId", true AS all_subjects
      FROM grants g JOIN departments d ON d."schoolSessionId" = g."schoolSessionId"
        AND ((g.scope = 'CLASS' AND g."classRoomId" = d."classRoomsId")
          OR (g.scope = 'DEPARTMENT' AND g."classRoomDepartmentId" = d.id))
      UNION ALL
      SELECT p.id, d.id, p."sessionTermId", a."subjectAccessMode" = 'ALL'
      FROM profiles p JOIN "StaffClassroomDepartmentTermProfiles" a ON a."staffTermProfileId" = p.id
      JOIN departments d ON d.id = a."classRoomDepartmentId" AND d."schoolSessionId" = p."schoolSessionId"
      WHERE a."deletedAt" IS NULL
    )
    SELECT a.profile, a.department, o.id AS offering
    FROM department_access a LEFT JOIN "DepartmentSubject" o
      ON a.all_subjects AND o."classRoomDepartmentId" = a.department
      AND o."sessionTermId" = a."sessionTermId" AND o."deletedAt" IS NULL
    UNION
    SELECT g."staffTermProfileId", d.id, o.id
    FROM grants g JOIN "DepartmentSubject" o ON o."sessionTermId" = g."sessionTermId" AND o."deletedAt" IS NULL
    JOIN departments d ON d.id = o."classRoomDepartmentId" AND d."schoolSessionId" = g."schoolSessionId"
    WHERE (g.scope = 'DEPARTMENT_SUBJECT' AND o.id = g."departmentSubjectId")
       OR (g.scope = 'CLASS_SUBJECT' AND d."classRoomsId" = g."classRoomId" AND o."subjectId" = g."subjectId")
    UNION
    SELECT p.id, d.id, o.id
    FROM profiles p JOIN "StaffSubject" s ON s."staffProfilesId" = p."staffProfileId" AND s."deletedAt" IS NULL
    JOIN "DepartmentSubject" o ON o.id = s."departmentSubjectId" AND o."sessionTermId" = p."sessionTermId" AND o."deletedAt" IS NULL
    JOIN departments d ON d.id = o."classRoomDepartmentId" AND d."schoolSessionId" = p."schoolSessionId"
  `;

	for (const row of rows) {
		let access = result.get(row.profile);
		if (!access) {
			access = { departmentIds: new Set(), offeringIds: new Set() };
			result.set(row.profile, access);
		}
		access.departmentIds.add(row.department);
		if (row.offering) access.offeringIds.add(row.offering);
	}
	return result;
}
