import { BadgeCheck, ShieldCheck } from "lucide-react";
import type { Profile } from "../../api";
import { displayName } from "../../sources";

// Display name plus Bluesky's verification mark. Trusted verifiers (accounts
// allowed to verify others) get a shield so they read differently.
export function AuthorName({ profile }: { profile?: Partial<Profile> }) {
  const trusted = profile?.verification?.trustedVerifierStatus === "valid";
  const verified = profile?.verification?.verifiedStatus === "valid";
  const label = trusted ? "Trusted verifier" : "Verified account";
  const Icon = trusted ? ShieldCheck : BadgeCheck;
  return (
    <>
      {displayName(profile as Profile | undefined)}
      {(trusted || verified) && (
        <span className="verified-badge" role="img" aria-label={label} title={label}>
          <Icon size="1em" aria-hidden="true" />
        </span>
      )}
    </>
  );
}
