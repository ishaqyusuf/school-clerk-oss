"use client";
import { AssistantRoleNotice, parseRoleNotice } from "./assistant-role-guide";
import { Button } from "@school-clerk/ui/button";
import { CheckCircle2, Clock3, ReceiptText } from "lucide-react";
import { AssistantAccountActionForm } from "./assistant-account-action";
import { AssistantAttendanceCard } from "./assistant-attendance-review";
import { AssistantGuardianMessagesCard } from "./assistant-guardian-messages";
import { AssistantOwingCard } from "./assistant-owing";
import {
	AssistantReportCardsCard,
	AssistantResultsCard,
	AssistantResultsScopeNotice,
} from "./assistant-results-summary";
import { AssistantRecords } from "./assistant-records";
import type {
	AssistantProposalStatus,
	AssistantReview,
} from "./assistant-review-tray";
import {
	parseAccountActionCard,
	parseOutstandingFees,
	parseReportCards,
	parseResultsScopeDenied,
	parseResultsSummary,
	parseAttendanceDraftCard,
	parseGuardianMessagesCard,
	assistantToolInfo,
	assistantResultSchema,
} from "@school-clerk/ai/contracts";
const currency = new Intl.NumberFormat("en-NG", {
	style: "currency",
	currency: "NGN",
});
const label = (key: string) =>
	key.replace(/([A-Z])/g, " $1").replace(/_/g, " ");
