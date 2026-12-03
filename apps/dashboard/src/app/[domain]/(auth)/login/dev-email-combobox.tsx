"use client";

import { useMemo, useState } from "react";
import { ChevronsUpDown } from "lucide-react";
import { Button } from "@school-clerk/ui/button";
import { Badge } from "@school-clerk/ui/badge";
import { Field, FieldDescription, FieldLabel } from "@school-clerk/ui/field";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@school-clerk/ui/command";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@school-clerk/ui/popover";

export type QuickLoginUser = {
  id: string;
  email: string;
  name: string | null;
  role: string | null;
};

export default function DevEmailCombobox({
  onSelect,
  passwordlessAvailable,
  users,
  value,
}: {
  onSelect: (user: QuickLoginUser) => void;
  passwordlessAvailable: boolean;
  users: QuickLoginUser[];
  value: string;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const selectedUser = users.find((user) => user.id === value) ?? null;
  const normalizedQuery = query.trim().toLowerCase();
  const filteredUsers = useMemo(() => {
    if (!normalizedQuery) {
      return users.slice(0, 30);
    }

    return users
      .filter((user) =>
        [user.name ?? "", user.email, user.role ?? "User"]
          .join(" ")
          .toLowerCase()
          .includes(normalizedQuery),
      )
      .slice(0, 30);
  }, [normalizedQuery, users]);

  function selectUser(user: QuickLoginUser) {
    onSelect(user);
    setQuery("");
    setOpen(false);
  }

  return (
    <Field>
      <FieldLabel htmlFor="email">Local account picker</FieldLabel>
      <FieldDescription className="break-words">
        {passwordlessAvailable
          ? "Local QA: pick an @ishaq.qa.test account to sign in without a password."
          : "Select an existing account for this school, then enter its password to sign in."}
      </FieldDescription>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button
            aria-expanded={open}
            id="email"
            className="min-h-11 w-full justify-between px-3 text-left font-normal"
            type="button"
            variant="outline"
          >
            <span className="min-w-0 truncate">
              {selectedUser?.email ?? "Select account"}
            </span>
            <ChevronsUpDown className="size-4 shrink-0 text-muted-foreground" />
          </Button>
        </PopoverTrigger>
        <PopoverContent
          align="start"
          className="w-96 max-w-[calc(100vw-2rem)] p-1"
        >
          <Command shouldFilter={false}>
            <CommandInput
              onValueChange={setQuery}
              placeholder="Search account"
              value={query}
            />
            <CommandList>
              {filteredUsers.length > 0 ? (
                <CommandGroup>
                  {filteredUsers.map((user) => (
                    <CommandItem
                      key={user.id}
                      className="min-h-11"
                      onSelect={() => selectUser(user)}
                      value={user.email}
                    >
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-medium">
                          {user.name || user.email} - {user.role || "User"}
                        </p>
                        <p className="truncate text-xs text-muted-foreground">
                          {user.email}
                        </p>
                      </div>
                      <Badge
                        variant="secondary"
                        className="shrink-0 capitalize"
                      >
                        {user.role || "User"}
                      </Badge>
                    </CommandItem>
                  ))}
                </CommandGroup>
              ) : (
                <CommandEmpty>No accounts found.</CommandEmpty>
              )}
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>
    </Field>
  );
}
