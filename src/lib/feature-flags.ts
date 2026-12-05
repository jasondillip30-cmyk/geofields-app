function isFlagEnabled(value: string | undefined) {
  if (!value) {
    return false;
  }
  const normalized = value.trim().toLowerCase();
  return normalized === "1" || normalized === "true" || normalized === "yes" || normalized === "on";
}

export function isAssistantExperienceEnabled() {
  return isFlagEnabled(process.env.NEXT_PUBLIC_ENABLE_ASSISTANT_EXPERIENCE);
}

export function isDashboardSmartRecommendationsEnabled() {
  return isFlagEnabled(process.env.NEXT_PUBLIC_ENABLE_DASHBOARD_SMART_RECOMMENDATIONS);
}

export function isWorkspaceLaunchEnabled() {
  const value = process.env.NEXT_PUBLIC_ENABLE_WORKSPACE_LAUNCH;
  if (typeof value === "undefined") {
    return true;
  }
  return isFlagEnabled(value);
}

export function isForecastingEnabled() {
  return isFlagEnabled(process.env.NEXT_PUBLIC_ENABLE_FORECASTING);
}

/**
 * Self-serve "Create a company" (POST /api/companies, the setup wizard entry points). Server-only flag, OFF unless
 * ENABLE_COMPANY_SIGNUP is set to 1/true/yes/on (spec multi-company.md 3.6). Turning it on in production needs
 * Jason's OK at deploy time. When OFF the endpoint answers 404 and the UI hides every entry point.
 */
export function isCompanySignupEnabled() {
  return isFlagEnabled(process.env.ENABLE_COMPANY_SIGNUP);
}

/**
 * Plan, trial, pilot and invoice-request surfaces. Server-only flag, OFF unless ENABLE_COMPANY_PLANS is
 * 1/true/yes/on. Turning it on in production needs Jason's OK at deploy time. When OFF the routes answer 404
 * and the write/rig-cap guards do not run.
 */
export function isCompanyPlansEnabled() {
  return isFlagEnabled(process.env.ENABLE_COMPANY_PLANS);
}
