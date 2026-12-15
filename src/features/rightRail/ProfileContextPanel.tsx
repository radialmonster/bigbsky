import type { Profile } from "../../api";
import { displayName } from "../../sources";
import { Avatar } from "../common/Avatar";
import { ReaderLink } from "../common/ReaderLink";

export function ProfileContextPanel({ actor, profile }: { actor: string; profile: Profile | null }) {
  return (
    <section className="profile-panel">
      <Avatar profile={profile ?? undefined} />
      <h2>{displayName(profile ?? undefined)}</h2>
      <p>@{profile?.handle || actor}</p>
      {profile?.description && <p className="profile-description">{profile.description}</p>}
      <dl>
        <div>
          <dt>Followers</dt>
          <dd><ReaderLink className="post-link" href={`/profile/${encodeURIComponent(actor)}/followers`}>{profile?.followersCount?.toLocaleString() ?? "-"}</ReaderLink></dd>
        </div>
        <div>
          <dt>Posts</dt>
          <dd>{profile?.postsCount?.toLocaleString() ?? "-"}</dd>
        </div>
      </dl>
    </section>
  );
}
