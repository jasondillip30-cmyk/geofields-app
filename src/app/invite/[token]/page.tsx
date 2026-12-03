import { JoinCard } from "@/app/invite/join-shared";

// Legacy link shape (/invite/<token>), from before Sentinel S3: the card stores the token for this tab and replaces the
// address with /invite at once. New links are /invite#token=..., served by src/app/invite/page.tsx.
export default async function InviteTokenPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  return <JoinCard kind="invite" legacyToken={token} />;
}
