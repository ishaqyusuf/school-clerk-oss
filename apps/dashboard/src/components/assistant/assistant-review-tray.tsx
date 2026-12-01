"use client";

import type {
	AssistantAccountAction,
	AttendanceDraftCard,
	GuardianMessagesCard,
	OutstandingFeesResult,
	ReportCardsResult,
	ResultsSummaryResult,
} from "@school-clerk/ai/contracts";
import { Button } from "@school-clerk/ui/button";
import { cn } from "@school-clerk/ui/cn";
import { X } from "lucide-react";
import { useEffect, useRef } from "react";
import { AssistantAccountActionForm } from "./assistant-account-action";
import { AssistantAttendanceReview } from "./assistant-attendance-review";
import { AssistantGuardianMessagesReview } from "./assistant-guardian-messages";
import { AssistantOwingList, type OwingStudent } from "./assistant-owing";
import {
	AssistantMissingList,
	AssistantResultsList,
} from "./assistant-results-summary";

export type AssistantReview =
	| {
			key: string;
			title: string;
			card: AssistantAccountAction;
			draftId?: string;
			expiresAt?: string;
	  }
	| { key: string; title: string; owing: OutstandingFeesResult }
	| { key: string; title: string; results: ResultsSummaryResult }
	| { key: string; title: string; reportCards: ReportCardsResult }
	| {
			key: string;
			title: string;
			attendance: AttendanceDraftCard;
			draftId?: string;
			expiresAt?: string;
	  }
	| {
			key: string;
			title: string;
			guardianMessages: GuardianMessagesCard;
			draftId?: string;
			expiresAt?: string;
	  };

export type AssistantProposalStatus = {
	id?: string;
	status?: string;
	result?: unknown;
	expiresAt?: string | Date;
};

export function AssistantReviewTray({
	id,
	openKey,
	reviews,
	proposals,
	dockOnDesktop,
	busy,
	onClose,
	onReceive,
}: {
	id: string;
	openKey?: string;
	reviews: AssistantReview[];
	proposals: AssistantProposalStatus[];
	dockOnDesktop: boolean;
	busy: boolean;
	onClose: () => void;
	onReceive: (student: OwingStudent) => void;
}) {
	const heading = useRef<HTMLHeadingElement>(null);
	const body = useRef<HTMLDivElement>(null);
	const open = reviews.find((review) => review.key === openKey);
	useEffect(() => {
		if (!openKey) return;
		if (body.current) body.current.scrollTop = 0;
		heading.current?.focus({ preventScroll: true });
	}, [openKey]);
	return (
		<aside
			id={id}
			aria-labelledby={`${id}-heading`}
			hidden={!open}
			className={cn(
				"col-start-1 row-start-3 flex max-h-[54dvh] min-h-0 min-w-0 flex-col overflow-hidden rounded-t-2xl border-t bg-card shadow-lg sm:max-h-[55dvh]",
				dockOnDesktop &&
					"lg:col-start-2 lg:row-span-2 lg:row-start-2 lg:max-h-none lg:rounded-none lg:border-s lg:border-t-0 lg:shadow-none",
				!open && "hidden",
			)}
		>
			<header className="flex min-h-11 shrink-0 items-center justify-between gap-2 border-b px-3 sm:px-4">
				<h2
					id={`${id}-heading`}
					ref={heading}
					tabIndex={-1}
					className="text-sm font-semibold focus:outline-none"
				>
					Review tray
				</h2>
				<Button
					type="button"
					variant="ghost"
					size="icon"
					aria-label="Close review"
					onClick={onClose}
				>
					<X className="size-4" />
				</Button>
			</header>
			<div
				ref={body}
				className="min-h-0 overflow-y-auto overscroll-contain p-3 sm:p-4"
			>
				{reviews.map((review) => {
					const { key, title } = review;
					if ("reportCards" in review)
						return (
							<section key={key} hidden={key !== openKey} className="min-w-0">
								<h3 className="mb-3 text-sm font-medium">{title}</h3>
								<p className="mb-3 text-sm text-muted-foreground">
									<bdi>{review.reportCards.classroom}</bdi> ·{" "}
									<bdi>{review.reportCards.term}</bdi>
								</p>
								<AssistantMissingList
									missing={review.reportCards.missing}
									recordHref={review.reportCards.recordHref}
								/>
							</section>
						);
					if ("results" in review)
						return (
							<section key={key} hidden={key !== openKey} className="min-w-0">
								<h3 className="mb-3 text-sm font-medium">{title}</h3>
								<AssistantResultsList data={review.results} />
							</section>
						);
					if ("owing" in review)
						return (
							<section key={key} hidden={key !== openKey} className="min-w-0">
								<h3 className="mb-3 text-sm font-medium">{title}</h3>
								<AssistantOwingList
									data={review.owing}
									busy={busy}
									onReceive={onReceive}
								/>
							</section>
						);
					if ("guardianMessages" in review) {
						const proposal = review.draftId
							? proposals.find((item) => item.id === review.draftId)
							: undefined;
						return (
							<section key={key} hidden={key !== openKey} className="min-w-0">
								<h3 className="mb-3 text-sm font-medium">{title}</h3>
								<AssistantGuardianMessagesReview
									card={review.guardianMessages}
									draftId={review.draftId}
									expiresAt={review.expiresAt}
									status={proposal?.status}
									result={proposal?.result}
									busy={busy}
								/>
							</section>
						);
					}
					if ("attendance" in review) {
						const proposal = review.draftId
							? proposals.find((item) => item.id === review.draftId)
							: undefined;
						return (
							<section key={key} hidden={key !== openKey} className="min-w-0">
								<h3 className="mb-3 text-sm font-medium">{title}</h3>
								<AssistantAttendanceReview
									card={review.attendance}
									draftId={review.draftId}
									expiresAt={review.expiresAt}
									status={proposal?.status}
									result={proposal?.result}
									busy={busy}
								/>
							</section>
						);
					}
					const { card, draftId, expiresAt } = review;
					const proposal = draftId
						? proposals.find((item) => item.id === draftId)
						: undefined;
					return (
						<section key={key} hidden={key !== openKey} className="min-w-0">
							<h3 className="mb-3 text-sm font-medium">{title}</h3>
							<AssistantAccountActionForm
								card={card}
								draftId={draftId}
								expiresAt={expiresAt}
								status={proposal?.status}
								result={proposal?.result}
								busy={busy}
							/>
						</section>
					);
				})}
			</div>
		</aside>
	);
}
