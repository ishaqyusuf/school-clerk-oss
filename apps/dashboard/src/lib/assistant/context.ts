import "server-only";
import { requireDashboardSchoolContext } from "@/lib/module-access";
import { prisma } from "@school-clerk/db";
import { ASSISTANT_RELEASED_ROLES } from "@school-clerk/ai/contracts";
import type { TRPCContext } from "@api/trpc/init";
export async function assistantRequestContext(): Promise<TRPCContext> {
	// The assistant actor then applies role tools and the school's role grant.
	const scope = await requireDashboardSchoolContext(ASSISTANT_RELEASED_ROLES);
	const school = await prisma.schoolProfile.findUniqueOrThrow({
		where: { id: scope.profile.schoolId },
		select: { studentNameFormat: true },
	});
	return {
		db: prisma,
		profile: {
			schoolId: scope.profile.schoolId,
			studentNameFormat: school.studentNameFormat,
			sessionId: scope.profile.sessionId,
			termId: scope.profile.termId,
			authSessionId: scope.authSessionId,
		},
		currentUser: scope.user,
	};
}
