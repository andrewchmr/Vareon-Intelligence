import Link from "next/link";
import { redirect } from "next/navigation";

import { getSessionToken } from "@/lib/auth/session";

import { SwaggerView } from "./swagger-view";

export const metadata = { title: "API docs" };

/** Route ini di LUAR grup `(app)` (hanya root layout, tanpa app shell) dan `proxy.ts` mengecualikan
 * path berawalan `api`, jadi sesi dicek sendiri di sini. */
export default async function ApiDocsPage() {
  if (!(await getSessionToken())) redirect("/login");

  return (
    <div className="min-h-screen bg-white text-[#3b4151]">
      <div className="border-b border-[#d8dde7] bg-[#f7f7f7] px-4 py-2 text-sm">
        Generate a personal access token to use curl/Postman:{" "}
        <Link href="/account/tokens" className="font-semibold text-[#4990e2] underline">
          Personal access tokens
        </Link>
      </div>
      <SwaggerView />
    </div>
  );
}
