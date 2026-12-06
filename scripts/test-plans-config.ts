// Plans config and ENABLE_COMPANY_PLANS (OFF by default). No database.
import assert from "node:assert/strict";
import fs from "node:fs";

import { isCompanyPlansEnabled } from "../src/lib/feature-flags";
import {
  ANNUAL_PREPAY_DISCOUNT,
  PLAN_CATALOG,
  annualPriceUsd,
  markPaidPlanCodes,
  planByCode,
  selfServeTrialCodes,
  type PlanCode
} from "../src/lib/plans/catalog";

delete process.env.ENABLE_COMPANY_PLANS;
assert.equal(isCompanyPlansEnabled(), false, "ENABLE_COMPANY_PLANS is OFF by default");
for (const v of ["", "0", "false", "off", "no"]) {
  process.env.ENABLE_COMPANY_PLANS = v;
  assert.equal(isCompanyPlansEnabled(), false, `flag stays OFF for ${JSON.stringify(v)}`);
}
for (const v of ["1", "true", "yes", "on"]) {
  process.env.ENABLE_COMPANY_PLANS = v;
  assert.equal(isCompanyPlansEnabled(), true, `flag ON for ${JSON.stringify(v)}`);
}
delete process.env.ENABLE_COMPANY_PLANS;

assert.equal(ANNUAL_PREPAY_DISCOUNT, 0.15);
const starter = planByCode("starter");
const pro = planByCode("professional");
const business = planByCode("business");
const enterprise = planByCode("enterprise");
assert.equal(starter.monthlyUsd, 500);
assert.equal(starter.rigCap, 3);
assert.deepEqual(starter.rigRange, { min: 1, max: 3 });
assert.equal(pro.monthlyUsd, 1750);
assert.equal(pro.rigCap, 10);
assert.deepEqual(pro.rigRange, { min: 4, max: 10 });
assert.equal(business.monthlyUsd, 3500);
assert.equal(business.rigCap, 20);
assert.deepEqual(business.rigRange, { min: 11, max: 20 });
assert.equal(enterprise.monthlyUsd, 4500);
assert.equal(enterprise.rigCap, null, "Enterprise is contact-us from $4,500, no self-serve cap");
assert.equal(enterprise.contactUs, true);
assert.equal(annualPriceUsd(500), 5100); // 500 * 12 * 0.85
assert.equal(annualPriceUsd(1750), 17850);
assert.deepEqual(selfServeTrialCodes(), ["starter", "professional"]);
assert.deepEqual(markPaidPlanCodes(), ["starter", "professional", "business"]);
const selfServe = selfServeTrialCodes() as readonly string[];
assert.ok(!selfServe.includes("business"));
assert.ok(!selfServe.includes("enterprise"));
assert.ok(!selfServe.includes("pilot"));
const codes = PLAN_CATALOG.map((p) => p.code) as PlanCode[];
assert.deepEqual(codes.filter((c) => c !== "pilot").sort(), ["business", "enterprise", "professional", "starter"]);
for (const plan of PLAN_CATALOG) assert.equal(plan.currency, "USD");

const choosePage = fs.readFileSync("src/app/choose-plan/page.tsx", "utf8");
assert.match(choosePage, /\bnotFound\s*\(/);
assert.doesNotMatch(choosePage, /^\s*"use client"/m, "choose-plan must be a server component so notFound() can return a real 404");
const invoicesPage = fs.readFileSync("src/app/platform/invoices/page.tsx", "utf8");
assert.match(invoicesPage, /\bnotFound\s*\(/);
assert.doesNotMatch(invoicesPage, /^\s*"use client"/m, "platform invoices must be a server component so notFound() can return a real 404");
const settingsPage = fs.readFileSync("src/app/settings/page.tsx", "utf8");
assert.match(settingsPage, /isCompanyPlansEnabled\(\) \? <PlanSettingsCard/);
assert.doesNotMatch(settingsPage, /^\s*"use client"/m);
const chooseForm = fs.readFileSync("src/app/choose-plan/choose-plan-form.tsx", "utf8");
assert.match(chooseForm, /access\.kind === "pilot" \|\| data\.access\.kind === "paid"/, "no trial button for pilot or paid companies");
assert.match(chooseForm, /lockedReason === "NON_PAYMENT"/, "hide trial start and extend when the reason is NON_PAYMENT");
assert.doesNotMatch(chooseForm, /Request 30-day extension/);
assert.match(chooseForm, /Pilot/);
assert.match(fs.readFileSync("docs/company-plans.md", "utf8"), /404 Not found/);
const invoicesBoard = fs.readFileSync("src/app/platform/invoices/invoices-board.tsx", "utf8");
assert.match(invoicesBoard, /companyPlanCode === "pilot"/, "Mark paid for an ex-pilot company needs a required plan picker");
assert.match(invoicesBoard, /code: "starter"/);
assert.match(invoicesBoard, /code: "professional"/);
assert.match(invoicesBoard, /code: "business"/);
assert.match(invoicesBoard, /disabled=\{/, "Mark paid cannot be submitted without a plan choice");
assert.doesNotMatch(invoicesBoard, /value="pilot"/, "the picker must not offer pilot");
assert.doesNotMatch(invoicesBoard, /value="enterprise"/, "the picker must not offer enterprise");

console.log("plans config + ENABLE_COMPANY_PLANS passed: OFF by default, Atlas prices, 15% annual, self-serve trial on Starter and Professional only, flag-off 404, no trial button on pilot/paid");
