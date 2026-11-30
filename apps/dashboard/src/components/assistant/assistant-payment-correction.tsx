"use client";

import type {
	AssistantAccountAction,
	accountActionSubmission,
} from "@school-clerk/ai/contracts";
import { assistantMoney } from "@school-clerk/ai/contracts";
import { Button } from "@school-clerk/ui/button";
import { cn } from "@school-clerk/ui/cn";
import { Input } from "@school-clerk/ui/input";
import { ArrowRight, Lock } from "lucide-react";
import { useId, useState } from "react";
import type { z } from "zod";

type Card = Extract<AssistantAccountAction, { action: "payment_correction" }>;
type Match = Card["matches"][number];
type Submission = z.input<typeof accountActionSubmission>;

const naira = new Intl.NumberFormat("en-NG", {
	style: "currency",
	currency: "NGN",
});
const shortDate = new Intl.DateTimeFormat("en-NG", {
	day: "numeric",
	month: "short",
	year: "numeric",
	timeZone: "UTC",
});
const showDate = (day: string) =>
	shortDate.format(new Date(`${day}T00:00:00Z`));

function money(value: string) {
	const parsed = assistantMoney.safeParse(value);
	return parsed.success ? parsed.data : undefined;
}

/** One row of the entry: unchanged, or the old value struck through → new. */
function Row({
	label,
	from,
	to,
}: {
	label: string;
	from: string;
	to?: string;
}) {
	const changed = to !== undefined && to !== from;
	return (
		<div className="flex min-w-0 items-baseline justify-between gap-3 py-1.5 text-sm">
			<dt className="shrink-0 text-muted-foreground">{label}</dt>
			<dd className="flex min-w-0 flex-wrap items-baseline justify-end gap-x-1.5 text-end">
				{changed ? (
					<>
						<s className="text-muted-foreground" aria-label={`was ${from}`}>
							{from}
						</s>
						<ArrowRight aria-hidden className="size-3 self-center" />
						<span className="font-medium" aria-label={`now ${to}`}>
							{to}
						</span>
					</>
				) : (
					<span className="break-words" dir="auto">
						{from}
					</span>
				)}
			</dd>
		</div>
	);
}

function EntryChoices({
	matches,
	value,
	onChange,
}: {
	matches: Match[];
	value: string;
	onChange: (id: string) => void;
}) {
	return (
		<fieldset className="grid min-w-0 gap-2">
			<legend className="mb-1 text-sm font-medium">
				{matches.length} payments match. Choose one.
			</legend>
			{matches.map((match) => (
				<Button
					key={match.id}
					type="button"
					variant={value === match.id ? "secondary" : "outline"}
					aria-pressed={value === match.id}
					className="h-auto min-h-11 w-full flex-col items-start gap-0.5 whitespace-normal p-3 text-start"
					onClick={() => onChange(match.id)}
				>
					<span className="flex w-full justify-between gap-2">
						<span dir="auto">{match.name}</span>
						<span className="font-medium">{naira.format(match.amount)}</span>
					</span>
					<span className="text-xs text-muted-foreground">
						{[
							showDate(match.date),
							match.method,
							match.reference,
							match.ledgerClosed ? "Ledger closed" : null,
						]
							.filter(Boolean)
							.join(" · ")}
					</span>
				</Button>
			))}
		</fieldset>
	);
}

