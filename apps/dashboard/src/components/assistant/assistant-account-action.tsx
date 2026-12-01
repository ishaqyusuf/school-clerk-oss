"use client";

import { useRefreshFinance } from "@/components/finance/forms/use-refresh-finance";
import { useStudentParams } from "@/hooks/use-student-params";
import { useAssistantStudentForm } from "@/store/assistant-student-form";
import { useTRPC } from "@/trpc/client";
import type { RouterOutputs } from "@school-clerk/api/trpc/routers/_app";
import {
	type AssistantAccountAction,
	accountActionSubmission,
	assistantMoney,
	studentFeeLabel,
} from "@school-clerk/ai/contracts";
import { Button } from "@school-clerk/ui/button";
import { Input } from "@school-clerk/ui/input";
import {
	useMutation,
	useQueries,
	useQuery,
	useQueryClient,
} from "@tanstack/react-query";
import { cloneElement, type ReactElement, useId, useState } from "react";
import type { z } from "zod";
import {
	AssistantClassroomPicker,
	AssistantExistingEnrollment,
} from "./assistant-classroom-picker";
import {
	PaymentCorrectionForm,
	paymentCorrectionSummary,
} from "./assistant-payment-correction";
import {
	SchoolExpenseForm,
	schoolExpenseSummary,
} from "./assistant-school-expense";

type Action<Name extends AssistantAccountAction["action"]> = Extract<
	AssistantAccountAction,
	{ action: Name }
>;
type Submission = z.input<typeof accountActionSubmission>;
type Save = (selection: Submission) => void;
type Person = { id: string; name: string; detail?: string | null };
const formatter = new Intl.NumberFormat("en-NG", {
	style: "currency",
	currency: "NGN",
});
const selector =
	"h-9 w-full rounded-md border bg-background px-2 text-sm disabled:opacity-50";

function Field({
	label,
	children,
}: { label: string; children: ReactElement<{ id?: string }> }) {
	const id = useId();
	return (
		<div className="grid min-w-0 gap-1 text-sm">
			<label htmlFor={id}>{label}</label>
			{cloneElement(children, { id })}
		</div>
	);
}

function PersonPicker({
	label,
	matches,
	value,
	onChange,
}: {
	label: string;
	matches: Person[];
	value: string;
	onChange: (id: string) => void;
}) {
	return (
		<Field label={label}>
			<select
				className={selector}
				value={value}
				onChange={(event) => onChange(event.target.value)}
				required
			>
				<option value="">
					{matches.length ? "Choose a matching person" : "No matching record"}
				</option>
				{matches.map((person) => (
					<option key={person.id} value={person.id}>
						{person.name}
						{person.detail ? ` · ${person.detail}` : ""}
					</option>
				))}
			</select>
		</Field>
	);
}

function AmountField({
	value,
	onChange,
}: { value: string; onChange: (value: string) => void }) {
	return (
		<Field label="Amount (₦)">
			<Input
				inputMode="decimal"
				value={value}
				onChange={(event) => onChange(event.target.value)}
				required
			/>
		</Field>
	);
}

function PaymentFields({
	method,
	date,
	reference,
	onChange,
}: {
	method: "Cash" | "Bank Transfer" | "Cheque";
	date: string;
	reference: string;
	onChange: (value: {
		method: "Cash" | "Bank Transfer" | "Cheque";
		date: string;
		reference: string;
	}) => void;
}) {
	return (
		<div className="grid gap-2 min-[420px]:grid-cols-2">
			<Field label="Payment method">
				<select
					className={selector}
					value={method}
					onChange={(event) => {
						const selected = event.target.value;
						if (
							selected === "Cash" ||
							selected === "Bank Transfer" ||
							selected === "Cheque"
						)
							onChange({ method: selected, date, reference });
					}}
				>
					<option>Cash</option>
					<option>Bank Transfer</option>
					<option>Cheque</option>
				</select>
			</Field>
			<Field label="Payment date">
				<Input
					type="date"
					value={date}
					onChange={(event) =>
						onChange({ method, date: event.target.value, reference })
					}
				/>
			</Field>
			<Field label="Bank reference">
				<Input
					maxLength={120}
					value={reference}
					onChange={(event) =>
						onChange({ method, date, reference: event.target.value })
					}
				/>
			</Field>
		</div>
	);
}

