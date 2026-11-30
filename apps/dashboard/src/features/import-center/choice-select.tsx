"use client";

import { Checkbox } from "@school-clerk/ui/checkbox";
import { cn } from "@school-clerk/ui/cn";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@school-clerk/ui/select";
import { type ReactNode, useId } from "react";

export type Choice = { value: string; label: string; disabled?: boolean };

/** Import Center dropdown built on the shared UI Select. */
export function ChoiceSelect({
	id,
	value,
	onValueChange,
	options,
	placeholder,
	label,
	disabled,
	compact,
	className,
}: {
	id?: string;
	value?: string | null;
	onValueChange: (value: string) => void;
	options: Choice[];
	placeholder: string;
	label?: string;
	disabled?: boolean;
	compact?: boolean;
	className?: string;
}) {
	return (
		<Select
			value={value ?? ""}
			onValueChange={onValueChange}
			disabled={disabled}
		>
			<SelectTrigger
				id={id}
				aria-label={label}
				className={cn(
					compact ? "h-8 w-auto min-w-28 gap-1 px-2 text-xs" : "w-full",
					className,
				)}
			>
				<SelectValue placeholder={placeholder} />
			</SelectTrigger>
			<SelectContent>
				{options.map((option) => (
					<SelectItem
						key={option.value}
						value={option.value}
						disabled={option.disabled}
					>
						{option.label}
					</SelectItem>
				))}
			</SelectContent>
		</Select>
	);
}

/** Labelled checkbox built on the shared UI Checkbox. */
export function CheckField({
	checked,
	onCheckedChange,
	children,
	className,
}: {
	checked: boolean;
	onCheckedChange: (checked: boolean) => void;
	children: ReactNode;
	className?: string;
}) {
	const id = useId();
	return (
		<div className={cn("flex items-start gap-2 text-sm", className)}>
			<Checkbox
				id={id}
				className="mt-0.5"
				checked={checked}
				onCheckedChange={(value) => onCheckedChange(value === true)}
			/>
			<label htmlFor={id}>{children}</label>
		</div>
	);
}