export function PaymentCorrectionForm({
	card,
	pending,
	save,
}: {
	card: Card;
	pending: boolean;
	save: (selection: Submission) => void;
}) {
	const ids = useId();
	const [paymentId, setPaymentId] = useState(
		card.matches.length === 1 ? (card.matches[0]?.id ?? "") : "",
	);
	const entry = card.matches.find((match) => match.id === paymentId);
	const [change, setChange] = useState<"reverse" | "correct">(card.change);
	const [amount, setAmount] = useState(
		card.newAmount ? String(card.newAmount) : "",
	);
	const [date, setDate] = useState(card.newDate ?? "");
	const [reason, setReason] = useState(card.reason ?? "");

	if (!card.matches.length)
		return (
			<p className="text-sm">
				No recorded payment matched {card.name}
				{card.amount ? ` for ${naira.format(card.amount)}` : ""}
				{card.date ? ` on ${showDate(card.date)}` : ""}. Check the name, amount
				or date and ask again.
			</p>
		);

	const correcting = change === "correct" && entry?.canCorrect !== false;
	const newAmount = correcting ? (money(amount) ?? entry?.amount) : undefined;
	const newDate = correcting ? date || entry?.date : undefined;
	const tooMuch =
		correcting &&
		newAmount !== undefined &&
		entry?.maxAmount != null &&
		newAmount > entry.maxAmount;
	const unchanged =
		correcting && newAmount === entry?.amount && newDate === entry?.date;
	const blocked =
		!entry ||
		entry.ledgerClosed ||
		tooMuch ||
		unchanged ||
		(change === "reverse" && !reason.trim()) ||
		(correcting && Boolean(amount) && money(amount) === undefined);

	return (
		<form
			className="grid min-w-0 gap-3"
			onSubmit={(event) => {
				event.preventDefault();
				if (blocked || !entry) return;
				save({
					action: "payment_correction",
					paymentId: entry.id,
					change: correcting ? "correct" : "reverse",
					...(correcting && amount && { amount }),
					...(correcting && date && date !== entry.date && { date }),
					...(reason.trim() && { reason: reason.trim() }),
				});
			}}
		>
			{card.matches.length > 1 && (
				<EntryChoices
					matches={card.matches}
					value={paymentId}
					onChange={setPaymentId}
				/>
			)}
			{entry && (
				<>
					<fieldset
						aria-label="Change"
						className="grid grid-cols-2 gap-1 rounded-lg bg-muted p-1"
					>
						{(
							[
								["correct", "Correct"],
								["reverse", "Cancel payment"],
							] as const
						).map(([value, label]) => (
							<button
								key={value}
								type="button"
								aria-pressed={change === value}
								disabled={value === "correct" && !entry.canCorrect}
								className={cn(
									"min-h-9 rounded-md px-2 text-sm disabled:opacity-50",
									change === value
										? "bg-background font-medium shadow-sm"
										: "text-muted-foreground",
								)}
								onClick={() => setChange(value)}
							>
								{label}
							</button>
						))}
					</fieldset>
					<dl className="divide-y rounded-lg border px-3">
						<Row
							label={card.payer === "staff" ? "Staff" : "Student"}
							from={entry.name}
						/>
						{entry.purpose && <Row label="For" from={entry.purpose} />}
						<Row
							label="Amount"
							from={naira.format(entry.amount)}
							to={
								correcting
									? naira.format(newAmount ?? entry.amount)
									: "Reversed"
							}
						/>
						<Row
							label="Date"
							from={showDate(entry.date)}
							to={newDate ? showDate(newDate) : undefined}
						/>
						<Row
							label="Method"
							from={
								[entry.method, entry.reference].filter(Boolean).join(" · ") ||
								"—"
							}
						/>
						{entry.term && <Row label="Term" from={entry.term} />}
					</dl>
					{entry.ledgerClosed ? (
						<p
							role="alert"
							className="flex gap-2 rounded-lg border border-destructive/40 p-3 text-sm"
						>
							<Lock aria-hidden className="mt-0.5 size-4 shrink-0" />
							This term's ledger is closed. Reopen it in Finance before changing
							this payment.
						</p>
					) : (
						<>
							{correcting && (
								<div className="grid gap-2 min-[420px]:grid-cols-2">
									<div className="grid gap-1 text-sm">
										<label htmlFor={`${ids}-amount`}>New amount (₦)</label>
										<Input
											id={`${ids}-amount`}
											inputMode="decimal"
											placeholder={String(entry.amount)}
											value={amount}
											aria-describedby={`${ids}-limit`}
											onChange={(event) => setAmount(event.target.value)}
										/>
									</div>
									<div className="grid gap-1 text-sm">
										<label htmlFor={`${ids}-date`}>New date</label>
										<Input
											id={`${ids}-date`}
											type="date"
											value={date || entry.date}
											onChange={(event) => setDate(event.target.value)}
										/>
									</div>
									{entry.maxAmount != null && (
										<p
											id={`${ids}-limit`}
											className={cn(
												"text-xs min-[420px]:col-span-2",
												tooMuch ? "text-destructive" : "text-muted-foreground",
											)}
										>
											Up to {naira.format(entry.maxAmount)} can be applied to
											this {card.payer === "staff" ? "salary" : "fee"}.
										</p>
									)}
								</div>
							)}
							{!entry.canCorrect && (
								<p className="text-xs text-muted-foreground">
									This payment covers several fees, so it can only be cancelled.
								</p>
							)}
							<div className="grid gap-1 text-sm">
								<label htmlFor={`${ids}-reason`}>
									Reason{change === "reverse" ? "" : " (optional)"}
								</label>
								<Input
									id={`${ids}-reason`}
									maxLength={200}
									value={reason}
									required={change === "reverse"}
									onChange={(event) => setReason(event.target.value)}
								/>
							</div>
							<p className="text-xs text-muted-foreground">
								{correcting
									? "Posts a reversal and a new entry. The original stays in the ledger."
									: "Posts a reversal. The original stays in the ledger."}
							</p>
						</>
					)}
				</>
			)}
			<Button
				type="submit"
				className="justify-self-start"
				variant={change === "reverse" ? "destructive" : "default"}
				disabled={pending || blocked}
			>
				{change === "reverse" || !correcting
					? "Cancel payment"
					: "Confirm correction"}
			</Button>
		</form>
	);
}

/** Saved receipt: "Payment corrected · ₦2,000 → ₦20,000". */
export function paymentCorrectionSummary(saved: unknown) {
	if (!saved || typeof saved !== "object" || !("original" in saved))
		return null;
	const { original, corrected, change } = saved as {
		original?: { amount: number; date: string };
		corrected?: { amount: number; date: string };
		change?: string;
	};
	if (!original) return null;
	if (change === "reverse" || !corrected)
		return `Payment reversed · ${naira.format(original.amount)} on ${showDate(original.date)}`;
	return [
		"Payment corrected",
		corrected.amount !== original.amount &&
			`${naira.format(original.amount)} → ${naira.format(corrected.amount)}`,
		corrected.date !== original.date &&
			`${showDate(original.date)} → ${showDate(corrected.date)}`,
	]
		.filter(Boolean)
		.join(" · ");
}