const initialId = (matches: Person[]) =>
	matches.length === 1 ? (matches[0]?.id ?? "") : "";
type StudentMatch = Action<"student_payment">["matches"][number][number];
type StudentChargeData = RouterOutputs["finance"]["getStudentOpenCharges"];
type PaymentLine = { studentId: string; chargeId?: string; amount: string };

function PersonCards({
	label = "Matching students",
	fallback = "Student record",
	matches,
	value,
	onChange,
}: {
	label?: string;
	fallback?: string;
	matches: StudentMatch[];
	value: string;
	onChange: (id: string) => void;
}) {
	return (
		<fieldset className="min-w-0">
			<legend className="text-sm font-medium">{label}</legend>
			<div className="flex w-full min-w-0 snap-x gap-2 overflow-x-auto py-1">
				{matches.map((student) => (
					<Button
						key={student.id}
						type="button"
						variant={value === student.id ? "secondary" : "outline"}
						aria-pressed={value === student.id}
						className="h-auto min-h-11 w-48 max-w-full shrink-0 snap-start flex-col items-start gap-0 whitespace-normal p-3 text-start only:w-full"
						onClick={() => onChange(student.id)}
					>
						<span dir="auto">{student.name}</span>
						<span className="text-xs text-muted-foreground">
							{student.enrollment === "needs_review"
								? "Enrollment needs review"
								: student.detail ||
									(student.enrollment === "not_enrolled"
										? "No current class"
										: fallback)}
						</span>
					</Button>
				))}
			</div>
		</fieldset>
	);
}

function initialStudentId(matches: StudentMatch[]) {
	return matches.length === 1 && matches[0]?.exactName !== false
		? initialId(matches)
		: "";
}

function useOpenRegistration() {
	const studentParams = useStudentParams();
	const setSeed = useAssistantStudentForm((state) => state.setSeed);
	return (input: Action<"register_student">) => {
		setSeed({ kind: "register", input });
		void studentParams.setParams({
			createStudent: true,
			createStudentPrefillName: null,
			createStudentReturnTo: "assistant",
		});
	};
}

function StudentRegistrationReview({
	card,
	busy,
}: { card: Action<"register_student">; busy: boolean }) {
	const openRegistration = useOpenRegistration();
	const [classroomId, setClassroomId] = useState(card.classroomId);
	const matches = card.matches ?? [];
	const [studentId, setStudentId] = useState(() => initialStudentId(matches));
	const [enrolledId, setEnrolledId] = useState("");
	const [newStudent, setNewStudent] = useState(false);
	const match = matches.find((item) => item.id === studentId);
	if (matches.length && !newStudent) {
		return (
			<div className="grid min-w-0 gap-2 text-sm">
				<PersonCards
					matches={matches}
					value={studentId}
					onChange={setStudentId}
				/>
				<Button
					type="button"
					variant="ghost"
					className="min-h-11 justify-self-start"
					disabled={busy}
					onClick={() => setNewStudent(true)}
				>
					Different student
				</Button>
				{match &&
					(match.enrollment === "enrolled" || match.id === enrolledId) && (
						<output className="text-sm">
							This student has a current class.
						</output>
					)}
				{!busy &&
					match?.enrollment === "not_enrolled" &&
					match.id !== enrolledId && (
						<AssistantExistingEnrollment
							studentId={match.id}
							classroomId={classroomId}
							onEnrolled={() => setEnrolledId(match.id)}
						/>
					)}
			</div>
		);
	}
	return (
		<div className="grid min-w-0 gap-2 text-sm">
			<p className="font-medium" dir="auto">
				{card.name}
			</p>
			{card.fees.map((fee) => (
				<p key={fee.name}>
					{fee.name} · {formatter.format(fee.amount)}
				</p>
			))}
			<AssistantClassroomPicker value={classroomId} onSelect={setClassroomId} />
			{newStudent && (
				<Button
					type="button"
					variant="ghost"
					className="min-h-11 justify-self-start"
					onClick={() => setNewStudent(false)}
				>
					Back to existing students
				</Button>
			)}
			<Button
				type="button"
				className="min-h-11 justify-self-start"
				disabled={busy || !classroomId}
				onClick={() =>
					openRegistration({ ...card, classroomId, matches: undefined })
				}
			>
				Review enrollment
			</Button>
		</div>
	);
}

