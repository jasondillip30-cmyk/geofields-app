import { NextResponse, type NextRequest } from "next/server";
import { requireAnyApiPermission } from "@/lib/auth/api-guard";
import { isReceiptDate } from "@/lib/receipt-currency";
import { lookupBotUsdQuote } from "@/lib/receipt-bot-rates";
import { withCompanyRequest } from "@/lib/db/company-context";

async function handleGET(request: NextRequest) {
  const auth = await requireAnyApiPermission(request, ["inventory:view", "requisitions:view"]);
  if (!auth.ok) return auth.response;
  const date = request.nextUrl.searchParams.get("date");
  if (!isReceiptDate(date)) return NextResponse.json({ message: "Enter a valid receipt date first." }, { status: 400 });
  const quote = await lookupBotUsdQuote(date).catch(() => null);
  return quote
    ? NextResponse.json({ quote }, { headers: { "Cache-Control": "private, no-store" } })
    : NextResponse.json({ message: "No Bank of Tanzania rate could be verified. A manager can enter a documented rate." }, { status: 503 });
}

export const GET = withCompanyRequest(handleGET);
