"use client";

import { useTRPC } from "@/trpc/client";
import type {
	AssistantAccountAction,
	accountActionSubmission,
} from "@school-clerk/ai/contracts";
import { assistantMoney } from "@school-clerk/ai/contracts";
import { Button } from "@school-clerk/ui/button";
import { cn } from "@school-clerk/ui/cn";
import { Input } from "@school-clerk/ui/input";
import { useQuery } from "@tanstack/react-query";
import { CircleCheck, Lock, Paperclip, TriangleAlert } from "lucide-react";
import { type ReactNode, useId, useState } from "react";
import type { z } from "zod";

type Card = Extract<AssistantAccountAction, { action: "school_expense" }>;
type Submission = z.input<typeof accountActionSubmission>;
type Method = "Cash" | "Bank Transfer" | "Cheque";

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
const selector =
	"h-9 w-full rounded-md border bg-background px-2 text-sm disabled:opacity-50";

function money(value: string) {
	const parsed = assistantMoney.safeParse(value);
	return parsed.success ? parsed.data : undefined;
}

function ReceiptTag({ tone }: { tone: "match" | "differs" }) {
	return (
		<span
			className={cn(
				"ms-1.5 inline-flex rounded-full px-1.5 py-px font-semibold text-[11px]",
				tone === "match"
					? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300"
					: "bg-amber-50 text-amber-700 dark:bg-amber-950 dark:text-amber-300",
			)}
		>
			{tone === "match" ? "from receipt" : "differs from receipt"}
		</span>
	);
}

function Labeled({
	label,
	tag,
	optional,
	children,
}: {
	label: string;
	tag?: ReactNode;
	optional?: boolean;
	children: (id: string) => ReactNode;
}) {
	const id = useId();
	return (
		<div className="grid min-w-0 content-start gap-1 text-sm">
			<label htmlFor={id}>
				{label}
				{optional && <span className="text-muted-foreground"> (optional)</span>}
				{tag}
			</label>
			{children(id)}
		</div>
	);
}

function Notice({
	tone,
	icon,
	children,
}: {
	tone: "warn" | "lock";
	icon: ReactNode;
	children: ReactNode;
}) {
	return (
		<p
			role="note"
			className={cn(
				"flex items-start gap-2 rounded-md border px-2.5 py-2 text-sm",
				"border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-200",
				tone === "lock" && "font-medium",
			)}
		>
			<span className="mt-0.5 shrink-0">{icon}</span>
			<span>{children}</span>
		</p>
	);
}

