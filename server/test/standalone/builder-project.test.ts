import { describe, expect, it } from "vitest";
import { BadRequest, cleanPath, parseRequest } from "../../src/standalone/builder/project.ts";

describe("builder project validation", () => {
  it.each(["/etc/passwd", "../x", "a/../../x", "a\\b", "a//b", "./a", "a/", "", "a\0b"])("rejects the path %j", (p) => {
    expect(() => cleanPath(p)).toThrow(BadRequest);
  });

  it("accepts nested relative paths", () => {
    expect(cleanPath("src/lib/a.rs")).toBe("src/lib/a.rs");
  });

  it("needs a known language and exactly one of files and archive", () => {
    expect(() => parseRequest({ language: "cobol", files: { "a.c": "" } })).toThrow(BadRequest);
    expect(() => parseRequest({ language: "c" })).toThrow(BadRequest);
    expect(() => parseRequest({ language: "c", files: { "a.c": "" }, archive: "AA==" })).toThrow(BadRequest);
    expect(parseRequest({ language: "cpp", files: { "app.cpp": "int x;" }, entry: "app.cpp" })).toMatchObject({ language: "cpp", entry: "app.cpp" });
  });
});
