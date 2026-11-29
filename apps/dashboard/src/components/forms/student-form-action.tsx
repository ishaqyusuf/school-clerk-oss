import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useTRPC } from "@/trpc/client";
import { useAuth } from "@/hooks/use-auth";
import { useStudentFeePreview } from "@/hooks/use-student-fee-preview";
import { useStudentRegistrationPolicy } from "@/hooks/use-student-registration-policy";
import { useStudentFormContext } from "../students/form-context";
import { toast } from "@school-clerk/ui/use-toast";
import { SubmitButton } from "../submit-button";
import { Button } from "@school-clerk/ui/button";
import { useStudentParams } from "@/hooks/use-student-params";
import { useReceivePaymentParams } from "@/hooks/use-receive-payment-params";
import { invalidateStudentFinanceQueries } from "@/hooks/invalidate-student-finance";
import { useRouter } from "next/navigation";
import { useEffect, useRef } from "react";
import type { CreateStudentInput } from "@school-clerk/utils/student-create-schema";

const currencyFormatter = new Intl.NumberFormat("en-NG", {
	style: "currency",
	currency: "NGN",
	maximumFractionDigits: 2,
});

export function StudentFormAction({
	onSaved,
	onCreated,
	onClose,
	requireClassroom,
	expectedPaymentCount,
}: {
	/** Replaces the default success flow (refresh + receipt/payment hand-off). */
	onSaved?: () => void;
	/** Runs after every successful create, before onSaved. */
	onCreated?: () => void;
	/** Runs when the success state's Close button is pressed. */
	onClose?: () => void;
	requireClassroom?: boolean;
	expectedPaymentCount?: number;
} = {}) {
	const trpc = useTRPC();
	const queryClient = useQueryClient();
	const auth = useAuth();
	const registrationPolicy = useStudentRegistrationPolicy();
	const router = useRouter();
	const studentParams = useStudentParams();
	const receivePaymentParams = useReceivePaymentParams();
	const mounted = useRef(true);
	useEffect(() => {
		mounted.current = true;
		return () => { mounted.current = false; };
	}, []);
	const { mutate, data, error, reset, isPending } = useMutation(
		trpc.students.createStudent.mutationOptions({
			retry: false,
			meta: {
				toastTitle: {
					error: "Something went wrong",
					loading: "Saving...",
					success: "Success",
				},
			},
			onSuccess(data, variables, context) {
				queryClient.invalidateQueries({
					queryKey: trpc.students.index.infiniteQueryKey(),
				});
				queryClient.invalidateQueries({
					queryKey: trpc.students.analytics.queryKey(),
				});
				onCreated?.();
				if (!mounted.current) return;
				if (onSaved) {
					onSaved();
					return;
				}

				if (studentParams.createStudentReturnTo === "receive-payment") {
					// Back to Receive Payment with the new student selected. Skip
					// router.refresh(): it re-renders the layout and holds the sheet
					// back for seconds; query invalidation refreshes the lists.
					invalidateStudentFinanceQueries(queryClient, trpc, {
						studentIds: [data.id],
						termFormIds: [],
					});
					receivePaymentParams.setParams({
						receivePayment: true,
						receivePaymentStudentId: data.id,
						receivePaymentCreatedStudentId: data.id,
						receivePaymentStudentName: null,
						receivePaymentReturnTo: "student-create",
					});
					studentParams.setParams({
						createStudent: null,
						createStudentPrefillName: null,
						createStudentReturnTo: null,
					});
					return;
				}

				router.refresh();
			},
		}),
	);
	const { handleSubmit, reset: resetForm, watch } = useStudentFormContext();
	const feePayments = watch("feePayments") ?? [];
	const classroomDepartmentId = watch("classRoomId") || null;
	const needsFeePreview = registrationPolicy.billingEnabled && Boolean(classroomDepartmentId || feePayments.length || watch("selectedOptionalFeeItemIds")?.length);
	const studentGender = watch("gender");
	const missingName = requireClassroom && (!watch("name")?.trim() || !watch("surname")?.trim());
	const feePreview = useStudentFeePreview({
		sessionTermId: auth.profile?.termId || "", classroomDepartmentId,
		admissionType: watch("admissionType"), studentGender,
	}, needsFeePreview && !data && Boolean(studentGender));
	const blockedByPreview = needsFeePreview && !feePreview.data;
	const assistantDraftIncomplete = missingName || (requireClassroom && (!classroomDepartmentId || !studentGender)) ||
		(expectedPaymentCount !== undefined && feePayments.filter((fee) => fee.amount > 0).length < expectedPaymentCount);
	const blockedByPolicy = !registrationPolicy.ready;
	const totalPayingNow = feePayments.reduce(
		(sum, payment) => sum + payment.amount,
		0,
	);

	const { id: userId, sessionId: loginSessionId, profile } = auth;
	const schoolId = profile?.schoolId;
	const scopeReady = !auth.isPending && !auth.isProfileLoading && !auth.isProfileError &&
		!!userId && !!loginSessionId && !!schoolId && profile.auth?.userId === userId;
	const onSubmit = (formData: CreateStudentInput) => {
		if (!scopeReady) {
			toast({ title: "Your registration workspace is unavailable. Reopen the form before saving.", variant: "error" });
			return;
		}
		if (isPending || blockedByPreview || blockedByPolicy || assistantDraftIncomplete) {
			if (blockedByPreview) toast({ title: "Review a current fee preview before creating this enrollment or payment.", variant: "error" });
			return;
		}
		mutate({ ...formData, submissionScope: {
			schoolId, userId, loginSessionId,
			schoolSessionId: profile.sessionId || null, sessionTermId: profile.termId || null,
		} });
	};

	if (data && studentParams.createStudentReturnTo !== "receive-payment") {
		const paymentSummary = data.feePaymentSummary;
		const openReceipt = () => {
			if (!paymentSummary.paymentIds.length) return;
			const searchParams = new URLSearchParams({
				paymentIds: paymentSummary.paymentIds.join(","),
			});
			window.open(
				`/api/pdf/student-payment-receipt?${searchParams.toString()}`,
				"_blank",
				"noopener,noreferrer",
			);
		};

		return (
			<div className="flex w-full flex-wrap items-center justify-between gap-3">
				<div className="min-w-0">
					<p className="text-sm font-medium">Student created</p>
					<p className="text-xs text-muted-foreground">
						{paymentSummary.totalAllocated > 0
							? `${currencyFormatter.format(paymentSummary.totalAllocated)} received • ${currencyFormatter.format(paymentSummary.remainingBalance)} pending`
							: `${currencyFormatter.format(paymentSummary.remainingBalance)} assigned and pending`}
					</p>
				</div>
				<div className="flex flex-wrap gap-2">
					{studentParams.createStudentReturnTo !== "assistant" && (
						<Button
							className="min-h-11"
							size="sm"
							variant="outline"
							onClick={() => {
								reset();
								resetForm();
							}}
						>
							Create New
						</Button>
					)}
					<Button
						className="min-h-11"
						size="sm"
						variant="outline"
						onClick={() => {
							reset();
							studentParams.setParams({
								createStudent: null,
								createStudentPrefillName: null,
								createStudentReturnTo: null,
							});
							onClose?.();
						}}
					>
						Close
					</Button>
					{paymentSummary.paymentIds.length > 0 ? (
						<Button className="min-h-11" size="sm" onClick={openReceipt}>
							View Receipt
						</Button>
					) : (
						<Button
							className="min-h-11"
							size="sm"
							onClick={() => {
								reset();
								receivePaymentParams.setParams({
									receivePayment: true,
									receivePaymentStudentId: data.id,
									receivePaymentCreatedStudentId: data.id,
									receivePaymentStudentName: null,
									receivePaymentReturnTo: "student-create",
								});
								studentParams.setParams({
									createStudent: null,
									createStudentPrefillName: null,
									createStudentReturnTo: null,
								});
							}}
						>
							Apply Payment
						</Button>
					)}
				</div>
			</div>
		);
	}

	return (
		<div className="flex w-full min-w-0 flex-col items-end gap-3">
			{error ? (
				<p role="alert" className="w-full break-words text-sm text-destructive">
					{error.message} If the response was interrupted, check the student directory before submitting again.
				</p>
			) : null}
			<form
				className="w-full sm:w-auto"
				onSubmit={handleSubmit(onSubmit, (arg) => {
					toast({
						title: "Invalid Form Data",
						variant: "error",
					});
				})}
			>
				<SubmitButton className="min-h-11 w-full whitespace-normal" size="sm" isSubmitting={isPending} disabled={assistantDraftIncomplete || blockedByPreview || blockedByPolicy || !scopeReady}>
					{blockedByPolicy
						? "Check registration settings"
						: requireClassroom && !studentGender
							? "Choose gender"
							: missingName
								? "Enter first name and surname"
								: blockedByPreview
									? "Review fee preview"
									: totalPayingNow > 0
										? `Create student & record ${currencyFormatter.format(totalPayingNow)}`
										: "Create student"}
				</SubmitButton>
			</form>
		</div>
	);
}
