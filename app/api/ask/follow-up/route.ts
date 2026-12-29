import { handleFollowUpPost } from "./handler";

export async function POST(request: Request) {
  return handleFollowUpPost(request);
}
