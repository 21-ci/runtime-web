import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { describe, expect, it, vi } from "vitest";

import { OrgNetworkDialog } from "@/components/features/admin/org-network-dialog";
import type { AdminOrg } from "@/components/features/admin/admin-api";
import { createQueryClient } from "@/lib/query";
import { server } from "@/test/msw";

import { NetworkPolicyForm } from "./network-policy-form";

describe("NetworkPolicyForm", () => {
  it("saves a port list, then null to inherit, and an empty list means deny all", async () => {
    const user = userEvent.setup();
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(<NetworkPolicyForm id="t" configured={null} canEdit pending={false} onSave={onSave} />);
    await user.click(screen.getByLabelText("Inherit the parent policy"));
    await user.type(screen.getByLabelText("Allowed TCP ports"), "5432{Enter}");
    await user.click(screen.getByRole("button", { name: "Save TCP policy" }));
    expect(onSave).toHaveBeenLastCalledWith([5432]);
    await user.click(screen.getByRole("button", { name: "Remove 5432" }));
    expect(screen.getByText("No raw TCP connections are allowed by this policy.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Save TCP policy" }));
    expect(onSave).toHaveBeenLastCalledWith([]);
  });

  it("rejects out-of-range ports and is read-only without edit rights", async () => {
    const user = userEvent.setup();
    const { unmount } = render(<NetworkPolicyForm id="t" configured={[]} canEdit pending={false} onSave={vi.fn()} />);
    await user.type(screen.getByLabelText("Allowed TCP ports"), "70000{Enter}");
    expect(screen.queryByRole("button", { name: "Remove 70000" })).toBeNull();
    unmount();
    render(<NetworkPolicyForm id="t" configured={[22]} canEdit={false} pending={false} onSave={vi.fn()} />);
    expect(screen.queryByRole("button", { name: "Save TCP policy" })).toBeNull();
    expect(screen.getByText("Only org admins can change the project network policy.")).toBeInTheDocument();
  });
});

describe("OrgNetworkDialog", () => {
  it("loads the tenant plan and patches egress_tcp_ports", async () => {
    const user = userEvent.setup();
    const bodies: unknown[] = [];
    server.use(
      http.get("/api/admin/orgs/acme/plan", () => HttpResponse.json({ egress_tcp_ports: [25] })),
      http.patch("/api/admin/orgs/acme/plan", async ({ request }) => {
        const body = await request.json();
        bodies.push(body);
        return HttpResponse.json(body);
      }),
    );
    const org = { slug: "acme", name: "Acme" } as AdminOrg;
    render(<QueryClientProvider client={createQueryClient()}><OrgNetworkDialog org={org} onClose={() => {}} /></QueryClientProvider>);
    await user.click(await screen.findByLabelText("Inherit the parent policy"));
    await user.click(screen.getByRole("button", { name: "Save TCP policy" }));
    await waitFor(() => expect(bodies).toEqual([{ egress_tcp_ports: null }]));
  });
});
