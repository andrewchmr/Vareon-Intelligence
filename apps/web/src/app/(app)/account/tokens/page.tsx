import type { Metadata } from "next";

import { PersonalTokensView } from "@/components/account/personal-tokens-view";
import { PageHeader } from "@/components/page-header";

export const metadata: Metadata = { title: "Personal access tokens" };

export default function PersonalTokensPage() {
  return (
    <>
      <PageHeader
        title="Personal access tokens"
        description="Tokens for scripts, curl and Postman. A token acts as you, with your current role and clients."
      />
      <div className="pb-10">
        <PersonalTokensView />
      </div>
    </>
  );
}
