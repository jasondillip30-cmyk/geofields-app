import { NextResponse, type NextRequest } from "next/server";

import { AuthConfigurationError } from "@/lib/auth/secret";
import { getActiveSessionFromRequest } from "@/lib/auth/active-session";
import { withCompanyRequest } from "@/lib/db/company-context";

async function handleGET(request: NextRequest) {
  let session = null;
  try {
    session = await getActiveSessionFromRequest(request);
  } catch (error) {
    if (error instanceof AuthConfigurationError) {
      return NextResponse.json(
        { message: "Server auth configuration error: missing AUTH_SECRET." },
        { status: 500 }
      );
    }
    throw error;
  }

  if (!session) {
    return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
  }

  return NextResponse.json({
    user: {
      id: session.userId,
      userId: session.userId,
      email: session.email,
      name: session.name,
      role: session.role
    }
  });
}

export const GET = withCompanyRequest(handleGET);
