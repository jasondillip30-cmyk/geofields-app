import { Prisma } from "@prisma/client";

import { auditActorFromSession, recordAuditLog } from "@/lib/audit";
import type { AuthSession } from "@/lib/auth/session-types";
import { prisma } from "@/lib/prisma";
import { transitionalCompanyId } from "@/lib/db/company-context";

import { getWorkflowSettingsState, isMissingSettingsTableError, WorkflowSettingsUnavailableError } from "./read";
import { getSettingDefinition, type AppSettingKey } from "./registry";

export const ADMIN_SETTINGS_AUDIT_MODULE = "admin_settings";
export const REASON_MIN = 5;
export const REASON_MAX = 300;

export type ChangeSettingResult =
  | { status: 200; changed: boolean; value: boolean; version: number | null }
  | { status: 400 | 409 | 500 | 503; message: string };

export function validateSettingChangeBody(body: unknown):
  | { ok: true; value: boolean; reason: string; expectedValue: boolean }
  | { ok: false; message: string } {
  const record = body && typeof body === "object" ? (body as Record<string, unknown>) : null;
  if (!record || typeof record.value !== "boolean") {
    return { ok: false, message: "value must be true or false." };
  }
  if (typeof record.expectedValue !== "boolean") {
    return { ok: false, message: "expectedValue must be true or false." };
  }
  const reason = typeof record.reason === "string" ? record.reason.trim() : "";
  if (reason.length < REASON_MIN || reason.length > REASON_MAX) {
    return { ok: false, message: `A reason of ${REASON_MIN} to ${REASON_MAX} characters is required.` };
  }
  return { ok: true, value: record.value, reason, expectedValue: record.expectedValue };
}

class SettingConflictError extends Error {}

/**
 * Changes one switch. The stored row and its audit entry are written in one transaction, so a
 * change without an audit record cannot exist. Optimistic version checks make concurrent
 * changes from two Admins resolve to exactly one success and one 409.
 */
export async function changeAppSetting(input: {
  key: AppSettingKey;
  value: boolean;
  reason: string;
  expectedValue: boolean;
  session: AuthSession;
}): Promise<ChangeSettingResult> {
  const definition = getSettingDefinition(input.key);
  if (!definition) return { status: 400, message: "Unknown setting." };
  const settingsCompanyId = transitionalCompanyId("settings write");
  try {
    return await prisma.$transaction(async (tx) => {
      const state = await getWorkflowSettingsState(tx);
      if (state.tableMissing) {
        return { status: 503 as const, message: "Settings are not ready yet." };
      }
      const current = state.entries[input.key];
      if (input.expectedValue !== current.value) {
        return { status: 409 as const, message: "Someone changed this just now. Refresh." };
      }
      if (input.value === current.value && !current.needsAttention) {
        return { status: 200 as const, changed: false, value: current.value, version: current.version };
      }

      const valueJson = JSON.stringify(input.value);
      let version = 1;
      if (current.version === null) {
        await tx.appSetting.create({ data: { companyId: settingsCompanyId, key: input.key, valueJson, version, updatedById: input.session.userId } });
      } else {
        version = current.version + 1;
        const updated = await tx.appSetting.updateMany({
          where: { companyId: settingsCompanyId, key: input.key, version: current.version },
          data: { valueJson, version, updatedById: input.session.userId }
        });
        if (updated.count !== 1) throw new SettingConflictError();
      }

      await recordAuditLog({
        db: tx,
        module: ADMIN_SETTINGS_AUDIT_MODULE,
        entityType: "app_setting",
        entityId: input.key,
        action: "setting_changed",
        description: `${input.session.name} (${roleLabel(input.session.role)}) turned ${input.value ? "ON" : "OFF"} '${definition.label}'. Reason: ${input.reason}`,
        before: { value: current.value },
        after: { value: input.value, reason: input.reason, version },
        actor: auditActorFromSession(input.session)
      });
      return { status: 200 as const, changed: true, value: input.value, version };
    });
  } catch (error) {
    if (
      error instanceof SettingConflictError ||
      (error instanceof Prisma.PrismaClientKnownRequestError && (error.code === "P2002" || error.code === "P2034"))
    ) {
      return { status: 409, message: "Someone changed this just now. Refresh." };
    }
    if (isMissingSettingsTableError(error)) {
      return { status: 503, message: "Settings are not ready yet." };
    }
    if (error instanceof WorkflowSettingsUnavailableError) {
      return { status: 503, message: "Settings could not be checked. Try again." };
    }
    console.error("[app-settings] change failed; nothing was saved", {
      key: input.key,
      errorName: error instanceof Error ? error.name : "UnknownError"
    });
    return { status: 500, message: "Setting not saved. Try again." };
  }
}

function roleLabel(role: string) {
  return role.charAt(0) + role.slice(1).toLowerCase();
}
