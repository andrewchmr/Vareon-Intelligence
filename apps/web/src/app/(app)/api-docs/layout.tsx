import type { Metadata } from "next";

import { PageHeader } from "@/components/page-header";

export const metadata: Metadata = { title: "API docs" };

export default function ApiDocsLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <PageHeader
        title="API docs"
        description="Every cti-api endpoint, read live from the running API. Requests are sent with your current session and active client, so you only reach what your role allows."
      />
      {children}
    </>
  );
}
