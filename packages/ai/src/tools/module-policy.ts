import { canAccessModules, type ModuleId, type ResolvedModuleAccess } from "@school-clerk/utils/module-config";
import type { AiCapabilityKey } from "../capabilities";

type ToolPolicy = {
  capability: AiCapabilityKey;
  modules: readonly ModuleId[];
  /** Narrows a shared capability to fewer roles for this one tool. */
  roles?: readonly string[];
};

// Requirements follow the data each tool actually reads/writes, not the broad
// capability label. These are not universal module dependencies or grants.
const toolPolicies = {
  readPaymentEvidence: { capability: "finance.read", modules: ["BILLING_FINANCE"] },
  prepareStudentCollection: { capability: "finance.write", modules: ["STUDENT_MANAGEMENT", "BILLING_FINANCE"] },
  prepareStaffSalary: { capability: "finance.write", modules: ["STAFF_MANAGEMENT", "BILLING_FINANCE"] },
  prepareAccountTransfer: { capability: "finance.write", modules: ["BILLING_FINANCE"] },
  prepareStudentRegistration: { capability: "students.enrollment", modules: ["STUDENT_MANAGEMENT", "ACADEMIC_PROGRAMS"] },
  prepareStudentCorrection: { capability: "students.enrollment", modules: ["STUDENT_MANAGEMENT"] },
  readSchoolCollections: { capability: "finance.read", modules: ["BILLING_FINANCE"] },
  preparePaymentCorrection: { capability: "finance.write", modules: ["BILLING_FINANCE"] },
  prepareSchoolExpense: { capability: "finance.write", modules: ["BILLING_FINANCE"], roles: ["Admin", "Accountant"] },
  readOutstandingFees: { capability: "finance.read", modules: ["STUDENT_MANAGEMENT", "BILLING_FINANCE"] },
  prepareGuardianMessages: { capability: "finance.write", modules: ["STUDENT_MANAGEMENT", "BILLING_FINANCE"] },
  searchStudents: { capability: "students.read", modules: ["STUDENT_MANAGEMENT", "ACADEMIC_PROGRAMS"],
	},
  listClassrooms: { capability: "students.enrollment", modules: ["ACADEMIC_PROGRAMS"],
	},
	moveStudentClass: {
		capability: "students.enrollment",
		modules: ["STUDENT_MANAGEMENT", "ACADEMIC_PROGRAMS"],
	},
  enrollStudent: { capability: "students.enrollment", modules: ["STUDENT_MANAGEMENT", "ACADEMIC_PROGRAMS"],
	},
  getStudentPaymentData: { capability: "finance.read", modules: ["STUDENT_MANAGEMENT", "BILLING_FINANCE"],
	},
  receiveStudentPayment: { capability: "finance.write", modules: ["STUDENT_MANAGEMENT", "BILLING_FINANCE"],
	},
  searchInventoryItems: { capability: "inventory.read", modules: ["INVENTORY_ASSETS"],
	},
  createInventoryItem: { capability: "inventory.write", modules: ["INVENTORY_ASSETS"],
	},
  recordInventoryIssuance: { capability: "inventory.write", modules: ["INVENTORY_ASSETS"],
	},
  searchStaffMembers: { capability: "staff.read", modules: ["STAFF_MANAGEMENT", "ACADEMIC_PROGRAMS", "ATTENDANCE"],
		roles: ["Admin", "HR"],
	},
  getTeacherWorkspaceSummary: { capability: "staff.read", modules: ["STAFF_MANAGEMENT", "ASSESSMENT_AND_EXAMS", "ATTENDANCE"],
	},
  prepareClassAttendance: { capability: "attendance.write", modules: ["ATTENDANCE"] },
  readResultsSummary: { capability: "assessments.read", modules: ["RESULTS_AND_REPORTS"] },
  openReportCards: { capability: "assessments.read", modules: ["RESULTS_AND_REPORTS"] },
  getStudentAttendanceHistory: { capability: "attendance.read", modules: ["ATTENDANCE"],
	},
  recordAssessmentScores: { capability: "assessments.write", modules: ["ASSESSMENT_AND_EXAMS"],
	},
  searchGuardians: { capability: "parents.read", modules: ["PARENT_PORTAL"] },
} satisfies Record<string, ToolPolicy>;
const toolPolicyMap: Record<string, ToolPolicy> = toolPolicies;

export function getSchoolAiToolPolicy(toolName: string): ToolPolicy | null {
  if (!Object.hasOwn(toolPolicies, toolName)) return null;
  return toolPolicyMap[toolName] ?? null;
}

export function canUseSchoolAiTool(
  toolName: string,
  access: ResolvedModuleAccess,
  capabilities: readonly AiCapabilityKey[],
  role?: string | null,
) {
  const policy = getSchoolAiToolPolicy(toolName);
  if (policy?.roles && role !== undefined && !(role && policy.roles.includes(role)))
    return false;
  return Boolean(policy && capabilities.includes(policy.capability) &&
    canAccessModules(access, ["AI_ASSISTANT", ...policy.modules]));
}

export function hasSchoolAiCapabilityModules(capability: AiCapabilityKey, access: ResolvedModuleAccess) {
  return Object.entries(toolPolicies).some(([name, policy]) =>
    policy.capability === capability && canUseSchoolAiTool(name, access, [capability]));
}

export function getSchoolAiAvailableToolNames(
  access: ResolvedModuleAccess,
  capabilities: readonly AiCapabilityKey[],
  role?: string | null,
) {
  return Object.keys(toolPolicies).filter((name) => canUseSchoolAiTool(name, access, capabilities, role));
}

export class SchoolAiToolAccessError extends Error {
  constructor(message = "This tool is no longer available in the current workspace.") {
    super(message);
    this.name = "SchoolAiToolAccessError";
  }
}