function StudentPaymentLine({
	line,
	student,
	matches,
	selectedChargeId,
	chargeData,
	loading,
	feeChoices,
	enrollment,
	canEnroll,
	allowRegistration,
	initialClassroomId,
	transferTotal,
	pending,
	paymentDetails,
	setLine,
}: {
	line: PaymentLine;
	student: Action<"student_payment">["students"][number];
	matches: StudentMatch[];
	selectedChargeId: string;
	chargeData?: StudentChargeData;
	loading: boolean;
	feeChoices: StudentChargeData["charges"];
	enrollment?: StudentMatch["enrollment"];
	canEnroll: boolean;
	allowRegistration: boolean;
	initialClassroomId?: string;
	transferTotal?: number;
	pending: boolean;
	paymentDetails: Pick<
		Action<"student_payment">,
		"date" | "method" | "reference"
	>;
	setLine: (line: PaymentLine) => void;
}) {
	const openRegistration = useOpenRegistration();
	const [enrollmentRequested, setEnrollmentRequested] = useState(false);
	const [newStudent, setNewStudent] = useState(false);
	const [classroomId, setClassroomId] = useState(initialClassroomId);
	const [admissionType, setAdmissionType] = useState<
		"NEW_ADMISSION" | "RETURNING"
	>();
	const fee = student.fee || "Tuition";
	const admission = studentFeeLabel(fee) === "admission form";
	const amount = assistantMoney.safeParse(line.amount);
	const showEnrollment = enrollmentRequested || admission;
	const createNew = allowRegistration && (!matches.length || newStudent);
	const classification = admission ? "NEW_ADMISSION" : admissionType;
	const balanced =
		amount.success &&
		(transferTotal === undefined ||
			Math.round(amount.data * 100) === Math.round(transferTotal * 100));
	const feeTermLabel =
		student.paidForTerm === "previous" ? "Previous term" : "Current term";
	const canPay =
		line.studentId &&
		enrollment !== "not_enrolled" &&
		enrollment !== "needs_review";
	const selectedMatch = matches.find((match) => match.id === line.studentId);
	const displayedMatches =
		chargeData?.student.hasApprovedClassroom &&
		selectedMatch?.enrollment === "not_enrolled"
			? matches.map((match) =>
					match.id === line.studentId
						? { ...match, detail: chargeData.student.classroom }
						: match,
				)
			: matches;

	return (
		<div className="grid min-w-0 gap-2 rounded-md border p-3">
			{matches.length > 0 ? (
				<PersonCards
					label={
						admission ? "Is this the existing student?" : "Matching students"
					}
					matches={displayedMatches}
					value={line.studentId}
					onChange={(studentId) => {
						setNewStudent(false);
						setEnrollmentRequested(false);
						setLine({ ...line, studentId, chargeId: undefined });
					}}
				/>
			) : (
				<p className="text-sm">
					No student record found for{" "}
					<bdi className="font-medium">{student.name}</bdi>.
				</p>
			)}
			{matches.length > 0 && allowRegistration && !newStudent && (
				<Button
					type="button"
					variant="ghost"
					className="min-h-11 justify-self-start"
					disabled={pending}
					onClick={() => {
						setNewStudent(true);
						setLine({ ...line, studentId: "", chargeId: undefined });
					}}
				>
					Different student
				</Button>
			)}
			{canEnroll && enrollment === "not_enrolled" && !showEnrollment && (
				<Button
					type="button"
					variant="outline"
					className="min-h-11 justify-self-start"
					onClick={() => setEnrollmentRequested(true)}
				>
					Choose a class to enroll
				</Button>
			)}
			{createNew && (
				<>
					<AssistantClassroomPicker
						value={classroomId}
						onSelect={(id) => {
							setClassroomId(id);
							setAdmissionType(undefined);
						}}
					/>
					{classroomId && !admission && (
						<fieldset className="min-w-0">
							<legend className="pb-1 text-sm font-medium">
								Is this a new admission?
							</legend>
							<div className="flex flex-wrap gap-2">
								<Button
									type="button"
									variant={
										admissionType === "NEW_ADMISSION" ? "secondary" : "outline"
									}
									aria-pressed={admissionType === "NEW_ADMISSION"}
									onClick={() => setAdmissionType("NEW_ADMISSION")}
								>
									New admission
								</Button>
								<Button
									type="button"
									variant={
										admissionType === "RETURNING" ? "secondary" : "outline"
									}
									aria-pressed={admissionType === "RETURNING"}
									onClick={() => setAdmissionType("RETURNING")}
								>
									Returning
								</Button>
							</div>
						</fieldset>
					)}
					<Button
						type="button"
						variant="outline"
						className="min-h-11 justify-self-start"
						disabled={pending || !classroomId || !classification || !balanced}
						onClick={() => {
							if (
								!classroomId ||
								!classification ||
								!balanced ||
								!amount.success
							)
								return;
							openRegistration({
								action: "register_student",
								name: student.name,
								classroomId,
								admissionType: classification,
								fees: [{ name: fee, amount: amount.data }],
								...paymentDetails,
							});
						}}
					>
						Review enrollment and payment
					</Button>
				</>
			)}
			{canEnroll &&
				enrollment === "not_enrolled" &&
				showEnrollment &&
				line.studentId && (
					<AssistantExistingEnrollment
						studentId={line.studentId}
						classroomId={initialClassroomId}
						firstAdmission={admission}
						onEnrolled={() => setEnrollmentRequested(false)}
					/>
				)}
			{canPay && (
				<Field label={student.paidForTermId ? `${fee} · ${feeTermLabel}` : fee}>
					<select
						className={selector}
						value={selectedChargeId}
						required
						onChange={(event) =>
							setLine({ ...line, chargeId: event.target.value })
						}
					>
						<option value="">
							{loading
								? "Loading fees…"
								: feeChoices.length
									? "Choose a fee"
									: "No open fee for this term"}
						</option>
						{feeChoices.map((charge) => (
							<option key={charge.id} value={charge.id}>
								{charge.title} · {charge.termLabel} ·{" "}
								{formatter.format(charge.outstanding)}
							</option>
						))}
					</select>
				</Field>
			)}
			<AmountField
				value={line.amount}
				onChange={(amount) => setLine({ ...line, amount })}
			/>
		</div>
	);
}

