import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, expect, test } from "vitest";

const root = fileURLToPath(new URL("../", import.meta.url));
beforeAll(() => { execFileSync("npm", ["run", "build"], { cwd: root }); });
const cli = (args: string[], input?: string) => {
  const r = spawnSync("node", [join(root, "dist/cli.js"), ...args], { encoding: "utf8", input, cwd: tmpdir() });
  return { out: r.stdout, err: r.stderr, code: r.status };
};
const file = (path: string) => readFileSync(join(root, path), "utf8");

test("writes the files in rules/", () => {
  expect(cli(["protovalidate"]).out).toBe(file("rules/checknet/spam.proto"));
  expect(cli(["kubernetes"]).out).toBe(file("rules/kubernetes/secrets.yaml"));
  const out = join(mkdtempSync(join(tmpdir(), "cli-")), "deny.yaml");
  expect(cli(["kubernetes", "--deny", "-o", out])).toEqual({ out: `Wrote ${out}\n`, err: "", code: 0 });
  expect(readFileSync(out, "utf8")).toBe(file("rules/kubernetes/secrets-deny.yaml"));
});

test("passes its options on", () => {
  const { out } = cli(["protovalidate", "--package", "acme.v1", "--rule", "clean", "--number", "60000", "--max-chars", "10", "--message", "no", "--go-package", "acme.dev/x"]);
  for (const part of ["package acme.v1;", "optional bool clean = 60000", "longer than 10 characters", 'option go_package = "acme.dev/x"']) expect(out).toContain(part);
  expect(cli(["kubernetes", "--name", "acme"]).out).toContain("name: acme-limit");
});

test("test: 0 for nothing found, 1 for a finding", () => {
  expect(cli(["test", "spam", "FREE prize! Call 0900123456 now"])).toMatchObject({ code: 1, out: expect.stringMatching(/^SPAM /) });
  expect(cli(["test", "spam", "see you at lunch"])).toMatchObject({ code: 0, out: expect.stringMatching(/^OK /) });
  expect(cli(["test", "secret", "DB_PASSWORD=admin"])).toMatchObject({ code: 1, out: "SECRET  line 1: DB_PASSWORD\n" });
  expect(cli(["test", "secret", "DB_PASSWORD=${DB_PASSWORD}"])).toMatchObject({ code: 0, out: "OK\n" });
  expect(cli(["test", "secret", "-"], "a=1\npassword: x9Kd82mfkQ4t\n")).toMatchObject({ code: 1, out: "SECRET  line 2: password\n" });
});

test("explains mistakes and ends with 2", () => {
  for (const [args, why] of [[["tset"], "Unknown command"], [["test"], "say what to test"], [["test", "secret"], "one text"], [["kubernetes", "x"], "Unexpected"], [["kubernetes", "--number", "5"], "no option --number"],
    [["protovalidate", "--number", "1e5"], "number"], [["protovalidate", "--max-chars", "x"], "maxChars"], [["kubernetes", "--name", "A b"], "Invalid policy name"], [["kubernetes", "--model", "/no/file"], "no such file"], [["--wat"], "wat"], [["constructor"], "Unknown command"]] as const) {
    const r = cli([...args]);
    expect(r, args.join(" ")).toMatchObject({ code: 2, out: "" });
    expect(r.err).toContain(why);
  }
  expect(cli([]).out).toContain("Usage:");
  expect(existsSync(join(root, "dist/cli.js"))).toBe(true);
});
