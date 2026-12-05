import { NextResponse, type NextRequest } from "next/server";

import { getActiveSessionFromRequest } from "@/lib/auth/active-session";
import { refuseUnlessCompanyWritable } from "@/lib/plans/assert-company-writable";
import {
  normalizeScopeMode,
  toMessageDto,
  toThreadSummaryDto,
  mapScopeToDb
} from "@/lib/ai/copilot-chat";
import { prisma } from "@/lib/prisma";
import { withCompanyRequest } from "@/lib/db/company-context";

async function handleGET(
  request: NextRequest,
  { params }: { params: Promise<{ threadId: string }> }
) {
  const session = await getActiveSessionFromRequest(request);
  if (!session) {
    return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
  }

  const { threadId } = await params;
  if (!threadId) {
    return NextResponse.json({ message: "threadId is required." }, { status: 400 });
  }

  const thread = await prisma.copilotChatThread.findFirst({
    where: {
      id: threadId,
      userId: session.userId
    },
    include: {
      messages: {
        orderBy: { createdAt: "asc" }
      },
      _count: {
        select: { messages: true }
      }
    }
  });

  if (!thread) {
    return NextResponse.json({ message: "Chat thread not found." }, { status: 404 });
  }

  return NextResponse.json({
    data: {
      thread: toThreadSummaryDto({
        thread,
        messageCount: thread._count.messages,
        lastMessage: thread.messages[thread.messages.length - 1] || null
      }),
      messages: thread.messages.map(toMessageDto)
    }
  });
}

async function handlePATCH(
  request: NextRequest,
  { params }: { params: Promise<{ threadId: string }> }
) {
  const session = await getActiveSessionFromRequest(request);
  if (!session) {
    return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
  }
  const refused = await refuseUnlessCompanyWritable(request, session.companyId);
  if (refused) return refused;

  const { threadId } = await params;
  if (!threadId) {
    return NextResponse.json({ message: "threadId is required." }, { status: 400 });
  }

  const existing = await prisma.copilotChatThread.findFirst({
    where: {
      id: threadId,
      userId: session.userId
    }
  });

  if (!existing) {
    return NextResponse.json({ message: "Chat thread not found." }, { status: 404 });
  }

  const body = (await request.json().catch(() => null)) as
    | {
        title?: string;
        scopeMode?: string;
        currentPageKey?: string | null;
      }
    | null;

  const title =
    typeof body?.title === "string"
      ? body.title.trim().slice(0, 120)
      : undefined;
  const scopeMode =
    typeof body?.scopeMode === "string" ? normalizeScopeMode(body.scopeMode) : undefined;
  const currentPageKey =
    typeof body?.currentPageKey === "string"
      ? body.currentPageKey.trim().slice(0, 80) || null
      : body?.currentPageKey === null
        ? null
        : undefined;

  if (title !== undefined && !title) {
    return NextResponse.json({ message: "title cannot be empty." }, { status: 400 });
  }

  const updated = await prisma.copilotChatThread.update({
    where: { id: threadId },
    data: {
      ...(title !== undefined ? { title } : {}),
      ...(scopeMode !== undefined ? { scopeMode: mapScopeToDb(scopeMode) } : {}),
      ...(currentPageKey !== undefined ? { currentPageKey } : {})
    },
    include: {
      messages: {
        orderBy: { createdAt: "desc" },
        take: 1
      },
      _count: {
        select: { messages: true }
      }
    }
  });

  return NextResponse.json({
    data: toThreadSummaryDto({
      thread: updated,
      messageCount: updated._count.messages,
      lastMessage: updated.messages[0] || null
    })
  });
}

async function handleDELETE(
  request: NextRequest,
  { params }: { params: Promise<{ threadId: string }> }
) {
  const session = await getActiveSessionFromRequest(request);
  if (!session) {
    return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
  }
  const refused = await refuseUnlessCompanyWritable(request, session.companyId);
  if (refused) return refused;

  const { threadId } = await params;
  if (!threadId) {
    return NextResponse.json({ message: "threadId is required." }, { status: 400 });
  }

  const existing = await prisma.copilotChatThread.findFirst({
    where: {
      id: threadId,
      userId: session.userId
    },
    select: { id: true }
  });

  if (!existing) {
    return NextResponse.json({ message: "Chat thread not found." }, { status: 404 });
  }

  await prisma.copilotChatThread.delete({ where: { id: threadId } });
  return NextResponse.json({ ok: true });
}

export const GET = withCompanyRequest(handleGET);
export const PATCH = withCompanyRequest(handlePATCH);
export const DELETE = withCompanyRequest(handleDELETE);