export function ResultDetails({
	value,
	depth = 0,
}: { value: unknown; depth?: number }) {
	if (value === null || value === undefined)
		return <span className="text-muted-foreground">Not available</span>;
	if (typeof value !== "object")
		return (
			<span className="break-words">
				{typeof value === "boolean" ? (value ? "Yes" : "No") : String(value)}
			</span>
		);
	if (depth > 3)
		return <span>Additional details available in the record.</span>;
	if (Array.isArray(value))
		return value.length ? (
			<div className="space-y-2">
				{value.slice(0, 50).map((item, index) => (
					// biome-ignore lint/suspicious/noArrayIndexKey: This is an immutable result snapshot.
					<div key={index} className="border-l-2 pl-3">
						<ResultDetails value={item} depth={depth + 1} />
					</div>
				))}
			</div>
		) : (
			<span className="text-muted-foreground">No matching records.</span>
		);
	return (
		<dl className="grid min-w-0 grid-cols-1 gap-2 text-sm">
			{Object.entries(value)
				.filter(
					([key]) =>
						!["confirmationToken", "receipt", "toolName"].includes(key),
				)
				.map(([key, item]) => (
					<div key={key} className="min-w-0">
						<dt className="text-xs capitalize text-muted-foreground">
							{label(key)}
						</dt>
						<dd className="mt-0.5">
							<ResultDetails value={item} depth={depth + 1} />
						</dd>
					</div>
				))}
		</dl>
	);
}
export function AssistantResult({
	output,
	onDecide,
	busy,
	onArtifact,
	proposalStatuses,
	reviewKey,
	openReviewKey,
	trayId,
	onOpenReview,
}: {
	output: unknown;
	proposalStatuses: AssistantProposalStatus[];
	onDecide: (id: string, approve: boolean) => void;
	busy: boolean;
	onArtifact: (value: unknown) => void;
	reviewKey: string;
	openReviewKey?: string;
	trayId: string;
	onOpenReview: (review: AssistantReview, trigger: HTMLButtonElement) => void;
}) {
	const parsed = assistantResultSchema.safeParse(output);
	if (!parsed.success)
		return (
			<div className="rounded-lg border p-4">
				<ResultDetails value={output} />
			</div>
		);
	const result = parsed.data;
	const data = result.data as Record<string, unknown> | null;
	const roleNotice =
		result.toolId === "roleAccessNotice" ? parseRoleNotice(data) : null;
	if (roleNotice) return <AssistantRoleNotice data={roleNotice} />;
	const isResultsTool =
		result.toolId === "readResultsSummary" || result.toolId === "openReportCards";
	const resultsScope =
		isResultsTool && result.status === "denied"
			? parseResultsScopeDenied(data)
			: null;
	if (resultsScope) return <AssistantResultsScopeNotice data={resultsScope} />;
	const resultsSummary =
		result.status === "success" && result.toolId === "readResultsSummary"
			? parseResultsSummary(data)
			: null;
	if (resultsSummary)
		return (
			<AssistantResultsCard
				data={resultsSummary}
				expanded={openReviewKey === reviewKey}
				trayId={trayId}
				onOpen={(trigger) =>
					onOpenReview(
						{ key: reviewKey, title: "Results", results: resultsSummary },
						trigger,
					)
				}
			/>
		);
	const reportCards =
		result.status === "success" && result.toolId === "openReportCards"
			? parseReportCards(data)
			: null;
	if (reportCards)
		return (
			<AssistantReportCardsCard
				data={reportCards}
				expanded={openReviewKey === reviewKey}
				trayId={trayId}
				onReviewMissing={(trigger) =>
					onOpenReview(
						{ key: reviewKey, title: "Missing scores", reportCards },
						trigger,
					)
				}
			/>
		);
	const owing =
		result.status === "success" && result.toolId === "readOutstandingFees"
			? parseOutstandingFees(data)
			: null;
	if (owing)
		return (
			<AssistantOwingCard
				data={owing}
				expanded={openReviewKey === reviewKey}
				trayId={trayId}
				onOpen={(trigger) =>
					onOpenReview(
						{ key: reviewKey, title: "Who owes", owing },
						trigger,
					)
				}
			/>
		);
	const attendance =
		result.status === "success" && result.toolId === "prepareClassAttendance"
			? parseAttendanceDraftCard(data?.attendance)
			: null;
	if (attendance) {
		const draftId = typeof data?.draftId === "string" ? data.draftId : undefined;
		const draft = draftId
			? proposalStatuses.find((item) => item.id === draftId)
			: undefined;
		return (
			<AssistantAttendanceCard
				card={attendance}
				status={draft?.status}
				result={draft?.result}
				expanded={openReviewKey === reviewKey}
				trayId={trayId}
				onOpen={(trigger) =>
					onOpenReview(
						{
							key: reviewKey,
							title: "Record attendance",
							attendance,
							draftId,
							expiresAt:
								typeof data?.expiresAt === "string" ? data.expiresAt : undefined,
						},
						trigger,
					)
				}
			/>
		);
	}
	const guardianMessages =
		result.status === "success" && result.toolId === "prepareGuardianMessages"
			? parseGuardianMessagesCard(data?.guardianMessages)
			: null;
	if (guardianMessages) {
		const draftId = typeof data?.draftId === "string" ? data.draftId : undefined;
		const draft = draftId
			? proposalStatuses.find((item) => item.id === draftId)
			: undefined;
		return (
			<AssistantGuardianMessagesCard
				card={guardianMessages}
				status={draft?.status}
				result={draft?.result}
				expanded={openReviewKey === reviewKey}
				trayId={trayId}
				onOpen={(trigger) =>
					onOpenReview(
						{
							key: reviewKey,
							title: "Message guardians",
							guardianMessages,
							draftId,
							expiresAt:
								typeof data?.expiresAt === "string" ? data.expiresAt : undefined,
						},
						trigger,
					)
				}
			/>
		);
	}
	const card = parseAccountActionCard(data?.card);
	if (card && result.status === "success") {
		const draftId =
			typeof data?.draftId === "string" ? data.draftId : undefined;
		const draft = draftId
			? proposalStatuses.find((item) => item.id === draftId)
			: undefined;
		const title =
			assistantToolInfo(result.toolId)?.title ?? label(result.toolId);
		const expiresAt =
			typeof data?.expiresAt === "string" ? data.expiresAt : undefined;
		if (card.action !== "correct_student") {
			const person =
				card.action === "student_payment"
					? [...new Set(card.students.map(({ name }) => name))]
					: card.action === "transfer"
						? [card.note].filter(Boolean)
						: card.action === "school_expense"
							? [card.purpose]
							: [card.name];
			const amount =
				card.action === "student_payment"
					? (card.transferTotal ??
						card.students.reduce((total, line) => total + line.amount, 0))
					: card.action === "register_student"
						? card.fees.reduce((total, line) => total + line.amount, 0)
						: card.action === "payment_correction"
							? (card.newAmount ?? card.amount ?? 0)
							: (card.amount ?? 0);
			const recordedAmount = draft?.result;
			const displayAmount =
				recordedAmount &&
				typeof recordedAmount === "object" &&
				"amount" in recordedAmount &&
				typeof recordedAmount.amount === "number"
					? recordedAmount.amount
					: amount;
			const expanded = openReviewKey === reviewKey;
			const recorded = draft?.status === "completed";
			return (
				<section className="my-2 flex min-w-0 flex-wrap items-center gap-2 rounded-lg border bg-card p-3">
					<span className="flex size-9 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
						<ReceiptText aria-hidden className="size-4" />
					</span>
					<div className="min-w-0 flex-1">
						<h3 className="text-sm font-medium">{title}</h3>
						<p className="break-words text-xs text-muted-foreground" dir="auto">
							{[
								person.length > 1 ? `${person.length} students` : person[0],
								displayAmount > 0 ? currency.format(displayAmount) : null,
							]
								.filter(Boolean)
								.join(" · ")}
						</p>
					</div>
					<Button
						type="button"
						variant="outline"
						size="sm"
						className="min-h-11"
						aria-expanded={expanded}
						aria-controls={expanded ? trayId : undefined}
						onClick={(event) =>
							onOpenReview(
								{ key: reviewKey, title, card, draftId, expiresAt },
								event.currentTarget,
							)
						}
					>
						{recorded ? "View receipt" : "Open review"}
					</Button>
				</section>
			);
		}
		return (
			<section className="my-2 grid min-w-0 gap-3 rounded-lg border bg-card p-4">
				<h3 className="text-sm font-medium">{title}</h3>
				<AssistantAccountActionForm
					busy={busy}
					card={card}
					draftId={draftId}
					status={draft?.status}
					result={draft?.result}
					expiresAt={expiresAt}
				/>
			</section>
		);
	}
	const proposal = proposalStatuses.find((p) => p.id === data?.proposalId);
	const decision =
		proposal?.status !== "pending"
			? proposal?.status
			: new Date(proposal.expiresAt ?? 0) <= new Date()
				? "expired"
				: undefined;
	return (
		<section className="my-2 min-w-0 rounded-lg border bg-card p-4">
			<div className="mb-3 flex items-center gap-2 text-sm font-medium">
				{result.status === "requires_approval" ? (
					<Clock3 className="size-4" />
				) : result.status === "success" ? (
					<CheckCircle2 className="size-4" />
				) : (
					<span aria-label="Unavailable">!</span>
				)}
				{assistantToolInfo(result.toolId)?.title ?? label(result.toolId)}
			</div>
			{result.status === "requires_approval" && data ? (
				<>
					<p className="mb-3 text-sm">{String(data.summary)}</p>
					<ResultDetails value={data.actionInput} />
					<p className="mt-3 text-xs text-muted-foreground">
						Review these details. Approval expires after ten minutes; changed
						records need a new review.
					</p>
					{decision ? (
						<p className="mt-3 text-sm capitalize">
							Action {decision}. See saved actions for committed results.
						</p>
					) : (
						<div className="mt-3 flex flex-wrap gap-2">
							<Button
								disabled={busy}
								onClick={() => onDecide(String(data.proposalId), true)}
							>
								Approve action
							</Button>
							<Button
								disabled={busy}
								variant="outline"
								onClick={() => onDecide(String(data.proposalId), false)}
							>
								Decline
							</Button>
						</div>
					)}
				</>
			) : (
				<>
					<AssistantRecords toolId={result.toolId} data={data} />
					<div className="mt-2 flex gap-3 text-xs">
						{result.sources
							.filter(
								(source) =>
									source.href.startsWith("/") && !source.href.startsWith("//"),
							)
							.map((source) => (
								<a key={source.href} href={source.href} className="underline">
									Open {source.label.toLowerCase()}
								</a>
							))}
					</div>
					<Button
						variant="ghost"
						size="sm"
						className="mt-2"
						onClick={() => onArtifact(result)}
					>
						Open result
					</Button>
				</>
			)}
		</section>
	);
}
