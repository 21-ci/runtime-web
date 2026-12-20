import { createFileRoute, redirect } from "@tanstack/react-router";

// /admin has no page of its own: the parent route checks instance admin, then this sends the
// caller to the runtime connection, the root of the Instance area.
export const Route = createFileRoute("/admin/")({
  beforeLoad: () => {
    throw redirect({ to: "/admin/runtime" });
  },
});