function StudentPaymentForm({
	card,
	pending,
	save,
}: { card: Action<"student_payment">; pending: boolean; save: Save }) {
	const trpc = useTRPC();
	const [lines, setLines] = useState<PaymentLine[]>(() =>
		card.students.map((student, index) => ({
			studentId:
				studentFeeLabel(student.fee ?? "") === "admission form"
					? ""
					: initialStudentId(card.matches[index] ?? []),
			amount: String(student.amount),
		})),
	);
	const [details, setDetails] = useState({
		method: card.method ?? ("Cash" as const),
		date: card.date ?? "",
		reference: card.reference ?? "",
	});
	const studentIds = [
		...new Set(lines.map((line) => line.studentId).filter(Boolean)),
	];
	const chargeQueries = useQueries({
		queries: studentIds.map((studentId) =>
			trpc.finance.getStudentOpenCharges.queryOptions(
				{ studentId },
				{ staleTime: 15_000 },
			),
		),
	});
	const chargesByStudent = new Map(
		studentIds.map((id, index) => [id, chargeQueries[index]]),
	);
	const reviews = card.students.map((student, index) => {
		const line = lines[index] ?? {
			studentId: "",
			amount: String(student.amount),
		};
		const matches = card.matches[index] ?? [];
		const candidate = matches.find(({ id }) => id === line.studentId);
		const charges = chargesByStudent.get(line.studentId);
		const enrollment =
			(student.paidForTerm ?? "current") === "current" &&
			!(
				candidate?.enrollment === "not_enrolled" &&
				charges?.data?.student.hasApprovedClassroom
			)
				? candidate?.enrollment
				: undefined;
		const label = studentFeeLabel(student.fee || "Tuition");
		const feeChoices = (charges?.data?.charges ?? []).filter(
			(charge) =>
				(!student.paidForTermId || charge.termId === student.paidForTermId) &&
				(!student.fee ||
					(label !== "admission form" && label !== "tuition") ||
					studentFeeLabel(charge.title) === label),
		);
		const matchingFees = feeChoices.filter(
			(charge) => studentFeeLabel(charge.title) === label,
		);
		const chargeId =
			line.chargeId ??
			(matchingFees.length === 1 ? matchingFees[0]?.id : undefined) ??
			"";
		const chosen = feeChoices.find((charge) => charge.id === chargeId);
		const amount = assistantMoney.safeParse(line.amount);
		const valid = Boolean(
			line.studentId &&
				chosen &&
				amount.success &&
				amount.data <= chosen.outstanding &&
				enrollment !== "not_enrolled" &&
				enrollment !== "needs_review",
		);
		return {
			student,
			line,
			matches,
			enrollment,
			feeChoices,
			chargeId,
			charges,
			amount,
			valid,
		};
	});
	const allocated = reviews.reduce(
		(sum, { amount }) =>
			sum + (amount.success ? Math.round(amount.data * 100) : 0),
		0,
	);
	const canSubmit =
		!pending &&
		reviews.every((review) => review.valid) &&
		(card.transferTotal === undefined ||
			allocated === Math.round(card.transferTotal * 100));
	const paymentDetails = {
		method: details.method,
		date: details.date || undefined,
		reference: details.reference.trim() || undefined,
	};
	return (
		<form
			className="grid min-w-0 gap-3"
			onSubmit={(event) => {
				event.preventDefault();
				if (!canSubmit) return;
				save({
					action: "student_payment",
					lines: reviews.map(({ line, chargeId }) => ({ ...line, chargeId })),
					...paymentDetails,
				});
			}}
		>
			{card.students.some((student) => student.paidForTermId) && (
				<p className="text-sm text-muted-foreground">
					Paid · Recorded in the current term on approval
				</p>
			)}
			{reviews.map(
				(
					{ student, line, matches, enrollment, feeChoices, chargeId, charges },
					index,
				) => (
					<StudentPaymentLine
						key={`${index}:${student.name}`}
						student={student}
						matches={matches}
						line={line}
						enrollment={enrollment}
						selectedChargeId={chargeId}
						feeChoices={feeChoices}
						chargeData={charges?.data}
						loading={Boolean(charges?.isPending)}
						canEnroll={card.canEnroll !== false}
						initialClassroomId={card.classroomId}
						transferTotal={card.transferTotal}
						pending={pending}
						allowRegistration={
							card.canEnroll !== false &&
							reviews.length === 1 &&
							(student.paidForTerm ?? "current") === "current"
						}
						paymentDetails={paymentDetails}
						setLine={(line) =>
							setLines((current) =>
								current.map((row, rowIndex) =>
									rowIndex === index ? line : row,
								),
							)
						}
					/>
				),
			)}
			<PaymentFields {...details} onChange={setDetails} />
			<p className="text-sm">
				Allocated {formatter.format(allocated / 100)}
				{card.transferTotal !== undefined &&
					` of ${formatter.format(card.transferTotal)}`}
			</p>
			<Button
				type="submit"
				className="min-h-11 justify-self-start"
				disabled={!canSubmit}
			>
				Approve and record payment
			</Button>
		</form>
	);
}

