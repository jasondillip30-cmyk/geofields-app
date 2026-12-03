import { verifyEmailLink } from "@/lib/auth/accounts/email-verification";
import { answerVerification, readVerifier } from "@/lib/auth/verify-email-flow";
import { enterRequestCompanyContext, withCompanyRequest } from "@/lib/db/company-context";

// Spec 3.1: the emailed link. The page /verify-email/link shows a button that POSTs the token here, so a mail
// scanner that opens the link does not use it up. Same answers as the code route.
async function handlePOST(request: Request) {
  enterRequestCompanyContext(); // fresh, unbound company context for this request (first, synchronous statement)
  const body = await request.json().catch(() => null);
  const verifier = await readVerifier(request);
  const result = await verifyEmailLink(body?.token, verifier.ticket, new Date(), verifier.proof);
  return answerVerification(request, verifier, result);
}

export const POST = withCompanyRequest(handlePOST);
