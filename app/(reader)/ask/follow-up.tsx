import { areAskFollowUpsEnabled } from "../../../src/reader/follow-up";
import { FollowUpClient, type FollowUpProps } from "./follow-up-client";

// Server gate for Section 03: when ASK_FOLLOW_UPS is off (default), omit the
// follow-up section completely so the client island is never mounted.
export function FollowUp(props: FollowUpProps) {
  if (!areAskFollowUpsEnabled()) return null;
  return <FollowUpClient {...props} />;
}