/** Review for general school spending (Workshop Expense review · 01 Slip). */
export function SchoolExpenseForm({
	card,
	pending,
	save,
}: {
	card: Card;
	pending: boolean;
	save: (selection: Submission) => void;
}) {
	const trpc = useTRPC();
	const accounts = useQuery(
		trpc.assistant.accountOptions.queryOptions({ action: "school_expense" }),
	);
	const read = card.receipt?.available ? card.receipt : undefined;
	const [purpose, setPurpose] = useState(card.purpose);
	const [payee, setPayee] = useState(card.payee ?? "");
	const [amount, setAmount] = useState(
		card.amount !== undefined ? String(card.amount) : "",
	);
	const [date, setDate] = useState(card.date ?? "");
	const [category, setCategory] = useState(card.category ?? "purchase");
	const [streamId, setStreamId] = useState(card.accountId ?? "");
	const [method, setMethod] = useState<Method>(card.method ?? "Cash");
	const [reference, setReference] = useState(card.reference ?? "");

	const value = money(amount);
	const closed = Boolean(card.ledgerClosed);
	const receiptOn = read;
	const differs =
		receiptOn?.amount != null &&
		value !== undefined &&
		value !== receiptOn.amount;
	const fromReceipt = {
		amount: receiptOn?.amount != null && value === receiptOn.amount,
		date: Boolean(receiptOn?.date && date === receiptOn.date),
		reference: Boolean(
			receiptOn?.reference && reference.trim() === receiptOn.reference,
		),
	};
	const problem = !purpose.trim()
		? "Say what the money was spent on."
		: value === undefined
			? "Enter an amount above ₦0."
			: !date
				? "Enter the date it was paid."
				: !streamId
					? "Choose the expense account it was paid from."
					: method === "Bank Transfer" && !reference.trim()
						? "Add the bank reference."
						: "";

	return (
		<form
			className="grid min-w-0 gap-3"
			onSubmit={(event) => {
				event.preventDefault();
				if (problem || closed || value === undefined) return;
				save({
					action: "school_expense",
					purpose: purpose.trim(),
					payee: payee.trim() || undefined,
					amount: value,
					category,
					streamId,
					date,
					method,
					reference: reference.trim() || undefined,
				});
			}}
		>
			{closed && (
				<Notice tone="lock" icon={<Lock aria-hidden className="size-4" />}>
					The {card.term ?? "current term"} ledger is closed. Reopen it in
					Finance before recording this expense.
				</Notice>
			)}
			{differs && receiptOn?.amount != null && (
				<Notice
					tone="warn"
					icon={<TriangleAlert aria-hidden className="size-4" />}
				>
					The receipt shows {naira.format(receiptOn.amount)}. Check the amount
					before recording.
				</Notice>
			)}
			<fieldset disabled={closed || pending} className="grid min-w-0 gap-3">
				<Labeled label="What for">
					{(id) => (
						<Input
							id={id}
							maxLength={160}
							value={purpose}
							onChange={(event) => setPurpose(event.target.value)}
							required
						/>
					)}
				</Labeled>
				<Labeled label="Paid to" optional>
					{(id) => (
						<Input
							id={id}
							maxLength={160}
							placeholder="Supplier or person"
							value={payee}
							onChange={(event) => setPayee(event.target.value)}
						/>
					)}
				</Labeled>
				<div className="grid grid-cols-2 gap-2">
					<Labeled
						label="Amount (₦)"
						tag={
							fromReceipt.amount ? (
								<ReceiptTag tone="match" />
							) : differs ? (
								<ReceiptTag tone="differs" />
							) : null
						}
					>
						{(id) => (
							<Input
								id={id}
								inputMode="decimal"
								autoComplete="off"
								className="tabular-nums"
								value={amount}
								aria-invalid={amount !== "" && value === undefined}
								onChange={(event) => setAmount(event.target.value)}
								required
							/>
						)}
					</Labeled>
					<Labeled
						label="Date"
						tag={fromReceipt.date ? <ReceiptTag tone="match" /> : null}
					>
						{(id) => (
							<Input
								id={id}
								type="date"
								value={date}
								onChange={(event) => setDate(event.target.value)}
								required
							/>
						)}
					</Labeled>
				</div>
				<fieldset className="grid min-w-0 gap-1 text-sm">
					<legend className="mb-1">Category</legend>
					<div className="inline-flex justify-self-start gap-0.5 rounded-md border bg-muted p-0.5">
						{(["purchase", "service"] as const).map((option) => (
							<button
								key={option}
								type="button"
								aria-pressed={category === option}
								onClick={() => setCategory(option)}
								className={cn(
									"h-7 rounded px-3 font-medium text-muted-foreground text-sm",
									category === option &&
										"bg-background text-foreground shadow-sm",
								)}
							>
								{option === "purchase" ? "Purchase" : "Service"}
							</button>
						))}
					</div>
				</fieldset>
				<Labeled label="Paid from">
					{(id) => (
						<>
							<select
								id={id}
								className={selector}
								value={streamId}
								onChange={(event) => setStreamId(event.target.value)}
								required
							>
								<option value="">
									{accounts.isPending
										? "Loading accounts…"
										: accounts.data?.length
											? "Choose an expense account"
											: "No expense account yet"}
								</option>
								{(accounts.data ?? []).map((account) => (
									<option key={account.id} value={account.id}>
										{account.name}
									</option>
								))}
							</select>
							<p className="text-muted-foreground text-xs">
								Only expense accounts pay out.
								{card.term ? ` Recorded in ${card.term}.` : ""}
							</p>
						</>
					)}
				</Labeled>
				<div className="grid grid-cols-2 gap-2">
					<Labeled label="Paid by">
						{(id) => (
							<select
								id={id}
								className={selector}
								value={method}
								onChange={(event) => setMethod(event.target.value as Method)}
							>
								<option>Cash</option>
								<option>Bank Transfer</option>
								<option>Cheque</option>
							</select>
						)}
					</Labeled>
					<Labeled
						label="Reference"
						optional={method !== "Bank Transfer"}
						tag={fromReceipt.reference ? <ReceiptTag tone="match" /> : null}
					>
						{(id) => (
							<Input
								id={id}
								maxLength={120}
								value={reference}
								onChange={(event) => setReference(event.target.value)}
								required={method === "Bank Transfer"}
							/>
						)}
					</Labeled>
				</div>
				{card.receipt && (
					<div className="flex min-w-0 items-center gap-2.5 rounded-md border bg-muted px-2.5 py-2">
						<Paperclip
							aria-hidden
							className="size-4 shrink-0 text-muted-foreground"
						/>
						<div className="min-w-0 flex-1">
							<p className="truncate font-medium text-sm">
								{card.receipt.fileName ?? "Attached receipt"}
							</p>
							<p className="truncate text-muted-foreground text-xs">
								{read
									? [
											read.amount != null &&
												`Read ${naira.format(read.amount)}`,
											read.date && showDate(read.date),
											read.reference,
										]
											.filter(Boolean)
											.join(" · ") || "No printed details found"
									: (card.receipt.reason ?? "Receipt could not be read")}
							</p>
						</div>
					</div>
				)}
			</fieldset>
			<div className="flex items-center justify-between rounded-md bg-accent px-3 py-2.5 text-accent-foreground">
				<span className="text-sm">Money out</span>
				<span className="font-semibold text-base tabular-nums">
					{value !== undefined ? naira.format(value) : "—"}
				</span>
			</div>
			{!closed && problem && (
				<output className="block text-muted-foreground text-sm">
					{problem}
				</output>
			)}
			<Button
				type="submit"
				className="justify-self-start"
				disabled={pending || closed || Boolean(problem)}
			>
				Record expense
			</Button>
		</form>
	);
}

/** Saved-receipt line for a recorded expense. */
export function schoolExpenseSummary(saved: unknown) {
	if (!saved || typeof saved !== "object" || !("expense" in saved)) return null;
	const { expense, amount } = saved as {
		amount?: number;
		expense?: { purpose: string; account: string; date: string };
	};
	if (!expense || typeof amount !== "number") return null;
	return (
		<span className="inline-flex items-center gap-1.5">
			<CircleCheck aria-hidden className="size-4 text-emerald-600" />
			Expense recorded · {naira.format(amount)} · {expense.purpose} · paid from{" "}
			{expense.account} on {showDate(expense.date)}
		</span>
	);
}
