import { JoinCard } from "@/app/invite/join-shared";

export default async function InvitePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  return <JoinCard kind="invite" token={token} />;
}
