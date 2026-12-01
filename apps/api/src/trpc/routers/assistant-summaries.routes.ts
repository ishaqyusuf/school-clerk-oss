import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { resolveAssistantActor } from "../../assistant/actor";
import {
	type SummaryContent,
	defaultDeliveryTime,
	defaultSummaryTimeZone,
	deliverSummary,
	hasSummarySections,
	parseDeliveryTime,
	summaryKinds,
	summarySectionsFor,
} from "../../assistant/scheduled-summaries";
import { authenticatedProcedure, createTRPCRouter } from "../init";

const kind = z.enum(summaryKinds);
const deliveryTime = z
	.string()
	.regex(/^([01]\d|2[0-3]):([0-5]\d)$/, "Use a time like 18:00.");

async function summaryActor(ctx: Parameters<typeof resolveAssistantActor>[0]) {
	const actor = await resolveAssistantActor(ctx);
	const sections = summarySectionsFor(actor.availableTools);
	return { actor, sections };
}

/** Per-user scheduled summary settings (ADR-0110). */
export const assistantSummariesRouter = createTRPCRouter({
	list: authenticatedProcedure.query(async ({ ctx }) => {
		const { actor, sections } = await summaryActor(ctx);
		const [user, rows, deliveries] = await Promise.all([
			ctx.db.user.findFirst({
				where: { id: actor.userId, deletedAt: null },
				select: { email: true },
			}),
			ctx.db.assistantSummarySubscription.findMany({
				where: {
					schoolProfileId: actor.schoolId,
					userId: actor.userId,
					deletedAt: null,
				},
			}),
			ctx.db.assistantSummaryDelivery.findMany({
				where: {
					schoolProfileId: actor.schoolId,
					userId: actor.userId,
					status: "sent",
					preview: false,
				},
				orderBy: { sentAt: "desc" },
				take: 10,
				select: { kind: true, periodKey: true, sentAt: true },
			}),
		]);
		return {
			available: hasSummarySections(sections),
			sections,
			role: actor.role,
			email: user?.email ?? null,
			timeZone: defaultSummaryTimeZone,
			summaries: summaryKinds.map((key) => {
				const row = rows.find((item) => item.kind === key);
				const last = deliveries.find((item) => item.kind === key);
				return {
					kind: key,
					enabled: row?.enabled ?? false,
					deliveryTime: row?.deliveryTime ?? defaultDeliveryTime,
					timeZone: row?.timeZone ?? defaultSummaryTimeZone,
					inApp: row?.inApp ?? true,
					email: row?.email ?? false,
					lastSentAt: last?.sentAt ?? null,
					lastPeriod: last?.periodKey ?? null,
				};
			}),
		};
	}),
	save: authenticatedProcedure
		.input(
			z
				.object({
					kind,
					enabled: z.boolean(),
					deliveryTime,
					inApp: z.boolean(),
					email: z.boolean(),
				})
				.strict(),
		)
		.mutation(async ({ ctx, input }) => {
			const { actor, sections } = await summaryActor(ctx);
			if (input.enabled && !hasSummarySections(sections))
				throw new TRPCError({
					code: "FORBIDDEN",
					message: "Scheduled summaries aren't available for your role.",
				});
			if (input.enabled && !input.inApp && !input.email)
				throw new TRPCError({
					code: "BAD_REQUEST",
					message: "Choose in-app, email or both.",
				});
			parseDeliveryTime(input.deliveryTime);
			const data = {
				enabled: input.enabled,
				deliveryTime: input.deliveryTime,
				timeZone: defaultSummaryTimeZone,
				inApp: input.inApp,
				email: input.email,
				deletedAt: null,
			};
			return ctx.db.assistantSummarySubscription.upsert({
				where: {
					schoolProfileId_userId_kind: {
						schoolProfileId: actor.schoolId,
						userId: actor.userId,
						kind: input.kind,
					},
				},
				create: {
					...data,
					schoolProfileId: actor.schoolId,
					userId: actor.userId,
					kind: input.kind,
				},
				update: data,
				select: {
					kind: true,
					enabled: true,
					deliveryTime: true,
					inApp: true,
					email: true,
				},
			});
		}),
	/** Sends one summary for the period so far, through the chosen channels. */
	preview: authenticatedProcedure
		.input(z.object({ kind, inApp: z.boolean(), email: z.boolean() }).strict())
		.mutation(async ({ ctx, input }) => {
			const { actor, sections } = await summaryActor(ctx);
			if (!hasSummarySections(sections))
				throw new TRPCError({
					code: "FORBIDDEN",
					message: "Scheduled summaries aren't available for your role.",
				});
			const outcome = await deliverSummary(
				ctx.db,
				{
					schoolProfileId: actor.schoolId,
					userId: actor.userId,
					kind: input.kind,
					enabled: true,
					deliveryTime: defaultDeliveryTime,
					timeZone: defaultSummaryTimeZone,
					inApp: input.inApp || !input.email,
					email: input.email,
				},
				{ preview: true },
			);
			if (outcome.status === "duplicate")
				throw new TRPCError({
					code: "TOO_MANY_REQUESTS",
					message: "A preview was just sent. Try again in a minute.",
				});
			if (outcome.status !== "sent")
				throw new TRPCError({
					code: "BAD_REQUEST",
					message:
						outcome.status === "failed"
							? "The preview couldn't be prepared. Try again shortly."
							: "Scheduled summaries aren't available for your role.",
				});
			const delivery = await ctx.db.assistantSummaryDelivery.findFirst({
				where: { id: outcome.deliveryId },
				select: { content: true, periodKey: true },
			});
			return {
				emailStatus: outcome.emailStatus,
				periodKey: delivery?.periodKey ?? null,
				content: (delivery?.content ?? null) as SummaryContent | null,
			};
		}),
	/** The saved summary a notification links to. Only the recipient can read it. */
	read: authenticatedProcedure
		.input(z.object({ kind, period: z.string().min(1).max(40) }).strict())
		.query(async ({ ctx, input }) => {
			const { actor } = await summaryActor(ctx);
			const delivery = await ctx.db.assistantSummaryDelivery.findFirst({
				where: {
					schoolProfileId: actor.schoolId,
					userId: actor.userId,
					kind: input.kind,
					periodKey: input.period,
					status: "sent",
				},
				select: { content: true, sentAt: true },
			});
			if (!delivery?.content) throw new TRPCError({ code: "NOT_FOUND" });
			return {
				sentAt: delivery.sentAt,
				content: delivery.content as unknown as SummaryContent,
			};
		}),
});