function AccountsField({
	label,
	accounts,
	value,
	onChange,
}: {
	label: string;
	accounts: { id: string; name: string }[];
	value: string;
	onChange: (value: string) => void;
}) {
	return (
		<Field label={label}>
			<select
				className={selector}
				required
				value={value}
				onChange={(event) => onChange(event.target.value)}
			>
				<option value="">Choose an account</option>
				{accounts.map((account) => (
					<option key={account.id} value={account.id}>
						{account.name}
					</option>
				))}
			</select>
		</Field>
	);
}

function SalaryForm({
	card,
	draftId,
	pending,
	save,
}: {
	card: Action<"staff_payment">;
	draftId: string;
	pending: boolean;
	save: Save;
}) {
	const trpc = useTRPC();
	const client = useQueryClient();
	const existingSalary = card.salaryMode === "existing";
	const oneOffSalary = card.salaryMode === "one_off";
	const [staffId, setStaffId] = useState(() => initialId(card.matches));
	const [chargeId, setChargeId] = useState("");
	const [streamId, setStreamId] = useState("");
	const [amount, setAmount] = useState(String(card.amount));
	const [status, setStatus] = useState(card.salaryStatus ?? "paid");
	const paid = status === "paid";
	const [details, setDetails] = useState({
		method: card.method ?? ("Cash" as const),
		date: card.date ?? "",
		reference: card.reference ?? "",
	});
	const createStaff = useMutation(
		trpc.assistant.createStaffForSalaryDraft.mutationOptions({
			retry: false,
			onSuccess: ({ created, matches }) => {
				if (created) setStaffId(matches[0]?.id ?? "");
				void client.invalidateQueries({
					queryKey: trpc.staff.getStaffList.queryKey(),
				});
			},
		}),
	);
	const matches =
		createStaff.data?.matches.map(({ title, ...staff }) => ({
			...staff,
			detail: title,
		})) ?? card.matches;
	const charges = useQuery(
		trpc.assistant.salaryOptions.queryOptions(
			{ staffId, currentTermOnly: true },
			{ enabled: Boolean(staffId) && !oneOffSalary },
		),
	);
	const openCharges = charges.data ?? [];
	const inferredOneOff =
		!existingSalary && charges.isSuccess && !openCharges.length;
	const recordOneOff = oneOffSalary || inferredOneOff || chargeId === "new";
	const accounts = useQuery(
		trpc.assistant.accountOptions.queryOptions(
			{ action: "staff_payment" },
			{ enabled: Boolean(staffId) && recordOneOff },
		),
	);
	const parsedAmount = assistantMoney.safeParse(amount);
	const onlyCharge = openCharges.length === 1 ? openCharges[0] : undefined;
	const defaultChargeId =
		paid &&
		onlyCharge &&
		(existingSalary || onlyCharge.outstanding === card.amount)
			? onlyCharge.id
			: "";
	const selectedChargeId = chargeId || defaultChargeId;
	const selectedCharge = openCharges.find(
		(charge) => charge.id === selectedChargeId,
	);
	const expenseAccounts = accounts.data ?? [];
	const salaryAccounts = expenseAccounts.filter(({ name }) =>
		/^(salary|salaries|payroll|رواتب|الرواتب)$/iu.test(name.trim()),
	);
	const defaultExpenseAccount =
		expenseAccounts.length === 1
			? expenseAccounts[0]
			: salaryAccounts.length === 1
				? salaryAccounts[0]
				: undefined;
	const expenseAccountId = streamId || defaultExpenseAccount?.id || "";
	const canSubmit =
		!pending &&
		staffId &&
		parsedAmount.success &&
		(recordOneOff
			? expenseAccountId
			: paid &&
				selectedCharge &&
				parsedAmount.data <= selectedCharge.outstanding);
	return (
		<form
			className="grid min-w-0 gap-3"
			onSubmit={(event) => {
				event.preventDefault();
				if (!canSubmit) return;
				save({
					action: "staff_payment",
					staffId,
					chargeId: recordOneOff ? undefined : selectedChargeId,
					streamId: recordOneOff ? expenseAccountId : undefined,
					amount,
					salaryStatus: status,
					...(paid && {
						method: details.method,
						date: details.date || undefined,
						reference: details.reference.trim() || undefined,
					}),
				});
			}}
		>
			{matches.length ? (
				<PersonCards
					label="Staff member"
					fallback="Staff record"
					matches={matches}
					value={staffId}
					onChange={(id) => {
						setStaffId(id);
						setChargeId("");
					}}
				/>
			) : (
				<div className="grid gap-2">
					<p className="text-sm">
						No staff record found for{" "}
						<bdi className="font-medium">{card.name}</bdi>.
					</p>
					<Button
						type="button"
						variant="outline"
						className="min-h-11 justify-self-start"
						disabled={pending || createStaff.isPending}
						onClick={() => createStaff.mutate({ draftId })}
					>
						{createStaff.isPending
							? "Creating staff member…"
							: "Create staff member"}
					</Button>
					{createStaff.error && (
						<p role="alert" className="text-sm text-destructive">
							{createStaff.error.message}
						</p>
					)}
				</div>
			)}
			{createStaff.data?.created && (
				<output className="text-sm">
					Staff member created. Review the salary below.
				</output>
			)}
			{staffId && !oneOffSalary && !inferredOneOff && (
				<Field
					label={
						existingSalary ? "Current-term salary to pay" : "Salary to pay"
					}
				>
					<select
						className={selector}
						value={selectedChargeId}
						onChange={(event) => setChargeId(event.target.value)}
						required
					>
						<option value="">
							{charges.isPending
								? "Loading salaries…"
								: openCharges.length
									? "Choose a salary"
									: "No open current-term salary"}
						</option>
						{openCharges.map((charge) => (
							<option key={charge.id} value={charge.id}>
								{charge.title} · {charge.account} ·{" "}
								{formatter.format(charge.outstanding)}
							</option>
						))}
						{!existingSalary && (
							<option value="new">Record a one-off salary</option>
						)}
					</select>
				</Field>
			)}
			{staffId && recordOneOff && (
				<AccountsField
					label="Expense account"
					accounts={expenseAccounts}
					value={expenseAccountId}
					onChange={setStreamId}
				/>
			)}
			{charges.error && (
				<p role="alert" className="text-sm text-destructive">
					{charges.error.message}
				</p>
			)}
			{accounts.error && (
				<p role="alert" className="text-sm text-destructive">
					{accounts.error.message}
				</p>
			)}
			<AmountField value={amount} onChange={setAmount} />
			<Field label="Salary status">
				<select
					className={selector}
					value={status}
					onChange={(event) =>
						setStatus(event.target.value === "unpaid" ? "unpaid" : "paid")
					}
				>
					<option value="paid">Paid</option>
					<option value="unpaid">Unpaid</option>
				</select>
			</Field>
			{paid ? (
				<PaymentFields {...details} onChange={setDetails} />
			) : (
				<p className="text-sm text-muted-foreground">
					{selectedCharge
						? "This salary is already owed. Choose Paid to record a payout."
						: "Records a salary payable in the current term. A payout can be recorded later."}
				</p>
			)}
			<Button
				type="submit"
				className="min-h-11 justify-self-start"
				disabled={!canSubmit}
			>
				{paid ? "Approve salary payment" : "Approve unpaid salary"}
			</Button>
		</form>
	);
}

