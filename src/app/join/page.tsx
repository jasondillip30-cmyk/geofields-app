import { JoinCard } from "@/app/invite/join-shared";

// /join#token=... (Sentinel S3): the token is in the URL fragment, which the browser never sends to the server.
export default function JoinPage() {
  return <JoinCard kind="join" />;
}
