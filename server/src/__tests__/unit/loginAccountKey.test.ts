import { expect, it } from "vitest";
import {
  loginAccountKey,
  loginAccountTotalKey,
} from "../../middleware/security.js";

it("counts sign-in failures per account and address", () => {
  const attempt = (username: string, ip: string) =>
    loginAccountKey({ path: "/login", ip, body: { username } });
  expect(attempt("Admin ", "10.0.0.5")).toBe(attempt("admin", "10.0.0.5"));
  // Another device's failures must not lock the administrator out here.
  expect(attempt("admin", "10.0.0.5")).not.toBe(attempt("admin", "10.0.0.6"));
  // The account-wide cap counts every address together.
  const total = (ip: string) =>
    loginAccountTotalKey({ path: "/login", ip, body: { username: "admin" } });
  expect(total("10.0.0.5")).toBe(total("10.0.0.6"));
  expect(
    loginAccountKey({
      path: "/change-password",
      ip: "10.0.0.5",
      body: {},
      session: { userId: 4 },
    }),
  ).toBe(
    loginAccountKey({
      path: "/change-password",
      ip: "10.0.0.9",
      body: {},
      session: { userId: 4 },
    }),
  );
});
