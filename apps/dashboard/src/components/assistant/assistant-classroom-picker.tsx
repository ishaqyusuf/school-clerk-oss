"use client";

import { useAuth } from "@/hooks/use-auth";
import { useEnrollSuggestedStudent } from "@/hooks/use-enroll-suggested-student";
import { useTRPC } from "@/trpc/client";
import { Button } from "@school-clerk/ui/button";
import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { FormContext, useStudentFormContext } from "../students/form-context";

export function AssistantClassroomPicker({
	value,
	onSelect,
}: {
	value?: string | null;
	onSelect: (id: string) => void;
}) {
	const trpc = useTRPC();
	const classes = useQuery(
		trpc.classrooms.getCurrentSessionClassroom.queryOptions(),
	);
	const classrooms = classes.data?.data ?? [];
	return (
		<fieldset className="min-w-0 space-y-1">
			<legend className="text-sm font-medium">Choose a class</legend>
			{classes.isPending ? (
				<output className="text-sm text-muted-foreground">
					Loading classes…
				</output>
			) : classes.isError ? (
				<Button
					type="button"
					variant="outline"
					onClick={() => void classes.refetch()}
				>
					Retry loading classes
				</Button>
			) : classrooms.length ? (
				<div className="flex w-full min-w-0 snap-x gap-2 overflow-x-auto py-1">
					{classrooms.map((classroom) => (
						<Button
							key={classroom.id}
							type="button"
							variant={value === classroom.id ? "default" : "outline"}
							aria-pressed={value === classroom.id}
							className="min-h-11 shrink-0 snap-start whitespace-nowrap"
							onClick={() => onSelect(classroom.id)}
						>
							{classroom.displayName}
						</Button>
					))}
				</div>
			) : (
				<p className="text-sm text-muted-foreground">
					No classes are available in this session.
				</p>
			)}
		</fieldset>
	);
}

export function AssistantExistingEnrollment({
	studentId,
	classroomId,
	firstAdmission,
	onEnrolled,
}: {
	studentId: string;
	classroomId?: string;
	firstAdmission?: boolean;
	onEnrolled: () => void;
}) {
	const auth = useAuth();
	const { sessionId, termId } = auth.profile ?? {};
	const defaults = useMemo(
		() => ({
			classRoomId: classroomId ?? null,
			termForms:
				sessionId && termId
					? [{ schoolSessionId: sessionId, sessionTermId: termId }]
					: [],
		}),
		[classroomId, sessionId, termId],
	);
	return (
		<FormContext
			key={`${studentId}:${sessionId}:${termId}`}
			defaultValues={defaults}
		>
			<ExistingEnrollmentForm
				studentId={studentId}
				firstAdmission={firstAdmission}
				onEnrolled={onEnrolled}
			/>
		</FormContext>
	);
}

function ExistingEnrollmentForm({
	studentId,
	firstAdmission,
	onEnrolled,
}: {
	studentId: string;
	firstAdmission?: boolean;
	onEnrolled: () => void;
}) {
	const { watch, setValue } = useStudentFormContext();
	const classRoomId = watch("classRoomId");
	const enrollment = useEnrollSuggestedStudent(onEnrolled, firstAdmission);
	return (
		<div className="grid min-w-0 gap-2">
			<AssistantClassroomPicker
				value={classRoomId}
				onSelect={(id) => {
					if (!enrollment.isPending) setValue("classRoomId", id);
				}}
			/>
			<Button
				type="button"
				variant="outline"
				className="min-h-11 justify-self-start"
				disabled={!classRoomId || enrollment.isPending}
				onClick={() => void enrollment.enroll(studentId)}
			>
				{enrollment.isPending ? "Enrolling…" : "Confirm enrollment"}
			</Button>
			{enrollment.error && (
				<p role="alert" className="text-sm text-destructive">
					{enrollment.error.message}
				</p>
			)}
		</div>
	);
}
