import { handleAskPost } from "./handler";

export async function POST(request: Request) {
  return handleAskPost(request);
}
