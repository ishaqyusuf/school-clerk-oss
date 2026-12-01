import { prisma } from "@school-clerk/db";
import { logger, schedules } from "@trigger.dev/sdk";
import { runDueSummaries } from "@api/assistant/scheduled-summaries";

/**
 * Scheduled Assistant summaries (ADR-0110). Every 15 minutes, sends each
 * opted-in user's summary once its local delivery time has passed. The
 * per-period delivery key makes overlapping and repeated runs a no-op.
 */
export const assistantScheduledSummariesTask = schedules.task({
	id: "assistant-scheduled-summaries",
	cron: "*/15 * * * *",
	maxDuration: 300,
	run: async (payload) => {
		const tally = await runDueSummaries(prisma, { now: payload.timestamp });
		logger.info("assistant scheduled summaries", tally);
		return tally;
	},
});
