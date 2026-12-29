import { handleVerifyHumanPost } from "./handler";

export async function POST(request: Request) {
  return handleVerifyHumanPost(request);
}
