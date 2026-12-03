import { Prisma } from "@prisma/client";
import { NextResponse } from "next/server";

import { prisma } from "@/lib/prisma";
import { requireCompanyId } from "@/lib/db/company-context";

import {
  APP_SETTINGS,
  APP_SETTING_KEYS,
  type AppSettingKey,
  type WorkflowSettings
} from "./registry";
import type { ScopedDb, ScopedTransactionClient } from "@/lib/db/scoped-prisma";

type SettingsDb = ScopedDb;

export interface StoredSettingState {
  key: AppSettingKey;
  value: boolean;
  isDefault: boolean;
  needsAttention: boolean;
  version: number | null;
  updatedAt: Date | null;
  updatedById: string | null;
}

export interface WorkflowSettingsState {
  settings: WorkflowSettings;
  entries: Record<AppSettingKey, StoredSettingState>;
  tableMissing: boolean;
}

export class WorkflowSettingsUnavailableError extends Error {
  constructor(cause: unknown) {
    super("Workflow settings could not be read.");
    this.name = "WorkflowSettingsUnavailableError";
    this.cause = cause;
  }
}

export function isMissingSettingsTableError(error: unknown) {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2021";
}

export function parseStoredBoolean(valueJson: string): boolean | null {
  try {
    const parsed = JSON.parse(valueJson) as unknown;
    return typeof parsed === "boolean" ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Reads every workflow switch fresh from the database (no caching, GF-6 spec 4.2).
 * Missing row -> decided default. Unreadable value -> stricter value (logged).
 * Table not created yet -> defaults. Any other failure -> WorkflowSettingsUnavailableError,
 * so decision endpoints can fail closed with 503.
 */
export async function getWorkflowSettingsState(db: SettingsDb = prisma): Promise<WorkflowSettingsState> {
  let rows: Array<{ key: string; valueJson: string; version: number; updatedAt: Date; updatedById: string | null }> = [];
  let tableMissing = false;
  try {
    rows = await db.appSetting.findMany({
      where: { companyId: requireCompanyId("settings read"), key: { in: [...APP_SETTING_KEYS] } },
      select: { key: true, valueJson: true, version: true, updatedAt: true, updatedById: true }
    });
  } catch (error) {
    if (!isMissingSettingsTableError(error)) {
      throw new WorkflowSettingsUnavailableError(error);
    }
    tableMissing = true;
  }

  const byKey = new Map(rows.map((row) => [row.key, row]));
  const entries = {} as Record<AppSettingKey, StoredSettingState>;
  const settings = {} as WorkflowSettings;
  for (const definition of APP_SETTINGS) {
    const row = byKey.get(definition.key);
    let value = definition.defaultValue;
    let needsAttention = false;
    if (row) {
      const parsed = parseStoredBoolean(row.valueJson);
      if (parsed === null) {
        needsAttention = true;
        value = definition.stricterValue;
        console.warn("[app-settings] unreadable stored value; using the stricter value", { key: definition.key });
      } else {
        value = parsed;
      }
    }
    settings[definition.key] = value;
    entries[definition.key] = {
      key: definition.key,
      value,
      isDefault: !row,
      needsAttention,
      version: row?.version ?? null,
      updatedAt: row?.updatedAt ?? null,
      updatedById: row?.updatedById ?? null
    };
  }
  return { settings, entries, tableMissing };
}

export async function getWorkflowSettings(db: SettingsDb = prisma): Promise<WorkflowSettings> {
  return (await getWorkflowSettingsState(db)).settings;
}

/** For decision endpoints: settings, or a 503 response that approves nothing. */
export async function loadWorkflowSettingsForDecision(db: SettingsDb = prisma) {
  try {
    return { ok: true as const, settings: await getWorkflowSettings(db) };
  } catch (error) {
    if (!(error instanceof WorkflowSettingsUnavailableError)) throw error;
    console.error("[app-settings] settings read failed; refusing the decision", {
      errorName: error.cause instanceof Error ? error.cause.name : "UnknownError"
    });
    return {
      ok: false as const,
      response: NextResponse.json({ message: "Settings could not be checked. Try again." }, { status: 503 })
    };
  }
}
