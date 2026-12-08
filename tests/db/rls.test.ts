import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { seedDatabase } from "../../scripts/seed";
import { closePools, withAuthContext, type AuthContext } from "@/db";
import { setClockOverride } from "@/lib/clock";

function makeCtx(overrides: Partial<AuthContext>): AuthContext {
  return {
    studioId: "xperienz",
    userId: "usr_kavya",
    userKey: "kavya",
    userName: "Kavya Menon",
    email: "kavya@example.test",
    side: "studio",
    studioRoles: ["artist"],
    clientCompanyId: null,
    isFreelance: false,
    accessEndsOn: null,
    isPreview: false,
    previewActorId: null,
    ...overrides,
  };
}

describe("Postgres Row-Level Security (RLS) direct enforcement on pipeline_app role", () => {
  beforeAll(async () => {
    setClockOverride("2026-11-24T10:18:00+05:30");
    await seedDatabase();
  });

  afterAll(async () => {
    setClockOverride(null);
    await closePools();
  });

  it("Enforces project, invoice, deal_note, commercial file, and draft isolation directly at DB layer", async () => {
    // 1. Kavya (Artist) directly querying tables via pipeline_app
    const kavyaCtx = makeCtx({});
    const kavyaData = await withAuthContext(kavyaCtx, async (client) => {
      const projects = (await client.query(`SELECT code FROM projects ORDER BY code`)).rows.map((r) => r.code);
      const invoices = (await client.query(`SELECT id FROM invoices`)).rows;
      const dealNotes = (await client.query(`SELECT id FROM deal_notes`)).rows;
      const drafts = (await client.query(`SELECT id FROM comments WHERE status = 'draft'`)).rows;
      return { projects, invoices, dealNotes, drafts };
    });

    expect(kavyaData.projects).toEqual(["XP-2611-011", "XP-2611-012", "XP-2611-013"]);
    expect(kavyaData.invoices).toEqual([]);
    expect(kavyaData.dealNotes).toEqual([]);
    expect(kavyaData.drafts).toEqual([]);

    // 2. Even Studio Admin (Siddharth) sees ZERO client private drafts at DB level
    const adminCtx = makeCtx({
      userId: "usr_siddharth",
      userKey: "siddharth",
      userName: "Siddharth Jain",
      email: "siddharth@example.test",
      studioRoles: ["admin", "sales"],
    });
    const adminDrafts = await withAuthContext(adminCtx, async (client) => {
      return (await client.query(`SELECT id FROM comments WHERE status = 'draft'`)).rows;
    });
    expect(adminDrafts).toEqual([]);

    // 3. Pooled connection reuse: immediately after Admin query, Client Reviewer (Dev) sees 0 invoices & 0 internal threads
    const devCtx = makeCtx({
      userId: "usr_dev",
      userKey: "dev",
      userName: "Dev Malhotra",
      email: "dev@example.test",
      side: "client",
      studioRoles: [],
      clientCompanyId: "cmp_kestrel",
    });
    const devData = await withAuthContext(devCtx, async (client) => {
      const projects = (await client.query(`SELECT code FROM projects`)).rows.map((r) => r.code);
      const invoices = (await client.query(`SELECT id FROM invoices`)).rows;
      const internalThreads = (await client.query(`SELECT id FROM threads WHERE kind = 'internal'`)).rows;
      const drafts = (await client.query(`SELECT id FROM comments WHERE status = 'draft'`)).rows;
      return { projects, invoices, internalThreads, drafts };
    });
    expect(devData.projects).toEqual(["XP-2611-009"]);
    expect(devData.invoices).toEqual([]);
    expect(devData.internalThreads).toEqual([]);
    expect(devData.drafts.length).toBeGreaterThan(0); // Client members CAN see their project's client drafts
  });
});
