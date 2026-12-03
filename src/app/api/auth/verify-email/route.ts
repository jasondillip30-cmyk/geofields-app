import { verifyEmailCode } from "@/lib/auth/accounts/email-verification";
import { answerVerification, readVerifier, verificationFailed } from "@/lib/auth/verify-email-flow";
import { enterRequestCompanyContext, withCompanyRequest } from "@/lib/db/company-context";

// Spec 3.1: verify the email with the 6-digit code. The account is the signed-in one, else the typed address. One
// generic 400 for every failure (unknown address, wrong, expired, used or over-tried code).
async function handlePOST(request: Request) {
  enterRequestCompanyContext(); // fresh, unbound company context for this request (first, synchronous statement)
  const body = await request.json().catch(() => null);
  const verifier = await readVerifier(request, body?.email);
  if (!verifier.accountId) return verificationFailed();
  const result = await verifyEmailCode(verifier.accountId, body?.code, verifier.ticket, new Date(), verifier.proof);
  return answerVerification(request, verifier, result);
}

export const POST = withCompanyRequest(handlePOST);
