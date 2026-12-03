import { JoinCard } from "@/app/invite/join-shared";

export default async function JoinPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  return <JoinCard kind="join" token={token} />;
}
