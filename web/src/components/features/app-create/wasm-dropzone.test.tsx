import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { WasmDropzone } from "./wasm-dropzone";

afterEach(cleanup);

describe("WasmDropzone", () => {
  it("choosing another file or removing one never submits the surrounding form", () => {
    const submit = vi.fn((e: { preventDefault: () => void }) => e.preventDefault());
    const file = new File([new Uint8Array([0, 0x61, 0x73, 0x6d])], "app.wasm");
    render(
      <form onSubmit={submit}>
        <WasmDropzone file={file} onFile={() => {}} onReport={() => {}} />
      </form>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Choose another file" }));
    fireEvent.click(screen.getByRole("button", { name: "Remove file" }));
    expect(submit).not.toHaveBeenCalled();
  });
});
