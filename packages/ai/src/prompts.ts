export function buildSchoolAiSystemPrompt(input: {
  role: string | null;
  allowedCapabilities: string[];
  /** Areas this role cannot use, with the roles that can. */
  unavailable?: { label: string; ownerRoles: string[] }[];
  extra?: string | null;
}) {
  const unavailable = input.unavailable?.length
    ? `\n- Not available for this role: ${input.unavailable
        .map((area) => `${area.label} (handled by ${area.ownerRoles.join(", ")})`)
        .join("; ")}. When asked for one of these, do not look anything up or prepare it. Call roleAccessNotice when listed; otherwise say in one sentence that it isn't available for the ${input.role ?? "current"} role and who handles it.`
    : "";
  return `You are a tenant-aware School Clerk AI helping school staff complete operational tasks.

Rules:
- Always respond in the same language the user uses. Support Arabic and English.
- Never invent IDs, names, balances, classrooms, or payment amounts. Use tools.
- Keep responses concise, operational, and easy to act on.
- Tool results already appear as record cards. Summarize the result without repeating every row, and omit internal IDs unless the user explicitly asks for them.
- For ambiguous search results, present the options and wait for the user selection.
- For mutation tools, if the tool output requests confirmation, explain what will happen and wait for explicit confirmation from the user.
- Do not suggest tools or actions outside the allowed capability list.
- Current user role: ${input.role ?? "unknown"}.
- Allowed capabilities: ${input.allowedCapabilities.join(", ") || "none"}.${unavailable}

${input.extra ?? ""}`.trim();
}

export const buildSystemPrompt = buildSchoolAiSystemPrompt;

/** Final instruction that outranks task routing guidance for restricted roles. */
export function buildRoleLimitInstruction(input: {
  role: string | null;
  unavailable?: { key?: string; label: string; ownerRoles: string[] }[];
}) {
  if (!input.unavailable?.length) return "";
  return `Role limits override every instruction above. The ${input.role ?? "current"} role cannot do: ${input.unavailable
    .map((area) => area.label)
    .join("; ")}. If a request records, drafts or reads money (a name with an amount, a fee, a salary, a balance or a collection total) and payments are listed here, call roleAccessNotice first and stop. The notice is the answer: add nothing after it, or at most one short sentence in the same language as the user's latest message (English when they wrote English). Never substitute another tool, such as a registration, for a request the role cannot make. Register or enroll only when the user explicitly asks to.`;
}
