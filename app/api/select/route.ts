import { handleSelectPost } from "./handler";

export async function POST(request: Request) {
  return handleSelectPost(request);
}
