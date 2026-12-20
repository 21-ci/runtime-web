import { createFileRoute } from "@tanstack/react-router";

import { RuntimePage } from "@/components/features/runtime/runtime-page";

export const Route = createFileRoute("/admin/runtime")({
  component: RuntimePage,
});