function TransferForm({
	card,
	pending,
	save,
}: { card: Action<"transfer">; pending: boolean; save: Save }) {
	const trpc = useTRPC();
	const accounts = useQuery(
		trpc.assistant.accountOptions.queryOptions({ action: "transfer" }),
	);
	const [fromId, setFromId] = useState(card.fromId ?? "");
	const [toId, setToId] = useState(card.toId ?? "");
	const [amount, setAmount] = useState(String(card.amount));
	const [note, setNote] = useState(card.note ?? "");
	return (
		<form
			className="grid gap-3"
			onSubmit={(event) => {
				event.preventDefault();
				save({ action: "transfer", fromId, toId, amount, note });
			}}
		>
			<AccountsField
				label="From account"
				accounts={accounts.data ?? []}
				value={fromId}
				onChange={setFromId}
			/>
			<AccountsField
				label="To account"
				accounts={(accounts.data ?? []).filter(
					(account) => account.id !== fromId,
				)}
				value={toId === fromId ? "" : toId}
				onChange={setToId}
			/>
			<AmountField value={amount} onChange={setAmount} />
			<Field label="Reason">
				<Input
					value={note}
					onChange={(event) => setNote(event.target.value)}
					maxLength={200}
					required
				/>
			</Field>
			<Button
				type="submit"
				className="justify-self-start"
				disabled={pending || !fromId || !toId || fromId === toId}
			>
				Record transfer
			</Button>
		</form>
	);
}

export function AssistantAccountActionForm({
	card,
	draftId,
	status,
	result,
	expiresAt,
	busy,
}: {
	card: AssistantAccountAction;
	draftId?: string;
	status?: string;
	result?: unknown;
	expiresAt?: string;
	busy: boolean;
}) {
	const trpc = useTRPC();
	const client = useQueryClient();
	const refreshFinance = useRefreshFinance();
	const studentParams = useStudentParams();
	const setSeed = useAssistantStudentForm((state) => state.setSeed);
	const [formError, setFormError] = useState("");
	const [studentId, setStudentId] = useState(
		card.action === "correct_student" ? initialId(card.matches) : "",
	);
	const mutation = useMutation(
		trpc.assistant.completeAccountAction.mutationOptions({
			retry: false,
			onSuccess: async () => {
				await Promise.all([
					refreshFinance(),
					client.invalidateQueries({
						queryKey: trpc.finance.getStudentOpenCharges.queryKey(),
					}),
					client.invalidateQueries({
						queryKey: trpc.assistant.proposals.queryKey(),
					}),
					client.invalidateQueries({
						queryKey: trpc.assistant.salaryOptions.queryKey(),
					}),
				]);
			},
		}),
	);
	function save(selection: Submission) {
		if (busy || !draftId || mutation.isPending || mutation.isSuccess) return;
		const parsed = accountActionSubmission.safeParse(selection);
		if (!parsed.success) {
			setFormError("Check the amount, selections, and required fields.");
			return;
		}
		setFormError("");
		mutation.mutate({ draftId, selection: parsed.data });
	}
	if (card.action === "register_student") {
		return (
			<fieldset disabled={busy} className="min-w-0">
				<StudentRegistrationReview card={card} busy={busy} />
			</fieldset>
		);
	}
	if (card.action === "correct_student") {
		return (
			<div className="grid gap-2">
				<PersonPicker
					label="Student to correct"
					matches={card.matches}
					value={studentId}
					onChange={setStudentId}
				/>
				<Button
					type="button"
					className="justify-self-start"
					disabled={!studentId}
					onClick={() => {
						setSeed({ kind: "correct", studentId, input: card });
						void studentParams.setParams({ studentEditId: studentId });
					}}
				>
					Open student information
				</Button>
			</div>
		);
	}
	if (status === "completed" || mutation.isSuccess) {
		const saved = mutation.data ?? result;
		const receipt =
			saved && typeof saved === "object" && "message" in saved ? saved : null;
		const correction = paymentCorrectionSummary(saved);
		if (correction) return <output className="text-sm">{correction}</output>;
		const expense = schoolExpenseSummary(saved);
		if (expense) return <output className="text-sm">{expense}</output>;
		return (
			<output className="text-sm">
				{typeof receipt?.message === "string"
					? receipt.message
					: "Recorded in School Clerk"}
				{receipt && "amount" in receipt && typeof receipt.amount === "number"
					? ` · ${formatter.format(receipt.amount)}`
					: null}
			</output>
		);
	}
	if (
		!draftId ||
		(status && status !== "pending") ||
		(expiresAt && new Date(expiresAt).getTime() <= Date.now())
	)
		return (
			<p className="text-sm">This draft is closed. Ask for a new review.</p>
		);

	return (
		<div className="grid gap-2">
			{card.action === "student_payment" && (
				<StudentPaymentForm
					card={card}
					pending={busy || mutation.isPending}
					save={save}
				/>
			)}
			{card.action === "staff_payment" && (
				<SalaryForm
					card={card}
					draftId={draftId}
					pending={busy || mutation.isPending}
					save={save}
				/>
			)}
			{card.action === "payment_correction" && (
				<PaymentCorrectionForm
					card={card}
					pending={busy || mutation.isPending}
					save={save}
				/>
			)}
			{card.action === "school_expense" && (
				<SchoolExpenseForm
					card={card}
					pending={busy || mutation.isPending}
					save={save}
				/>
			)}
			{card.action === "transfer" && (
				<TransferForm
					card={card}
					pending={busy || mutation.isPending}
					save={save}
				/>
			)}
			{(formError || mutation.error) && (
				<p role="alert" className="text-sm text-destructive">
					{formError || mutation.error?.message}
				</p>
			)}
		</div>
	);
}
